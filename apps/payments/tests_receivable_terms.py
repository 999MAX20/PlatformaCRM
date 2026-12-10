import csv
from datetime import datetime, time, timedelta
from decimal import Decimal
from io import BytesIO, StringIO
from unittest.mock import patch
from uuid import uuid4
from zoneinfo import ZoneInfo

from django.test import TestCase, override_settings
from django.utils import timezone
from rest_framework.test import APIClient

from apps.accounts.models import User
from apps.branches.models import Branch, BranchAccess
from apps.businesses.models import Business, BusinessCapability, BusinessMember
from apps.clients.models import Client
from apps.core.models import AuditLog
from apps.medical.models import DentalMedicalRecord, MedicalEncounter, MedicalEncounterRevision, PatientProfile
from apps.medical.tests_patient_services import key
from apps.scheduling.models import Appointment, Resource, VisitPlan

from . import tests_visit_calculations as visit_fixture
from .cash_models import CashRegister, CashShift
from .cash_shifts import candidate_payments, count_shift, link_payment
from .cashflow_shift_check import check_closed_cash_shifts
from .financial_events import record_booked_visit_event, record_manual_payment_event, record_plan_allocation_event
from .models import BookingPriceBasis, FinancialEvent, Payment, PlanAllocation, PlanTerms
from .receivable_term_models import ReceivableTermRevision
from .services import record_payment


@override_settings(DENTAL_MEDICAL_RELEASE_ENABLED=True, DENTAL_FINANCIAL_EVENTS_ENABLED=True,
                   MEDICAL_DATA_KEYS={"test": key(7)},
                   MEDICAL_DATA_ACTIVE_KEY_ID="test", MEDICAL_IDENTITY_INDEX_KEY=key(8))
class ReceivableTermTests(TestCase):
    setUpTestData = classmethod(visit_fixture.VisitCalculationTests.setUpTestData.__func__)
    client_class = APIClient
    register_url = "/api/analytics/reports/balances/receivables/"

    def setUp(self):
        self.client.force_authenticate(self.owner)
        self.business.financial_source_mode = "manual"
        self.business.save(update_fields=["financial_source_mode"])
        BusinessCapability.objects.update_or_create(business=self.business, module_key="analytics",
            defaults={"is_enabled": True})
        self.scope = {"business": self.business.pk}
        result = self.client.post("/api/client-payments/visit-calculation/", self.scope | {
            "appointment": self.appointment.pk, "source_version": self.source.pk, "consent": True,
            "amounts": [{"procedure_id": item, "amount": amount}
                        for item, amount in zip(self.procedures, ("100.02", "50.01"))],
        }, format="json")
        self.assertEqual(result.status_code, 200, result.data)
        self.event = FinancialEvent.objects.get(kind=FinancialEvent.Kinds.CHARGE)
        zone = ZoneInfo(self.business.timezone)
        self.today = timezone.localdate(timezone=zone)
        self.yesterday = self.today - timedelta(days=1)
        before = datetime.combine(self.yesterday, time(hour=8), tzinfo=zone)
        FinancialEvent.objects.filter(pk=self.event.pk).update(effective_date=self.yesterday, occurred_at=before,
            service_ended_at=before, recorded_at=before)
        self.url = f"/api/receivables/{self.event.pk}/terms/"

    def save_term(self, key_value=None, **changes):
        return self.client.post(self.url, self.scope | {"expected_revision": 0, "due_date": self.yesterday.isoformat(),
            "evidence": "Synthetic patient agreement"} | changes, format="json", HTTP_IDEMPOTENCY_KEY=key_value or uuid4().hex)

    def register(self, day, **params):
        return self.client.get(self.register_url, self.scope | {"as_of": day.isoformat()} | params)

    def booked_charge(self, amount, *, client=None, branch=None, resource=None):
        zone = ZoneInfo(self.business.timezone)
        ended = datetime.combine(self.yesterday, time(hour=11), tzinfo=zone)
        person, patient, medical_record = self.patient_client, self.patient, self.record
        if client is not None:
            person = client
            patient = PatientProfile.objects.create(business=self.business, client=client, created_by=self.owner)
            medical_record = DentalMedicalRecord.objects.create(business=self.business, patient=patient,
                number=f"QA-{client.pk}", opened_by=self.owner)
        appointment = Appointment.objects.create(business=self.business, branch=branch or self.appointment.branch,
            client=person, service=self.service, resource=resource, status="completed", booked_price=amount,
            start_at=ended - timedelta(minutes=30), end_at=ended)
        encounter = MedicalEncounter.objects.create(business=self.business, patient=patient, record=medical_record,
            appointment=appointment, branch=appointment.branch, primary_clinician=self.source.encounter.primary_clinician,
            started_at=appointment.start_at, ended_at=ended, finalized_at=ended, finalized_by=self.owner, state="finalized")
        revision = MedicalEncounterRevision.objects.create(encounter=encounter, revision=1, author=self.owner,
            content_encrypted="synthetic")
        basis = BookingPriceBasis.objects.create(appointment=appointment, service=self.service, amount=amount, currency="KZT")
        record_booked_visit_event(appointment, version=revision, items=[{"service_id": self.service.pk}],
                                  service_ended_at=ended, actor=self.owner)
        fact = FinancialEvent.objects.get(booking_basis=basis)
        FinancialEvent.objects.filter(pk=fact.pk).update(recorded_at=ended)
        return fact, appointment

    def test_receivables_export_formats_use_the_same_snapshot_and_current_access(self):
        from openpyxl import load_workbook
        from pypdf import PdfReader

        patient = Client.objects.create(business=self.business, full_name="=Учебный & пациент")
        fact, appointment = self.booked_charge(Decimal("150.03"), client=patient)
        term = self.client.post(f"/api/receivables/{fact.pk}/terms/", self.scope | {
            "expected_revision": 0, "due_date": self.yesterday.isoformat(), "evidence": "Synthetic patient agreement",
        }, format="json", HTTP_IDEMPOTENCY_KEY=uuid4().hex)
        self.assertEqual(term.status_code, 201, term.data)
        selection = {"branch": appointment.branch_id, "client": patient.pk, "aging": "overdue"}
        projected = self.register(self.today, **selection).data
        row, = projected["rows"]
        export = selection | {"export_revision": projected["revision"]}
        csv_file = self.register(self.today, **export)
        csv_row, = csv.DictReader(StringIO(csv_file.content.decode()))
        self.assertEqual((csv_row["balance"], csv_row["due_date"]), (row["balance"], row["due_date"]))
        self.assertEqual(csv_row["client_name"], "'" + patient.full_name)

        xlsx = self.register(self.today, **export, export_format="xlsx")
        self.assertEqual(xlsx.status_code, 200)
        workbook = load_workbook(BytesIO(xlsx.content), read_only=True)
        summary = dict(workbook["Summary"].values)
        fields, values = workbook["Receivables"].values
        exported = dict(zip(fields, values, strict=True))
        self.assertEqual(summary["revision"], projected["revision"])
        self.assertEqual(Decimal(str(summary["total"])), Decimal(projected["total"]))
        self.assertEqual(Decimal(str(exported["balance"])), Decimal(row["balance"]))
        self.assertEqual(exported["due_date"].date().isoformat(), row["due_date"])
        self.assertEqual(exported["days_overdue"], row["days_overdue"])
        self.assertEqual(exported["client_name"], patient.full_name)
        self.assertEqual(list(workbook["Receivables"].rows)[1][2].data_type, "s")
        workbook.close()
        pdf = self.register(self.today, **export, export_format="pdf", export_language="kk")
        self.assertEqual(pdf.status_code, 200)
        self.assertEqual(pdf.headers["Cache-Control"], "private, no-store")
        text = PdfReader(BytesIO(pdf.content)).pages[0].extract_text()
        for expected in ("Дебиторлық берешек", projected["revision"], row["due_date"], row["balance"],
                         patient.full_name, f'#{row["source_fact"]}'):
            self.assertIn(expected, text)

        self.assertEqual(self.register(self.today, **selection, export_format="pdf").status_code, 400)
        for export_format in ("csv", "xlsx", "pdf"):
            self.assertEqual(self.register(self.yesterday, **export, export_format=export_format).status_code, 409)
        self.client.force_authenticate(self.doctor)
        for export_format in ("csv", "xlsx", "pdf"):
            self.assertEqual(self.register(self.today, **export, export_format=export_format).status_code, 403)

    def test_receivables_specialist_filter_uses_exact_scoped_appointment_resource(self):
        from openpyxl import load_workbook
        from pypdf import PdfReader

        first, second = Resource.objects.bulk_create([
            Resource(business=self.business, resource_type="staff", name="Same synthetic clinician"),
            Resource(business=self.business, resource_type="staff", name="Same synthetic clinician"),
        ])
        foreign_business = Business.objects.create(owner=self.owner, name="Foreign clinic", slug="qa-foreign-doctor")
        foreign = Resource.objects.create(business=foreign_business, resource_type="staff", name=first.name)
        room = Resource.objects.create(business=self.business, resource_type="room", name=first.name)
        _, first_visit = self.booked_charge(Decimal("40"), resource=first)
        other_fact, second_visit = self.booked_charge(Decimal("76"), resource=second)
        other_client = Client.objects.create(business=self.business, full_name="Separate synthetic patient")
        self.booked_charge(Decimal("90"), client=other_client, resource=second)
        self.assertEqual(self.client.post(f"/api/receivables/{other_fact.pk}/terms/", self.scope | {
            "expected_revision": 0, "due_date": self.yesterday.isoformat(), "evidence": "Synthetic agreement",
        }, format="json", HTTP_IDEMPOTENCY_KEY=uuid4().hex).status_code, 201)
        options = self.register(self.today).data["doctors"]
        self.assertIn({"id": first.pk, "name": first.name}, options)
        self.assertIn({"id": second.pk, "name": second.name}, options)
        self.assertNotIn(foreign.pk, {item["id"] for item in options})
        self.assertEqual(self.register(self.today, doctor_id=foreign.pk).status_code, 400)
        self.assertEqual(self.register(self.today, doctor_id=room.pk).status_code, 400)
        self.assertEqual([row["id"] for row in self.register(self.today, doctor_id=first.pk).data["rows"]],
                         [first_visit.pk])

        filters = {"doctor_id": second.pk, "client": self.patient_client.pk,
                   "branch": self.appointment.branch_id, "aging": "overdue"}
        selected = self.register(self.today, **filters).data
        self.assertEqual((selected["total"], [row["id"] for row in selected["rows"]]), ("76.00", [second_visit.pk]))
        version = selected["revision"]
        csv_file = self.register(self.today, **filters, export_revision=version)
        csv_row, = csv.DictReader(StringIO(csv_file.content.decode("utf-8")))
        self.assertEqual((csv_row["id"], csv_row["balance"]), (str(second_visit.pk), "76.00"))
        xlsx = self.register(self.today, **filters, export_revision=version, export_format="xlsx")
        book = load_workbook(BytesIO(xlsx.content), read_only=True)
        self.assertEqual(dict(book["Summary"].values)["total"], 76)
        book.close()
        pdf = self.register(self.today, **filters, export_revision=version, export_format="pdf")
        self.assertIn("76.00", PdfReader(BytesIO(pdf.content)).pages[0].extract_text())
        self.assertEqual(self.register(self.today, **(filters | {"doctor_id": first.pk}),
                                       export_revision=version).status_code, 409)
        self.assertEqual(self.client.get("/api/analytics/reports/balances/advances/", self.scope |
            {"doctor_id": first.pk}).status_code, 400)
        historical_filters = {key: value for key, value in filters.items() if key != "aging"}
        historical = self.register(self.yesterday, **historical_filters).data
        self.assertEqual(historical["total"], "76.00")
        record_payment(actor=self.owner, data=self.scope | {"amount": Decimal("9"), "client": self.patient_client.pk,
            "currency": "KZT", "appointment": second_visit.pk, "method": "cash",
            "occurred_at": timezone.now(), "submission_id": uuid4()})
        self.assertEqual(self.register(self.today, **filters).data["total"], "67.00")
        self.assertEqual(self.register(self.yesterday, **historical_filters).data["revision"], historical["revision"])
        self.client.force_authenticate(self.doctor)
        self.assertEqual(self.register(self.today, **filters, export_revision=version, export_format="pdf").status_code, 403)

    def test_client_selection_is_exact_and_intersects_the_historical_filters_and_csv(self):
        another_branch = Branch.objects.create(business=self.business, name="Другой филиал")
        other_charge, _ = self.booked_charge(Decimal("40"), branch=another_branch)
        namesake = Client.objects.create(business=self.business, full_name=self.patient_client.full_name)
        namesake_charge, _ = self.booked_charge(Decimal("76"), client=namesake)
        self.assertEqual(self.save_term().status_code, 201)
        known_at = datetime.combine(self.yesterday, time(hour=16), tzinfo=ZoneInfo(self.business.timezone))
        ReceivableTermRevision.objects.filter(event=self.event).update(recorded_at=known_at)

        all_debts = self.register(self.today)
        self.assertEqual(all_debts.status_code, 200, all_debts.data)
        self.assertEqual(all_debts.data["total"], "266.03")
        customer = self.register(self.today, client=self.patient_client.pk)
        self.assertEqual({row["source_fact"] for row in customer.data["rows"]}, {self.event.pk, other_charge.pk})
        self.assertEqual(customer.data["total"], "190.03")
        filters = {"client": self.patient_client.pk, "branch": self.appointment.branch_id}
        historical = self.register(self.yesterday, **filters, aging="on_time")
        self.assertEqual([row["source_fact"] for row in historical.data["rows"]], [self.event.pk])
        self.assertEqual(historical.data["total"], "150.03")
        file_before = self.register(self.yesterday, **filters, aging="on_time", export_revision=historical.data["revision"])
        self.assertEqual(file_before.status_code, 200)
        exported = list(csv.DictReader(StringIO(file_before.content.decode("utf-8"))))
        self.assertEqual([(row["client"], row["balance"]) for row in exported], [(str(self.patient_client.pk), "150.03")])

        other = self.register(self.today, client=namesake.pk, branch=self.appointment.branch_id, aging="no_due_date")
        self.assertEqual([row["source_fact"] for row in other.data["rows"]], [namesake_charge.pk])
        self.assertEqual(other.data["total"], "76.00")
        self.assertEqual(other.data["rows"][0]["client_name"], customer.data["rows"][0]["client_name"])
        self.assertEqual(self.register(self.yesterday, **(filters | {"client": namesake.pk}), aging="on_time",
                                       export_revision=historical.data["revision"]).status_code, 409)
        empty = self.register(self.today, client=namesake.pk, branch=another_branch.pk)
        self.assertEqual(empty.data["rows"], [])
        empty_csv = self.register(self.today, client=namesake.pk, branch=another_branch.pk,
                                  export_revision=empty.data["revision"])
        self.assertEqual(empty_csv.status_code, 200)
        self.assertEqual(list(csv.DictReader(StringIO(empty_csv.content.decode("utf-8")))), [])
        with patch("apps.payments.balance_register.SCAN_LIMIT", 1):
            self.assertEqual(self.register(self.today).data["state"], "too_many")
            self.assertEqual(self.register(self.today, client=namesake.pk).data["total"], "76.00")

        record_payment(actor=self.owner, data=self.scope | {"amount": Decimal("20"), "client": self.patient_client.pk,
            "currency": "KZT", "appointment": self.appointment.pk, "method": "cash",
            "occurred_at": timezone.now(), "submission_id": uuid4()})
        self.assertEqual(self.register(self.today, **filters, aging="overdue").data["total"], "130.03")
        self.assertEqual(self.register(self.yesterday, **filters, aging="on_time").data, historical.data)
        self.assertEqual(self.register(self.yesterday, **filters, aging="on_time",
                                       export_revision=historical.data["revision"]).content, file_before.content)
        foreign = Business.objects.create(name="Foreign customer tenant", slug="foreign-customer-tenant", owner=self.owner)
        external = Client.objects.create(business=foreign, full_name=self.patient_client.full_name)
        for client_id in (external.pk, 9223372036854775807):
            self.assertEqual(self.register(self.today, client=client_id).status_code, 400)
        self.assertEqual(self.client.get("/api/analytics/reports/balances/advances/",
                                        self.scope | {"client": namesake.pk}).data["rows"], [])
        self.client.force_authenticate(self.doctor)
        self.assertEqual(self.register(self.today, client=namesake.pk).status_code, 403)

    def test_advances_select_original_receipt_by_client_and_plan_before_the_scan(self):
        BusinessCapability.objects.update_or_create(business=self.business, module_key="visit_plans",
                                                    defaults={"is_enabled": True})
        namesake = Client.objects.create(business=self.business, full_name=self.patient_client.full_name)
        zone = ZoneInfo(self.business.timezone)
        received = datetime.combine(self.yesterday, time(13), tzinfo=zone)
        url = "/api/analytics/reports/balances/advances/"

        def advanced(person, amount, appointment=None):
            plan = VisitPlan.objects.create(business=self.business, client=person, responsible_user=self.owner,
                                            created_by=self.owner)
            payment = Payment.objects.create(business=self.business, client=person, plan=plan, appointment=appointment,
                kind=Payment.Kinds.RECEIPT, amount=Decimal(amount), currency="KZT", method="cash", occurred_at=received,
                submission_id=uuid4(), request_hash="synthetic filtered advance", created_by=self.owner)
            record_manual_payment_event(payment)
            FinancialEvent.objects.filter(payment=payment).update(recorded_at=received)
            return plan, payment

        chosen, receipt = advanced(self.patient_client, "150.00", self.appointment)
        other_plan, other_receipt = advanced(self.patient_client, "90.00")
        namesake_plan, namesake_receipt = advanced(namesake, "75.00")
        day = self.yesterday.isoformat()
        scope = self.scope | {"as_of": day, "client": self.patient_client.pk}
        filters = scope | {"plan": chosen.pk, "branch": self.appointment.branch_id}
        all_receipts = self.client.get(url, self.scope | {"as_of": day}).data
        self.assertEqual({row["id"] for row in all_receipts["rows"]}, {receipt.pk, other_receipt.pk, namesake_receipt.pk})
        client_rows = self.client.get(url, scope).data
        self.assertEqual({row["id"] for row in client_rows["rows"]}, {receipt.pk, other_receipt.pk})
        self.assertEqual(client_rows["total"], "240.00")
        self.assertEqual(self.client.get(url, self.scope | {"as_of": day, "plan": other_plan.pk}).data["total"], "90.00")
        with patch("apps.payments.balance_register.SCAN_LIMIT", 1):
            before = self.client.get(url, filters)
        self.assertEqual(before.status_code, 200, before.data)
        self.assertEqual([(row["id"], row["balance"]) for row in before.data["rows"]], [(receipt.pk, "150.00")])
        self.assertEqual(self.client.get(url, filters | {"client": namesake.pk}).status_code, 400)
        self.assertEqual(self.client.get(url, filters | {"plan": namesake_plan.pk}).status_code, 400)
        self.assertEqual(self.client.get(url, filters | {"branch": "unassigned"}).data["rows"], [])
        self.assertEqual(self.client.get(url, filters | {"as_of": (self.yesterday - timedelta(days=1)).isoformat()}).data["rows"], [])
        self.assertEqual(self.register(self.yesterday, plan=chosen.pk).status_code, 400)
        revision = before.data["revision"]
        previous_export = self.client.get(url, filters | {"export_revision": revision})
        self.assertEqual(previous_export.status_code, 200)
        rows = list(csv.DictReader(StringIO(previous_export.content.decode("utf-8"))))
        self.assertEqual([(row["id"], row["balance"]) for row in rows], [(str(receipt.pk), "150.00")])
        self.assertEqual(self.client.get(url, scope | {"export_revision": revision}).status_code, 409)

        terms = PlanTerms.objects.create(plan=chosen, revision=1, mode="package", currency="KZT", total=100,
                                         lines=[], composition=[], reason="Synthetic", consent=True, actor=self.owner)
        allocation = PlanAllocation.objects.create(receipt=receipt, terms=terms, appointment=self.appointment,
                                                    amount=Decimal("35.00"), actor=self.owner)
        record_plan_allocation_event(allocation)
        current = self.client.get(url, filters | {"as_of": self.today.isoformat()}).data
        self.assertEqual((current["rows"][0]["applied"], current["total"]), ("35.00", "115.00"))
        refund = Payment.objects.create(business=self.business, client=self.patient_client, original=receipt,
            kind=Payment.Kinds.REFUND, amount=Decimal("10.00"), currency="KZT", method="cash", occurred_at=timezone.now(),
            submission_id=uuid4(), request_hash="synthetic filtered refund", created_by=self.owner)
        record_manual_payment_event(refund)
        reversal = PlanAllocation.objects.create(receipt=receipt, terms=terms, appointment=self.appointment,
            amount=allocation.amount, reversal_of=allocation, actor=self.owner)
        record_plan_allocation_event(reversal)
        refreshed = self.client.get(url, filters | {"as_of": self.today.isoformat()}).data
        self.assertEqual((refreshed["rows"][0]["applied"], refreshed["rows"][0]["reversed"], refreshed["total"]),
                         ("0.00", "10.00", "140.00"))
        self.assertEqual(self.client.get(url, filters).data, before.data)
        self.assertEqual(self.client.get(url, filters | {"export_revision": revision}).content, previous_export.content)
        self.assertEqual(Payment.objects.filter(business=self.business, kind=Payment.Kinds.RECEIPT).count(), 3)

        settled = Payment.objects.create(business=self.business, client=namesake, original=namesake_receipt,
            kind=Payment.Kinds.REFUND, amount=Decimal("75.00"), currency="KZT", method="cash", occurred_at=timezone.now(),
            submission_id=uuid4(), request_hash="synthetic full refund", created_by=self.owner)
        record_manual_payment_event(settled)
        Payment.objects.create(business=self.business, client=self.patient_client, original=other_receipt,
            kind=Payment.Kinds.REFUND, amount=Decimal("10.00"), currency="KZT", method="cash", occurred_at=timezone.now(),
            submission_id=uuid4(), request_hash="synthetic unconfirmed refund", created_by=self.owner)
        for balance_state, item, total, unknown_count in (
            ("available", receipt, "140.00", 0), ("zero", namesake_receipt, "0.00", 0),
            ("unverified", other_receipt, None, 1),
        ):
            selection = self.scope | {"as_of": self.today.isoformat(), "balance_state": balance_state}
            result = self.client.get(url, selection).data
            self.assertEqual(([row["id"] for row in result["rows"]], result["total"], result["unknown_count"]),
                             ([item.pk], total, unknown_count))
            exported = self.client.get(url, selection | {"export_revision": result["revision"]})
            exported_rows = list(csv.DictReader(StringIO(exported.content.decode("utf-8"))))
            self.assertEqual([(row["id"], row["balance"]) for row in exported_rows], [(str(item.pk), total or "")])
            self.assertEqual(self.client.get(url, self.scope | {"as_of": self.today.isoformat(),
                "export_revision": result["revision"]}).status_code, 409)
        previous = self.client.get(url, self.scope | {"as_of": day, "balance_state": "available"}).data
        self.assertEqual(previous["total"], "315.00")
        self.assertEqual(self.client.get(url, filters | {"balance_state": "unverified"}).data["rows"], [])
        self.assertEqual(self.register(self.today, balance_state="zero").status_code, 400)

        foreign = Business.objects.create(name="External plan business", slug="external-plan-business", owner=self.owner)
        external = Client.objects.create(business=foreign, full_name=namesake.full_name)
        external_plan = VisitPlan.objects.create(business=foreign, client=external, responsible_user=self.owner,
                                                 created_by=self.owner)
        self.assertEqual(self.client.get(url, self.scope | {"plan": external_plan.pk}).status_code, 400)
        BusinessCapability.objects.filter(business=self.business, module_key="visit_plans").update(is_enabled=False)
        self.assertEqual(self.client.get(url, filters | {"export_revision": revision}).status_code, 400)
        self.assertEqual(self.client.get(url, scope).status_code, 200)

    def test_patient_advance_is_branch_scoped_and_reconciles_without_paying_the_visit(self):
        payments = "/api/client-payments/"
        advances = "/api/analytics/reports/balances/advances/"
        report_scope = self.scope | {"as_of": self.today, "branch": self.first.pk, "client": self.patient_client.pk}
        drawer = CashRegister.objects.create(branch=self.first, name="Advance drawer")
        shift = CashShift.objects.create(register=drawer, opened_by=self.owner, opening_amount=Decimal("100.00"))
        payload = self.scope | {"client": self.patient_client.pk, "advance_branch": self.first.pk, "amount": "50.25",
            "occurred_at": timezone.now().isoformat(), "submission_id": str(uuid4()), "currency": "KZT", "method": "cash"}
        outsider = User.objects.create_user(username="advance-other-branch")
        member = BusinessMember.objects.create(business=self.business, user=outsider, role="admin", crm_access={
            "payments": {"view": "business", "create": "business"}, "clients": {"view": "business"},
            "appointments": {"view": "business"}, "billing": {"view": "business"},
        })
        grant = BranchAccess.objects.create(member=member)
        grant.branches.add(self.second)
        staff = APIClient()
        staff.force_authenticate(outsider)
        self.assertEqual(staff.post(payments, payload, format="json").status_code, 403)
        self.assertEqual(self.client.post(payments, payload | {"appointment": self.appointment.pk}, format="json").status_code, 400)
        external = Business.objects.create(name="Foreign advance", slug="foreign-advance", owner=self.owner)
        foreign_branch = Branch.objects.create(business=external, name="Foreign advance office")
        self.assertEqual(self.client.post(payments, payload | {"advance_branch": foreign_branch.pk}, format="json").status_code, 404)
        foreign_client = Client.objects.create(business=external, full_name=self.patient_client.full_name)
        self.assertEqual(self.client.post(payments, payload | {"client": foreign_client.pk}, format="json").status_code, 404)
        self.assertFalse(Payment.objects.exists())

        grant.branches.set([self.first])
        response = staff.post(payments, payload, format="json")
        self.assertEqual(response.status_code, 201, response.data)
        receipt = Payment.objects.get()
        self.assertEqual((receipt.advance_branch_id, receipt.appointment_id, receipt.plan_id), (self.first.pk, None, None))
        self.assertEqual(receipt.financialevent.branch_id, self.first.pk)
        replay = staff.post(payments, payload, format="json")
        self.assertEqual((replay.status_code, replay.data["id"]), (200, receipt.pk))
        document = f"{payments}{receipt.pk}/document/"
        self.assertEqual(staff.get(document, self.scope)["Content-Type"], "application/pdf")
        grant.branches.set([self.second])
        self.assertEqual(staff.get(f"{payments}{receipt.pk}/", self.scope).status_code, 404)
        self.assertEqual(staff.get(document, self.scope).status_code, 404)
        self.assertEqual(staff.post(payments, payload, format="json").status_code, 404)
        self.assertEqual(list(candidate_payments(self.owner, self.business, shift)), [receipt])
        link_payment(actor=self.owner, business=self.business, shift_id=shift.pk, payment_id=receipt.pk, revision=1)

        generic = dict(payload, submission_id=str(uuid4()), amount="5.00")
        generic.pop("advance_branch")
        self.assertEqual(self.client.post(payments, generic, format="json").status_code, 201)
        self.assertEqual([row["id"] for row in self.client.get(advances, self.scope).data["rows"]], [receipt.pk])
        initial = self.client.get(advances, report_scope).data
        self.assertEqual(initial["total"], "50.25")
        self.assertEqual(self.client.get(advances, report_scope | {"branch": self.second.pk}).data["rows"], [])
        namesake = Client.objects.create(business=self.business, full_name=self.patient_client.full_name)
        self.assertEqual(self.client.get(advances, report_scope | {"client": namesake.pk}).data["rows"], [])

        refund = self.client.post(payments, self.scope | {"original": receipt.pk, "amount": "20.00", "method": "cash",
            "submission_id": str(uuid4()), "occurred_at": timezone.now().isoformat(), "reason": "Synthetic return"}, format="json")
        self.assertEqual(refund.status_code, 201, refund.data)
        refunded = Payment.objects.get(pk=refund.data["id"])
        self.assertEqual((refunded.advance_branch_id, refunded.financialevent.branch_id), (self.first.pk, self.first.pk))
        link_payment(actor=self.owner, business=self.business, shift_id=shift.pk, payment_id=refunded.pk, revision=2)
        count_shift(actor=self.owner, business=self.business, shift_id=shift.pk, revision=3,
                    counted_amount=Decimal("130.25"), reason="")
        proof = check_closed_cash_shifts(actor=self.owner, business=self.business, start=self.today, end=self.today,
                                         branch=self.first.pk, shift_id=shift.pk)
        self.assertEqual((proof["state"], proof["receipts"], proof["refunds"], proof["closing"]),
                         ("balanced", "50.25", "20.00", "130.25"))
        current = self.client.get(advances, report_scope | {"start": self.today}).data
        self.assertEqual(current["period_totals"], {"opening": "0.00", "received": "50.25", "allocated": "0.00",
                                                    "refunded": "20.00", "closing": "30.25"})
        exported = self.client.get(advances, report_scope | {"export_revision": self.client.get(advances, report_scope).data["revision"]})
        self.assertEqual([(row["id"], row["balance"]) for row in csv.DictReader(StringIO(exported.content.decode("utf-8")))],
                         [(str(receipt.pk), "30.25")])
        self.assertEqual(self.register(self.today).data["total"], "150.03")
        self.assertEqual(FinancialEvent.objects.filter(kind=FinancialEvent.Kinds.CHARGE).count(), 1)

    def test_advances_period_exposes_opening_posted_movements_and_closing_in_one_export_version(self):
        from openpyxl import load_workbook
        from pypdf import PdfReader

        from .financial_periods import post_late_fact
        from .period_models import ClosedFinancialPeriodFact, FinancialPeriod

        BusinessCapability.objects.update_or_create(business=self.business, module_key="visit_plans",
                                                    defaults={"is_enabled": True})
        past = datetime.combine(self.yesterday, time(13), tzinfo=ZoneInfo(self.business.timezone))
        now = timezone.now()
        plan = VisitPlan.objects.create(business=self.business, client=self.patient_client,
                                        responsible_user=self.owner, created_by=self.owner)
        terms = PlanTerms.objects.create(plan=plan, revision=1, mode="package", currency="KZT", total=200,
                                         lines=[], composition=[], reason="Synthetic", consent=True, actor=self.owner)

        def payment(amount, at, *, original=None, projected=True, appointment=None):
            obj = Payment.objects.create(business=self.business, client=self.patient_client, plan=plan if not original else None,
                appointment=appointment or self.appointment, original=original, amount=Decimal(amount), currency="KZT",
                kind=Payment.Kinds.REFUND if original else Payment.Kinds.RECEIPT, method="cash", occurred_at=at,
                submission_id=uuid4(), request_hash="synthetic advances period", created_by=self.owner)
            if projected:
                record_manual_payment_event(obj)
                FinancialEvent.objects.filter(payment=obj).update(recorded_at=at)
            return obj

        original = payment("150.00", past)
        extra = payment("30.00", now)
        other_branch = Branch.objects.create(business=self.business, name="Other advances branch")
        other_visit = Appointment.objects.create(business=self.business, branch=other_branch, client=self.patient_client,
            status="completed", start_at=now, end_at=now + timedelta(minutes=30))
        other_receipt = payment("7.00", now, appointment=other_visit)
        allocation = PlanAllocation.objects.create(receipt=original, terms=terms, appointment=self.appointment,
                                                    amount=Decimal("35.00"), actor=self.owner)
        record_plan_allocation_event(allocation)
        refund = payment("10.00", past, original=original)
        FinancialEvent.objects.filter(payment=refund).update(recorded_at=now)
        period_base = {"business": self.business, "business_timezone": self.business.timezone, "created_by": self.owner}
        old_period = FinancialPeriod.objects.create(**period_base, start=self.yesterday, end=self.today,
            closed_by=self.owner, closed_at=now, closed_report={"refunds": "0.00"})
        new_period = FinancialPeriod.objects.create(**period_base, start=self.today, end=self.today + timedelta(days=1))
        ClosedFinancialPeriodFact.objects.create(period=old_period, event=FinancialEvent.objects.get(payment=original),
                                                 posting_date=self.yesterday)
        refund_event = FinancialEvent.objects.get(payment=refund)
        post_late_fact(actor=self.owner, business=self.business, period_id=old_period.pk, target_id=new_period.pk,
                       event_id=refund_event.pk, posting_date=self.today, reason="Synthetic late refund")
        url = "/api/analytics/reports/balances/advances/"
        selected = self.scope | {"branch": self.appointment.branch_id, "client": self.patient_client.pk, "plan": plan.pk}
        today = selected | {"start": self.today, "as_of": self.today}
        current = self.client.get(url, today)
        self.assertEqual(current.status_code, 200, current.data)
        expected = {"opening": "150.00", "received": "30.00", "allocated": "35.00",
                    "refunded": "10.00", "closing": "135.00"}
        self.assertEqual(current.data["period_totals"], expected)
        self.assertEqual({row["id"]: (row["opening"], row["closing"]) for row in current.data["rows"]},
                         {original.pk: ("150.00", "105.00"), extra.pk: ("0.00", "30.00")})
        self.assertEqual(current.data["unknown_count"], 0)
        other_rows = self.client.get(url, today | {"branch": other_branch.pk}).data
        self.assertEqual([row["id"] for row in other_rows["rows"]], [other_receipt.pk])
        self.assertEqual(other_rows["period_totals"]["closing"], "7.00")
        previous = self.client.get(url, selected | {"start": self.yesterday, "as_of": self.yesterday})
        self.assertEqual(previous.data["period_totals"], {"opening": "0.00", "received": "150.00",
            "allocated": "0.00", "refunded": "0.00", "closing": "150.00"})
        export = today | {"export_revision": current.data["revision"]}
        file = self.client.get(url, export)
        rows = list(csv.DictReader(StringIO(file.content.decode("utf-8"))))
        self.assertEqual({field: sum(Decimal(row[field]) for row in rows) for field in expected},
                         {field: Decimal(value) for field, value in expected.items()})
        xlsx = self.client.get(url, export | {"export_format": "xlsx"})
        book = load_workbook(BytesIO(xlsx.content), read_only=True)
        values = dict(book["Summary"].values)
        self.assertEqual({field: Decimal(values[field]) for field in expected},
                         {field: Decimal(value) for field, value in expected.items()})
        self.assertEqual(len(list(book["Advances"].values)), 3)
        book.close()
        pdf = self.client.get(url, export | {"export_format": "pdf", "export_language": "kk"})
        self.assertEqual(pdf.status_code, 200)
        pdf_text = PdfReader(BytesIO(pdf.content)).pages[0].extract_text()
        self.assertIn("Кезеңдегі аванстар", pdf_text)
        self.assertIn("135.00", pdf_text)
        self.assertEqual(self.client.get(url, today | {"export_format": "xlsx"}).status_code, 400)
        self.assertEqual(self.client.get(url, today | {"start": self.today + timedelta(days=1)}).status_code, 400)

        payment("5.00", now, original=original, projected=False)
        after = self.client.get(url, today).data
        self.assertEqual(after["unknown_count"], 1)
        row = next(row for row in after["rows"] if row["id"] == original.pk)
        self.assertEqual((row["opening"], row["closing"], row["issue"]), ("150.00", None, "missing_source"))
        self.assertEqual(self.client.get(url, export | {"export_format": "pdf"}).status_code, 409)
        self.assertEqual(self.client.get(url, selected | {"start": self.yesterday, "as_of": self.yesterday}).data,
                         previous.data)
        old_period.refresh_from_db()
        self.assertEqual(old_period.closed_report, {"refunds": "0.00"})

        Business.objects.filter(pk=self.business.pk).update(
            profile_key="dentistry", profile_version=2, profile_assigned_at=now,
        )
        for module in ("clients", "appointments"):
            BusinessCapability.objects.update_or_create(business=self.business, module_key=module,
                                                        defaults={"is_enabled": True})
        BusinessCapability.objects.update_or_create(business=self.business, module_key="plan_payments",
                                                    defaults={"is_enabled": False})
        journal = self.client.get("/api/client-payments/", self.scope | {
            "client": self.patient_client.pk, "payment": original.pk,
        })
        self.assertEqual(journal.status_code, 200, journal.data)
        source, = journal.data["results"]
        self.assertEqual((source["id"], source["amount"], source["can_refund"], source["link"]),
                         (original.pk, "150.00", False, None))
        BusinessCapability.objects.filter(business=self.business, module_key="visit_plans").update(is_enabled=False)
        self.assertEqual(self.client.get(url, today | {"export_format": "xlsx",
            "export_revision": after["revision"]}).status_code, 400)

    def test_aging_splits_the_register_and_csv_without_reclassifying_unknowns_or_advances(self):
        due_now, _ = self.booked_charge(Decimal("80"))
        no_agreement, _ = self.booked_charge(Decimal("19"))
        unverified, uncertain_visit = self.booked_charge(Decimal("71"))
        zone = ZoneInfo(self.business.timezone)
        received = datetime.combine(self.yesterday, time(hour=13), tzinfo=zone)
        unconfirmed = Payment.objects.create(business=self.business, client=self.patient_client, appointment=uncertain_visit,
            amount=Decimal("10"), currency="KZT", kind="receipt", method="cash", occurred_at=received,
            submission_id=uuid4(), request_hash="unverified test input", created_by=self.owner)
        Payment.objects.filter(pk=unconfirmed.pk).update(created_at=received)
        plan = VisitPlan.objects.create(business=self.business, client=self.patient_client,
            responsible_user=self.owner, created_by=self.owner)
        advance = Payment.objects.create(business=self.business, client=self.patient_client, plan=plan,
            amount=Decimal("35"), currency="KZT", kind="receipt", method="cash", occurred_at=timezone.now(),
            submission_id=uuid4(), request_hash="advance test input", created_by=self.owner)
        record_manual_payment_event(advance)
        advances_url = "/api/analytics/reports/balances/advances/"
        advance_before = self.client.get(advances_url, self.scope)
        self.assertEqual(advance_before.status_code, 200, advance_before.data)
        self.assertEqual(advance_before.data["total"], "35.00")
        self.assertEqual(self.save_term().status_code, 201)
        recorded = datetime.combine(self.yesterday, time(hour=16), tzinfo=zone)
        for fact, due in ((due_now, self.today), (unverified, self.yesterday)):
            ReceivableTermRevision.objects.create(event=fact, revision=1, due_date=due,
                                                 evidence="Synthetic agreement", recorded_by=self.owner)
        ReceivableTermRevision.objects.update(recorded_at=recorded)

        branch_filter = {"branch": self.appointment.branch_id}
        expected = {
            "overdue": (self.event.pk, "150.03", 0),
            "on_time": (due_now.pk, "80.00", 0),
            "no_due_date": (no_agreement.pk, "19.00", 0),
            "unverified": (unverified.pk, None, 1),
        }
        unfiltered = self.register(self.today, **branch_filter)
        self.assertEqual(unfiltered.data["total"], "249.03")
        self.assertEqual(unfiltered.data["unknown_count"], 1)
        snapshots = {}
        for state, (fact, total, unknown) in expected.items():
            with self.subTest(state=state):
                filters = branch_filter | {"aging": state}
                current = self.register(self.today, **filters)
                self.assertEqual(current.status_code, 200, current.data)
                self.assertEqual([row["source_fact"] for row in current.data["rows"]], [fact])
                self.assertEqual((current.data["total"], current.data["unknown_count"]), (total, unknown))
                download = self.register(self.today, **filters, export_revision=current.data["revision"])
                self.assertEqual(download.status_code, 200)
                exported = list(csv.DictReader(StringIO(download.content.decode("utf-8"))))
                self.assertEqual([(row["source_fact"], row["balance"]) for row in exported], [(str(fact), total or "")])
                snapshots[state] = current.data["revision"]
        self.assertEqual(len(set(snapshots.values())), len(expected))
        self.assertEqual(self.register(self.today, **branch_filter, aging="overdue",
                                       export_revision=snapshots["on_time"]).status_code, 409)
        historical = self.register(self.yesterday, **branch_filter, aging="on_time")
        self.assertEqual(historical.data["total"], "230.03")
        at_due = next(row for row in historical.data["rows"] if row["source_fact"] == self.event.pk)
        self.assertEqual(at_due["days_overdue"], 0)
        historical_file = self.register(self.yesterday, **branch_filter, aging="on_time",
                                        export_revision=historical.data["revision"])
        self.assertEqual(historical_file.status_code, 200)
        self.assertEqual(self.save_term(expected_revision=1, due_date=(self.today + timedelta(days=7)).isoformat()).status_code, 201)
        moved = self.register(self.today, **branch_filter, aging="overdue")
        self.assertEqual(moved.data["rows"], [])
        self.assertEqual(self.register(self.today, **branch_filter, aging="overdue",
                                       export_revision=snapshots["overdue"]).status_code, 409)
        self.assertEqual(self.register(self.yesterday, **branch_filter, aging="on_time").data, historical.data)
        old_file = self.register(self.yesterday, **branch_filter, aging="on_time", export_revision=historical.data["revision"])
        self.assertEqual(old_file.content, historical_file.content)
        self.assertEqual(self.client.get(advances_url, self.scope).data, advance_before.data)
        self.assertEqual(self.client.get(advances_url, self.scope | {"aging": "overdue"}).status_code, 400)
        self.assertEqual(self.register(self.today, aging="29_days").status_code, 400)
        self.client.force_authenticate(self.doctor)
        self.assertEqual(self.register(self.today, **branch_filter, aging="overdue").status_code, 403)
        self.assertEqual(self.register(self.yesterday, **branch_filter, aging="on_time",
                                       export_revision=historical.data["revision"]).status_code, 403)

    def test_register_and_csv_use_the_agreed_version_known_at_the_end_of_each_day(self):
        initial = self.register(self.yesterday)
        self.assertEqual(initial.status_code, 200, initial.data)
        row = initial.data["rows"][0]
        self.assertEqual((row["due_date"], row["days_overdue"], row["term_revision"]), (None, None, None))
        first = self.save_term()
        self.assertEqual(first.status_code, 201, first.data)
        local_zone = ZoneInfo(self.business.timezone)
        recorded = datetime.combine(self.yesterday, time(23, 59, 59), tzinfo=local_zone)
        ReceivableTermRevision.objects.filter(event=self.event, revision=1).update(recorded_at=recorded)
        on_due = self.register(self.yesterday)
        next_day = self.register(self.today)
        self.assertNotEqual(initial.data["revision"], on_due.data["revision"])
        self.assertEqual(on_due.data["rows"][0]["days_overdue"], 0)
        self.assertEqual(next_day.data["rows"][0]["days_overdue"], 1)
        for day, report in ((self.yesterday, on_due), (self.today, next_day)):
            exported = self.register(day, export_revision=report.data["revision"])
            self.assertEqual(exported.status_code, 200)
            row_csv = next(csv.DictReader(StringIO(exported.content.decode("utf-8"))))
            row_ui = report.data["rows"][0]
            self.assertEqual(row_csv["due_date"], row_ui["due_date"])
            self.assertEqual(row_csv["days_overdue"], str(row_ui["days_overdue"]))
            self.assertEqual(row_csv["balance"], "150.03")
        old_csv = self.register(self.yesterday, export_revision=on_due.data["revision"])
        new_due = self.today + timedelta(days=7)
        second = self.save_term(expected_revision=1, due_date=new_due.isoformat())
        self.assertEqual(second.status_code, 201, second.data)
        changed = self.register(self.today)
        self.assertEqual(changed.status_code, 200, changed.data)
        row = changed.data["rows"][0]
        self.assertEqual((row["due_date"], row["days_overdue"], row["term_revision"]), (new_due.isoformat(), 0, 2))
        self.assertNotEqual(changed.data["revision"], next_day.data["revision"])
        self.assertEqual(self.register(self.today, export_revision=next_day.data["revision"]).status_code, 409)
        self.assertEqual(self.register(self.yesterday).data, on_due.data)
        valid_old_csv = self.register(self.yesterday, export_revision=on_due.data["revision"])
        self.assertEqual(valid_old_csv.status_code, 200)
        self.assertEqual(valid_old_csv.content, old_csv.content)
        self.assertEqual(changed.data["total"], on_due.data["total"])
        self.assertFalse(Payment.objects.exists())

    def test_agreed_date_is_versioned_and_never_rewrites_prior_age(self):
        before = self.client.get(self.url, self.scope)
        self.assertEqual(before.status_code, 200, before.data)
        self.assertIsNone(before.data["current"])
        self.assertIsNone(before.data["days_overdue"])
        self.assertTrue(before.data["can_record"])
        token = uuid4().hex
        draft = self.save_term(token)
        self.assertEqual(draft.status_code, 201, draft.data)
        self.assertEqual(self.save_term(token).data, draft.data)
        self.assertEqual(self.save_term(evidence="Overlapping update").status_code, 409)
        first = self.client.get(self.url, self.scope)
        self.assertEqual((first.data["days_overdue"], first.data["balance"]), (1, "150.03"))
        revised = self.save_term(expected_revision=1, due_date=(self.today + timedelta(days=7)).isoformat(),
                                 evidence="Synthetic patient rescheduled payment")
        self.assertEqual(revised.status_code, 201, revised.data)
        latest = self.client.get(self.url, self.scope)
        self.assertEqual(latest.data["days_overdue"], 0)
        self.assertEqual([row["revision"] for row in latest.data["items"]], [2, 1])
        self.assertEqual([row["revision"] for row in self.client.get(self.url, self.scope | {"before": 2}).data["items"]], [1])
        history = self.client.get(self.url, self.scope | {"as_of": self.yesterday.isoformat()})
        self.assertEqual(history.status_code, 200, history.data)
        self.assertFalse(history.data["can_record"])
        self.assertEqual((history.data["current"], history.data["balance"], history.data["items"]), (None, "150.03", []))
        self.assertEqual(AuditLog.objects.filter(business=self.business, metadata__kind="receivable_due_date").count(), 2)
        self.assertEqual(FinancialEvent.objects.count(), 1)
        self.assertFalse(Payment.objects.exists())

    def test_settled_debt_cannot_add_terms_and_driver_keeps_existing_history(self):
        self.assertEqual(self.save_term().status_code, 201)
        record_payment(actor=self.owner, data=self.scope | {"amount": Decimal("150.03"), "client": self.patient_client.pk,
            "currency": "KZT", "appointment": self.appointment.pk, "method": "cash",
            "occurred_at": timezone.now(), "submission_id": uuid4()})
        response = self.client.get(self.url, self.scope)
        self.assertEqual(response.status_code, 200, response.data)
        self.assertFalse(response.data["can_record"])
        self.assertIsNone(response.data["balance"])
        self.assertIsNone(response.data["days_overdue"])
        self.assertEqual(response.data["current"]["revision"], 1)
        self.assertEqual(self.save_term(expected_revision=1).status_code, 409)
        self.assertEqual(ReceivableTermRevision.objects.count(), 1)
        self.assertEqual(self.register(self.today).data["rows"], [])
        FinancialEvent.objects.get(payment__isnull=False).delete()
        incomplete = self.register(self.today).data["rows"][0]
        self.assertEqual(incomplete["issue"], "missing_source")
        self.assertEqual((incomplete["balance"], incomplete["due_date"], incomplete["days_overdue"]), (None, None, None))

    def test_term_cannot_be_written_by_actor_without_network_finance_permissions(self):
        self.assertEqual(self.client.get(f"/api/receivables/{self.event.pk + 100}/terms/", self.scope).status_code, 404)
        self.assertEqual(self.save_term(evidence=" ").status_code, 400)
        self.client.force_authenticate(self.doctor)
        self.assertEqual(self.client.get(self.url, self.scope).status_code, 403)
        self.assertEqual(self.save_term().status_code, 403)
        self.assertEqual(self.register(self.today).status_code, 403)
        self.assertFalse(ReceivableTermRevision.objects.exists())

    def test_unmigrated_register_stays_readable_and_exposes_setup_state(self):
        with patch("apps.payments.receivable_terms.available", return_value=False):
            terms = self.client.get(self.url, self.scope)
            self.assertEqual(terms.data, {"state": "setup_required"})
            self.assertEqual(self.save_term().status_code, 409)
            opened = self.register(self.today)
            export = self.register(self.today, export_revision=opened.data["revision"])
            self.assertEqual(self.register(self.today, aging="no_due_date").status_code, 409)
        self.assertEqual(opened.status_code, 200, opened.data)
        self.assertEqual(opened.data["terms_state"], "setup_required")
        self.assertEqual(opened.data["rows"][0]["balance"], "150.03")
        self.assertEqual(export.status_code, 200)
        row = next(csv.DictReader(StringIO(export.content.decode("utf-8"))))
        self.assertEqual((row["due_date"], row["days_overdue"]), ("", ""))
