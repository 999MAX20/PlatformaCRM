import csv
from datetime import datetime, time, timedelta
from decimal import Decimal
from io import BytesIO, StringIO
from unittest.mock import patch
from uuid import uuid4
from zoneinfo import ZoneInfo

from django.test import TestCase, override_settings
from django.utils import timezone
from pypdf import PdfReader
from rest_framework.test import APIClient

from apps.accounts.models import User
from apps.analytics.financial_metrics import financial_report
from apps.branches.models import Branch, BranchAccess
from apps.businesses.models import BusinessCapability, BusinessMember
from apps.medical.encounter_content import COMPLETION_CLINICAL_FIELDS
from apps.medical.encounter_completion import complete_primary_encounter
from apps.medical.encounter_services import open_primary_encounter
from apps.medical.models import TreatmentParticipation
from apps.medical.tests_encounter_storage import MedicalEncounterStorageTests
from apps.medical.tests_patient_services import key
from apps.core.models import AuditLog
from apps.payments.financial_events import record_booked_visit_event, reverse_plan_charge_event
from apps.payments.models import BookingPriceBasis, FinancialEvent, Payment, PlanCompletionCorrection, PlanTerms, VisitCalculation
from apps.payments.services import record_payment
from apps.scheduling.models import VisitPlan, VisitPlanStep
from apps.services.models import Service


@override_settings(DENTAL_MEDICAL_RELEASE_ENABLED=True, DENTAL_FINANCIAL_EVENTS_ENABLED=True,
                   MEDICAL_DATA_KEYS={"test": key(7)},
                   MEDICAL_DATA_ACTIVE_KEY_ID="test", MEDICAL_IDENTITY_INDEX_KEY=key(8))
class VisitCalculationTests(TestCase):
    client_class = APIClient
    url = "/api/client-payments/visit-calculation/"

    @classmethod
    def setUpTestData(cls):
        MedicalEncounterStorageTests.setUpTestData.__func__(cls)
        cls.business.business_type = "dentistry"
        cls.business.save(update_fields=["business_type"])
        cls.member.staff_position = "doctor"
        cls.member.crm_access = {
            **cls.member.crm_access,
            "appointments": {"view": "own", "update": "own"},
            "medical_records": {"view": "own", "create": "own", "update": "own"},
        }
        cls.member.save(update_fields=["staff_position", "crm_access"])
        cls.patient.identity_status = "verified"
        cls.patient.verified_at = timezone.now()
        cls.patient.verified_by = cls.owner
        cls.patient.verification_evidence_encrypted = "synthetic-evidence"
        cls.patient.save(update_fields=["identity_status", "verified_at", "verified_by", "verification_evidence_encrypted"])
        cls.appointment.service = None
        cls.appointment.booking_reason = "Учебная причина"
        cls.appointment.save(update_fields=["service", "booking_reason"])
        cls.procedures = [str(uuid4()) for _ in range(3)]
        content = {field: "Учебные данные" for field in COMPLETION_CLINICAL_FIELDS if field != "procedures"}
        content["procedure_items"] = [
            {"id": pid, "service_name": "Клиническое описание", "teeth": [16], "description": "Закрытый текст",
             "duration_minutes": 15, **({"service_id": cls.service.pk} if index < 2 else {})}
            for index, pid in enumerate(cls.procedures)
        ]
        scope = {"actor": cls.doctor, "business_id": cls.business.pk, "patient_id": cls.patient.pk}
        cls.source, _ = open_primary_encounter(**scope, record_id=cls.record.pk, appointment_id=cls.appointment.pk,
            expected_patient_revision=cls.patient.revision, expected_appointment_updated_at=cls.appointment.updated_at,
            idempotency_key="visit-calculation-open", content=content)
        cls.appointment.refresh_from_db()
        complete_primary_encounter(**scope, encounter_id=cls.source.encounter_id, expected_revision=cls.source.revision,
            expected_appointment_updated_at=cls.appointment.updated_at, idempotency_key="visit-calculation-complete",
            reason="Учебное завершение визита")

    def setUp(self):
        self.params = {"business": self.business.pk, "appointment": self.appointment.pk}
        self.payload = {**self.params, "source_version": self.source.pk, "consent": True,
            "amounts": [{"procedure_id": pid, "amount": amount}
                        for pid, amount in zip(self.procedures, ("100.02", "50.01"))]}
        self.client.force_authenticate(self.owner)

    def test_unpriced_completed_visit_confirms_one_accrual_without_receiving_money(self):
        self.business.financial_source_mode = "manual"
        self.business.save(update_fields=["financial_source_mode"])
        BusinessCapability.objects.update_or_create(business=self.business, module_key="analytics",
            defaults={"is_enabled": True})
        self.appointment.refresh_from_db()
        self.assertEqual(self.appointment.status, "completed")
        self.assertIsNone(self.appointment.service_id)
        self.assertIsNone(self.appointment.booked_price)
        self.assertFalse(VisitPlanStep.objects.filter(appointment=self.appointment).exists())
        self.assertFalse(FinancialEvent.objects.exists())

        draft = self.client.get(self.url, self.params)
        self.assertEqual(draft.status_code, 200, draft.data)
        self.assertEqual(draft.data["state"], "pending")
        self.assertEqual(draft.data["excluded"], 1)
        print_path = "/api/client-payments/preliminary-receipt/"
        self.assertEqual(self.client.get(print_path, self.params).status_code, 404)
        payload = self.payload | {"amounts": [
            {"procedure_id": row["procedure_id"], "amount": amount}
            for row, amount in zip(draft.data["lines"], ("60000.00", "40000.00"), strict=True)
        ]}
        confirmed = self.client.post(self.url, payload, format="json")
        self.assertEqual(confirmed.status_code, 200, confirmed.data)
        self.assertEqual(confirmed.data["state"], "confirmed")
        self.assertEqual([Decimal(confirmed.data[field]) for field in ("total", "paid", "remaining")],
                         [Decimal("100000.00"), Decimal("0.00"), Decimal("100000.00")])
        for response in (draft, confirmed):
            self.assertEqual([line["name"] for line in response.data["lines"]], [self.service.name] * 2)
            for private in ("teeth", "diagnosis", "Учебные данные", "Закрытый текст", "Клиническое описание"):
                self.assertNotContains(response, private)

        repeat = self.client.post(self.url, payload, format="json")
        self.assertEqual(repeat.status_code, 200, repeat.data)
        self.assertEqual(repeat.data, confirmed.data)
        first, second = payload["amounts"]
        changed = payload | {"amounts": [first | {"amount": "60001.00"}, second]}
        self.assertEqual(self.client.post(self.url, changed, format="json").status_code, 409)
        self.assertEqual(self.client.get(self.url, self.params).data, confirmed.data)
        calculation = VisitCalculation.objects.get()
        charge = FinancialEvent.objects.get()
        self.assertEqual((charge.calculation_id, charge.kind, charge.amount),
                         (calculation.pk, FinancialEvent.Kinds.CHARGE, Decimal("100000.00")))
        self.assertEqual(charge.branch_id, self.appointment.branch_id)
        self.assertFalse(Payment.objects.exists())
        preliminary = self.client.get(print_path, self.params)
        self.assertEqual(preliminary.status_code, 200, getattr(preliminary, "data", None))
        printable = PdfReader(BytesIO(preliminary.content)).pages[0].extract_text()
        self.assertIn("100 000.00 KZT", printable)
        self.assertNotIn("Клиническое описание", printable)
        self.assertEqual(FinancialEvent.objects.count(), 1)
        self.assertFalse(Payment.objects.exists())
        report = self.client.get("/api/analytics/reports/cashflow/", {
            "business": self.business.pk, "branch": self.appointment.branch_id,
            "start": str(charge.effective_date), "end": str(charge.effective_date),
        })
        self.assertEqual(report.status_code, 200, report.data)
        self.assertEqual(report.data["rows"], [])

    def test_exact_source_amounts_existing_receipt_and_safe_repeat(self):
        draft = self.client.get(self.url, self.params)
        self.assertEqual(draft.status_code, 200, draft.data)
        self.assertEqual(draft.data["excluded"], 1)
        self.assertEqual([row["name"] for row in draft.data["lines"]], [self.service.name] * 2)
        for private in ("teeth", "Закрытый текст", "Клиническое описание"):
            self.assertNotContains(draft, private)
        record_payment(actor=self.owner, data={"business": self.business.pk, "amount": Decimal("40.00"),
            "client": self.patient_client.pk, "currency": self.business.currency, "appointment": self.appointment.pk,
            "method": "cash", "occurred_at": timezone.now(), "submission_id": uuid4()})
        result = self.client.post(self.url, self.payload, format="json")
        self.assertEqual(result.status_code, 200, result.data)
        self.assertEqual([Decimal(result.data[key]) for key in ("total", "paid", "remaining")],
                         [Decimal("150.03"), Decimal("40.00"), Decimal("110.03")])
        self.assertEqual(self.client.post(self.url, self.payload, format="json").data, result.data)
        self.assertEqual(self.client.get(self.url, self.params).data, result.data)
        self.assertEqual(Payment.objects.count(), 1)
        calculation = VisitCalculation.objects.get()
        self.assertEqual(calculation.source_id, self.source.pk)
        charge = FinancialEvent.objects.get(calculation=calculation)
        self.assertEqual(charge.kind, FinancialEvent.Kinds.CHARGE)
        self.assertEqual(charge.amount, Decimal("150.03"))
        self.assertEqual(charge.business_id, self.business.pk)
        self.assertEqual(charge.branch_id, self.appointment.branch_id)
        self.assertEqual(charge.occurred_at, calculation.confirmed_at)
        self.assertEqual(charge.service_ended_at, calculation.source.encounter.ended_at)
        self.assertEqual(FinancialEvent.objects.exclude(pk=charge.pk).get().kind, FinancialEvent.Kinds.RECEIPT)
        self.assertEqual(AuditLog.objects.filter(business=self.business, entity_type="VisitCalculation").count(), 1)
        changed = self.payload | {"amounts": [self.payload["amounts"][0] | {"amount": "80.00"}, self.payload["amounts"][1]]}
        self.assertEqual(self.client.post(self.url, changed, format="json").status_code, 409)

    def test_quick_debt_payment_uses_exact_visit_and_rechecks_the_balance(self):
        self.business.financial_source_mode = "manual"
        self.business.currency = "KZT"
        self.business.save(update_fields=["financial_source_mode", "currency"])
        debt_url = "/api/client-payments/visit-debt/"
        receipt_url = "/api/client-payments/"
        self.assertEqual(self.client.get(debt_url, self.params).data, {"remaining": None})
        self.assertEqual(self.client.post(self.url, self.payload, format="json").status_code, 200)
        self.assertEqual(self.client.get(debt_url, self.params).data, {"remaining": "150.03"})
        options = self.client.get("/api/client-payments/link-options/", {
            "business": self.business.pk, "kind": "appointment", "client": self.patient_client.pk, "completed_only": True,
        })
        self.assertEqual([row["id"] for row in options.data["results"]], [self.appointment.pk])
        receipt = {**self.params, "client": self.patient_client.pk, "currency": "KZT",
                   "method": "transfer", "occurred_at": timezone.now().isoformat(), "submission_id": str(uuid4()),
                   "expected_visit_debt": "150.03", "amount": "40.01"}
        cashier = User.objects.create_user(username="visit-debt-other-branch")
        member = BusinessMember.objects.create(business=self.business, user=cashier, role="accountant", crm_access={
            "payments": {"view": "business", "create": "business"}, "appointments": {"view": "business"},
            "clients": {"view": "business"}, "billing": {"view": "business"},
        })
        BranchAccess.objects.create(member=member).branches.add(self.second)
        other_branch = APIClient()
        other_branch.force_authenticate(cashier)
        self.assertIn(other_branch.get(debt_url, self.params).status_code, (403, 404))
        self.assertIn(other_branch.post(receipt_url, receipt, format="json").status_code, (403, 404))
        self.assertEqual(self.client.post(receipt_url, receipt | {"amount": "150.04"}, format="json").status_code, 400)
        self.assertEqual(self.client.post(receipt_url, receipt | {"appointment": None}, format="json").status_code, 400)
        self.assertFalse(Payment.objects.exists())
        posted = self.client.post(receipt_url, receipt, format="json")
        self.assertEqual(posted.status_code, 201, posted.data)
        self.assertEqual(Payment.objects.get().appointment_id, self.appointment.pk)
        replay = self.client.post(receipt_url, receipt, format="json")
        self.assertEqual((replay.status_code, replay.data["id"]), (200, posted.data["id"]))
        self.assertEqual(self.client.post(receipt_url, receipt | {"submission_id": str(uuid4())}, format="json").status_code, 409)
        self.assertEqual(self.client.get(debt_url, self.params).data, {"remaining": "110.02"})
        self.assertEqual(self.client.post(receipt_url, receipt | {"submission_id": str(uuid4()),
            "expected_visit_debt": "110.02", "amount": "110.02"}, format="json").status_code, 201)
        self.assertEqual(self.client.get(debt_url, self.params).data, {"remaining": "0.00"})
        self.assertEqual(Payment.objects.count(), 2)
        self.assertEqual(FinancialEvent.objects.filter(kind=FinancialEvent.Kinds.CHARGE).count(), 1)
        self.assertEqual(FinancialEvent.objects.filter(kind=FinancialEvent.Kinds.RECEIPT).count(), 2)
        self.client.force_authenticate(self.doctor)
        self.assertEqual(self.client.get(debt_url, self.params).status_code, 403)
        self.assertEqual(self.client.post(receipt_url, receipt, format="json").status_code, 403)

    def test_standalone_advance_settles_debt_reverses_and_preserves_cash(self):
        self.business.financial_source_mode = "manual"
        self.business.save(update_fields=["financial_source_mode"])
        BusinessCapability.objects.update_or_create(business=self.business, module_key="analytics",
                                                    defaults={"is_enabled": True})
        self.payload["amounts"][0]["amount"] = "60000"
        self.payload["amounts"][1]["amount"] = "40000"
        self.assertEqual(self.client.post(self.url, self.payload, format="json").status_code, 200)
        advance = self.client.post("/api/client-payments/", {
            "business": self.business.pk, "client": self.patient_client.pk, "advance_branch": self.first.pk,
            "amount": "60000", "currency": "KZT", "method": "card", "occurred_at": timezone.now(),
            "submission_id": str(uuid4()),
        }, format="json")
        self.assertEqual(advance.status_code, 201, advance.data)
        receipt = advance.data["id"]
        endpoint = "/api/client-payments/standalone-advance/"
        self.assertEqual(self.client.get(endpoint, self.params).data["receipts"][0]["available"], "60000.00")
        payload = self.params | {"receipt": receipt, "amount": "60000",
            "expected_available": "60000", "expected_debt": "100000", "basis": "Confirmed patient instruction"}
        post = lambda changes, key: self.client.post(endpoint, payload | changes, format="json", HTTP_IDEMPOTENCY_KEY=key)
        self.assertEqual(post({"amount": "60000.01"}, "above").status_code, 400)
        accepted = post({}, "original")
        self.assertEqual(accepted.status_code, 201, accepted.data)
        self.assertEqual(post({}, "original").data, accepted.data)
        self.assertEqual(post({}, "new-key").status_code, 409)
        result = self.client.get(self.url, self.params).data
        self.assertEqual((result["paid"], result["applied_advance"], result["remaining"]),
                         ("0.00", "60000.00", "40000.00"))
        facts = FinancialEvent.objects.filter(payment_id=receipt)
        self.assertEqual(facts.count(), 1)
        day = str(facts.get().effective_date)
        params = {"business": self.business.pk, "as_of": day, "branch": self.first.pk}
        for register, balance in (("advances", "0.00"), ("receivables", "40000.00")):
            response = self.client.get(f"/api/analytics/reports/balances/{register}/", params)
            self.assertEqual(response.status_code, 200, response.data)
            self.assertEqual(response.data["total"], balance)
        flow = self.client.get("/api/analytics/reports/cashflow/", {
            "business": self.business.pk, "start": day, "end": day, "branch": self.first.pk,
        })
        self.assertEqual([(row["payment"], row["amount"]) for row in flow.data["rows"]], [(receipt, "60000.00")])
        refund = {"business": self.business.pk, "original": receipt, "amount": "1", "occurred_at": timezone.now(),
                  "method": "card", "reason": "Synthetic", "submission_id": str(uuid4())}
        self.assertEqual(self.client.post("/api/client-payments/", refund, format="json").status_code, 400)
        reversal = self.params | {"allocation": accepted.data["id"], "basis": "Corrected allocation"}
        for status in (201, 200):
            response = self.client.post(endpoint, reversal, format="json", HTTP_IDEMPOTENCY_KEY="reversal")
            self.assertEqual(response.status_code, status, response.data)
        self.assertEqual(self.client.get(endpoint, self.params).data["remaining"], "100000.00")
        self.assertEqual(self.client.post("/api/client-payments/", refund, format="json").status_code, 201)

    def test_received_overpayment_keeps_gross_by_method_and_requires_explicit_remainder_action(self):
        from .models import PaymentRemainderReview

        self.business.financial_source_mode = "manual"
        self.business.save(update_fields=["financial_source_mode"])
        BusinessCapability.objects.update_or_create(business=self.business, module_key="analytics",
                                                    defaults={"is_enabled": True})
        self.payload["amounts"][0]["amount"] = "60000"
        self.payload["amounts"][1]["amount"] = "40000"
        self.assertEqual(self.client.post(self.url, self.payload, format="json").status_code, 200)
        scope = {"business": self.business.pk, "branch": self.first.pk}
        cash_endpoint = "/api/cash-shifts/"
        register = self.client.post(cash_endpoint + "register/", {"business": self.business.pk,
            "branch_id": self.first.pk, "name": "FP08 drawer"}, format="json", HTTP_IDEMPOTENCY_KEY="fp08-register")
        self.assertEqual(register.status_code, 201, register.data)
        shift = self.client.post(cash_endpoint, {"business": self.business.pk, "opening_amount": "0.00",
            "register_id": register.data["id"]}, format="json", HTTP_IDEMPOTENCY_KEY="fp08-shift")
        self.assertEqual(shift.status_code, 201, shift.data)
        endpoint = "/api/client-payments/received-payments/"
        body = self.params | {"submission_id": str(uuid4()), "confirmed_received": True, "occurred_at": timezone.now(),
            "payments": [{"amount":"70000", "method":"cash", "reference":"Shift slip 706"},
                         {"amount":"40000", "method":"card", "reference":"Terminal operation 407"}]}
        self.assertEqual(self.client.post(endpoint, body | {"confirmed_received": False}, format="json").status_code, 400)
        result = self.client.post(endpoint, body, format="json")
        self.assertEqual(result.status_code, 201, result.data)
        cash, card = result.data["payment_ids"]
        self.assertEqual((result.data["applied"], result.data["pending"], result.data["remaining"]),
                         ("100000.00", "10000.00", "0.00"))
        replayed = self.client.post(endpoint, body, format="json")
        self.assertEqual((replayed.status_code, replayed.data), (200, result.data))
        self.assertEqual(self.client.post(endpoint, body | {"submission_id": str(uuid4())}, format="json").status_code, 409)
        self.assertEqual(list(Payment.objects.order_by("pk").values_list("pk", "amount", "method")),
                         [(cash, Decimal(70000), "cash"), (card, Decimal(40000), "card")])
        review = PaymentRemainderReview.objects.get(receipt_id=card)
        self.assertEqual((review.appointment_id, review.amount, review.accepted_at),
                         (self.appointment.pk, Decimal(10000), None))
        day = str(FinancialEvent.objects.get(payment_id=card).effective_date)
        flow = self.client.get("/api/analytics/reports/cashflow/", scope | {"start": day, "end": day})
        self.assertEqual(flow.data["totals"]["receipts"], "110000.00")
        linked = self.client.post(f"{cash_endpoint}{shift.data['id']}/link/", {"business": self.business.pk,
            "revision": shift.data["revision"], "payment_id": cash}, format="json", HTTP_IDEMPOTENCY_KEY="fp08-cash")
        self.assertEqual(linked.status_code, 200, linked.data)
        self.assertEqual(Decimal(linked.data["expected_amount"]), Decimal(70000))
        advances = "/api/analytics/reports/balances/advances/"
        pending = self.client.get(advances, scope | {"as_of": day}).data["rows"][0]
        self.assertEqual((pending["balance"], pending["pending_amount"], pending["issue"]),
                         (None, "10000.00", "pending_review"))

        refund = {"business": self.business.pk, "original": card, "amount": "4000", "occurred_at": timezone.now(),
                  "method": "card", "reason": "Synthetic requested refund", "submission_id": str(uuid4())}
        self.assertEqual(self.client.post("/api/client-payments/", refund | {"method":"cash"}, format="json").status_code, 400)
        returned = self.client.post("/api/client-payments/", refund, format="json")
        self.assertEqual(returned.status_code, 201, returned.data)
        self.assertEqual(self.client.post("/api/client-payments/", refund, format="json").status_code, 200)
        self.assertEqual(Payment.objects.get(pk=returned.data["id"]).original_id, card)
        self.assertEqual(self.client.post("/api/client-payments/",
            refund | {"amount":"6000.01", "submission_id":str(uuid4())}, format="json").status_code, 400)

        keep = f"/api/client-payments/{card}/keep-remainder/"
        consent = {"business": self.business.pk, "basis": "Confirmed consent record 9"}
        for _ in range(2):
            accepted = self.client.post(keep, consent, format="json", HTTP_IDEMPOTENCY_KEY="keep")
            self.assertEqual((accepted.status_code, accepted.data), (200, {"id": card, "available": "6000.00"}))
        self.assertEqual(self.client.get(advances, scope | {"as_of": day}).data["total"], "6000.00")
        self.assertEqual(Payment.objects.count(), 3)
        self.assertEqual(self.client.get(self.url, self.params).data["remaining"], "0.00")
        totals = self.client.get("/api/analytics/reports/cashflow/", scope | {"start": day, "end": day}).data["totals"]
        self.assertEqual((totals["receipts"], totals["refunds"], totals["net"]),
                         ("110000.00", "4000.00", "106000.00"))
        current = self.client.get(f"{cash_endpoint}{shift.data['id']}/", {"business": self.business.pk})
        self.assertEqual(Decimal(current.data["expected_amount"]), Decimal(70000))

    def test_mixed_standalone_receipt_rejects_overpayment_without_a_client_balance(self):
        self.business.financial_source_mode = "manual"
        self.business.save(update_fields=["financial_source_mode"])
        amounts = [{"procedure_id": row["procedure_id"], "amount": amount}
                   for row, amount in zip(self.payload["amounts"], ("60000.00", "40000.00"), strict=True)]
        self.assertEqual(self.client.post(self.url, self.payload | {"amounts": amounts}, format="json").status_code, 200)
        payload = self.params | {"client": self.patient_client.pk, "currency": "KZT", "submission_id": str(uuid4()),
            "occurred_at": timezone.now().isoformat(), "payments": [
                {"method": "cash", "amount": "70000.00"}, {"method": "card", "amount": "40000.00"},
            ]}
        reply = self.client.post("/api/client-payments/mixed-receipt/", payload, format="json")
        self.assertEqual(reply.status_code, 400, reply.data)
        self.assertFalse(Payment.objects.exists())
        self.assertEqual(self.client.get("/api/client-payments/visit-debt/", self.params).data, {"remaining": "100000.00"})

    def test_mixed_confirmed_receipt_preserves_one_charge_and_correct_visit_debt(self):
        self.business.financial_source_mode = "manual"
        self.business.save(update_fields=["financial_source_mode"])
        BusinessCapability.objects.update_or_create(business=self.business, module_key="analytics",
            defaults={"is_enabled": True})
        amounts = [{"procedure_id": row["procedure_id"], "amount": amount}
                   for row, amount in zip(self.payload["amounts"], ("60000.00", "40000.00"), strict=True)]
        calculation = self.client.post(self.url, self.payload | {"amounts": amounts}, format="json")
        self.assertEqual(calculation.status_code, 200, calculation.data)
        self.assertEqual(Decimal(calculation.data["remaining"]), Decimal("100000.00"))
        charge = FinancialEvent.objects.get(
            calculation__appointment=self.appointment, kind=FinancialEvent.Kinds.CHARGE)

        endpoint = "/api/client-payments/mixed-receipt/"
        payload = self.params | {"client": self.patient_client.pk, "currency": "KZT", "submission_id": str(uuid4()),
            "occurred_at": timezone.now().isoformat(), "payments": [
                {"method": "cash", "amount": "30000.00"}, {"method": "card", "amount": "40000.00"},
            ]}
        saved = self.client.post(endpoint, payload, format="json")
        self.assertEqual(saved.status_code, 201, saved.data)
        replay = self.client.post(endpoint, payload, format="json")
        self.assertEqual(replay.status_code, 200, replay.data)
        self.assertEqual(replay.data, saved.data)
        payments = Payment.objects.filter(appointment=self.appointment)
        self.assertEqual(payments.count(), 2)
        self.assertEqual(dict(payments.values_list("method", "amount")),
                         {"cash": Decimal("30000.00"), "card": Decimal("40000.00")})
        settled = self.client.get(self.url, self.params)
        self.assertEqual(settled.status_code, 200, settled.data)
        self.assertEqual([Decimal(settled.data[key]) for key in ("total", "paid", "remaining")],
                         [Decimal("100000.00"), Decimal("70000.00"), Decimal("30000.00")])

        scope = {"business": self.business.pk, "branch": self.appointment.branch_id,
                 "start": str(charge.effective_date), "end": str(charge.effective_date)}
        cashflow = self.client.get("/api/analytics/reports/cashflow/", scope)
        self.assertEqual(cashflow.status_code, 200, cashflow.data)
        self.assertEqual(cashflow.data["totals"]["receipts"], "70000.00")
        self.assertEqual({row["payment"] for row in cashflow.data["rows"]}, set(payments.values_list("pk", flat=True)))
        pnl = self.client.get("/api/analytics/reports/profit-loss/", scope)
        self.assertEqual(pnl.status_code, 200, pnl.data)
        recognized = pnl.data["current"]["lines"]["recognized_net"]
        self.assertEqual((recognized["amount"], recognized["count"]), ("100000.00", 1))
        self.assertEqual(AuditLog.objects.filter(business=self.business, entity_type="VisitCalculation").count(), 1)

    def test_receivables_as_of_excludes_payment_first_recorded_later(self):
        self.business.financial_source_mode = "manual"
        self.business.save(update_fields=["financial_source_mode"])
        BusinessCapability.objects.update_or_create(business=self.business, module_key="analytics",
            defaults={"is_enabled": True})
        confirmed = self.client.post(self.url, self.payload, format="json")
        self.assertEqual(confirmed.status_code, 200, confirmed.data)
        zone = ZoneInfo(self.business.timezone)
        today = timezone.localdate(timezone=zone)
        yesterday = today - timedelta(days=1)
        yesterday_morning = datetime.combine(yesterday, time(hour=9), tzinfo=zone)
        charge = FinancialEvent.objects.get(kind=FinancialEvent.Kinds.CHARGE)
        FinancialEvent.objects.filter(pk=charge.pk).update(effective_date=yesterday,
            occurred_at=yesterday_morning, service_ended_at=yesterday_morning, recorded_at=yesterday_morning)
        report = "/api/analytics/reports/balances/receivables/"
        params = {"business": self.business.pk, "as_of": str(yesterday),
                  "branch": self.appointment.branch_id}
        before = self.client.get(report, params)
        self.assertEqual(before.status_code, 200, before.data)
        self.assertEqual(before.data["total"], "150.03")
        self.assertEqual(before.data["rows"][0]["id"], self.appointment.pk)
        self.assertEqual(before.data["rows"][0]["source_fact"], charge.pk)
        record_payment(actor=self.owner, data={"business": self.business.pk, "amount": Decimal("40.00"),
            "client": self.patient_client.pk, "currency": "KZT", "appointment": self.appointment.pk,
            "method": "cash", "occurred_at": yesterday_morning, "submission_id": uuid4()})
        self.assertEqual(self.client.get(report, params).data, before.data)
        current = self.client.get(report, params | {"as_of": str(today)}).data
        self.assertEqual(current["total"], "110.03")
        self.assertEqual(current["rows"][0]["applied"], "40.00")
        self.assertEqual(self.client.get(report, params | {"branch": "unassigned"}).data["rows"], [])
        download = self.client.get(report, params | {"export_revision": before.data["revision"]})
        self.assertEqual(download.status_code, 200)
        self.assertIn(b",150.03,0.00,0.00,150.03,", download.content)
        overview_url = "/api/analytics/reports/finance-overview/"
        overview_scope = {"business": self.business.pk, "start": str(yesterday), "end": str(today),
                          "branch": self.appointment.branch_id}
        overview = self.client.get(overview_url, overview_scope)
        self.assertEqual(overview.status_code, 200, overview.data)
        self.assertEqual(overview["Cache-Control"], "private, no-store")
        metrics = overview.data["metrics"]
        self.assertEqual(metrics["receipts"]["amount"], "40.00")
        self.assertEqual(metrics["accruals"]["amount"], "150.03")
        self.assertEqual(metrics["receivables"]["amount"], current["total"])
        self.assertIsNone(metrics["margin"]["amount"])
        self.assertEqual(metrics["material_costs"]["state"], "empty")
        self.assertEqual(overview.data["cash_groups"][0]["net"], "40.00")
        other = Branch.objects.create(business=self.business, name="Another test clinic")
        empty = self.client.get(overview_url, overview_scope | {"branch": other.pk})
        self.assertEqual(empty.data["metrics"]["accruals"]["state"], "empty")
        self.assertIsNone(empty.data["metrics"]["receivables"]["amount"])
        export_scope = overview_scope | {"export_revision": overview.data["revision"]}
        download_overview = self.client.get(overview_url, export_scope)
        self.assertEqual(download_overview.status_code, 200)
        exported = list(csv.DictReader(StringIO(download_overview.content.decode("utf-8"))))
        self.assertEqual({row["metric"]: row["amount"] for row in exported if not row["month"]},
                         {key: value["amount"] or "" for key, value in metrics.items()})
        self.assertEqual(self.client.get(overview_url, export_scope | {"branch": other.pk}).status_code, 409)
        FinancialEvent.objects.get(kind=FinancialEvent.Kinds.RECEIPT).delete()
        uncertain = self.client.get(report, params | {"as_of": str(today)}).data
        self.assertIsNone(uncertain["total"])
        self.assertEqual(uncertain["rows"][0]["issue"], "missing_source")
        incomplete = self.client.get(overview_url, overview_scope).data["metrics"]
        self.assertIsNone(incomplete["receivables"]["amount"])
        self.assertEqual(incomplete["receivables"]["unknown"], 1)
        self.assertEqual(self.client.get(overview_url, export_scope).status_code, 409)
        self.client.force_authenticate(self.doctor)
        self.assertEqual(self.client.get(report, params).status_code, 403)
        self.assertEqual(self.client.get(overview_url, export_scope).status_code, 403)

    def test_profit_loss_separates_cash_and_posts_charge_reversal_on_its_own_day(self):
        self.business.financial_source_mode = "manual"
        self.business.save(update_fields=["financial_source_mode"])
        BusinessCapability.objects.update_or_create(business=self.business, module_key="analytics",
            defaults={"is_enabled": True})
        zone = ZoneInfo(self.business.timezone)
        today = timezone.localdate(timezone=zone)
        yesterday = today - timedelta(days=1)
        rendered = datetime.combine(yesterday, time(hour=9), tzinfo=zone)
        receipt, _ = record_payment(actor=self.owner, data={"business": self.business.pk, "amount": Decimal("40.00"),
            "client": self.patient_client.pk, "currency": "KZT", "appointment": self.appointment.pk,
            "method": "cash", "occurred_at": rendered, "submission_id": uuid4()})
        FinancialEvent.objects.filter(payment=receipt).update(recorded_at=rendered)
        plan = VisitPlan.objects.create(business=self.business, client=self.patient_client,
            responsible_user=self.owner, created_by=self.owner)
        step = VisitPlanStep.objects.create(plan=plan, position=1, service=self.service, appointment=self.appointment)
        terms = PlanTerms.objects.create(plan=plan, revision=1, mode="per_visit", currency="KZT", total="150.03",
            lines=[], composition={}, reason="Test contract", consent=True, actor=self.owner)
        source = self.source.encounter.clinical_revisions.order_by("-revision").first()
        event = FinancialEvent.objects.create(business=self.business, branch=self.appointment.branch, currency="KZT",
            business_timezone=self.business.timezone, occurred_at=rendered, effective_date=yesterday,
            amount="150.03", kind=FinancialEvent.Kinds.PLAN_CHARGE, plan_step=step, plan_terms=terms,
            encounter_version=source, service_ended_at=rendered, correlation_id="synthetic-pnl", actor=self.owner)
        FinancialEvent.objects.filter(pk=event.pk).update(recorded_at=rendered)
        correction = PlanCompletionCorrection.objects.create(step=step, terms=terms, removed_price=Decimal("150.03"),
            released_amount=Decimal("0.00"), reason="Test reversal", actor=self.owner)
        reverse_plan_charge_event(correction)
        scope = {"business": self.business.pk, "start": str(today), "end": str(today),
                 "branch": self.appointment.branch_id, "compare": "true"}
        url = "/api/analytics/reports/profit-loss/"
        result = self.client.get(url, scope)
        self.assertEqual(result.status_code, 200, result.data)
        self.assertEqual(result.headers["Cache-Control"], "private, no-store")
        current, previous = (result.data[period]["lines"] for period in ("current", "previous"))
        self.assertEqual(result.data["previous"]["start"], str(yesterday))
        self.assertIsNone(current["charges"]["amount"])
        self.assertEqual(current["reversals"]["amount"], "150.03")
        self.assertEqual(current["recognized_net"]["amount"], "-150.03")
        self.assertEqual(previous["recognized_net"]["amount"], "150.03")
        self.assertEqual(current["material_costs"]["state"], "empty")
        for line in ("direct_costs", "gross_result", "operating_result", "tax", "net_result"):
            self.assertEqual((current[line]["state"], current[line]["amount"]), ("unknown", None))
        journal_scope = {"business": self.business.pk, "start": str(yesterday), "end": str(today)}
        journal = self.client.get("/api/analytics/reports/finance-journal/", journal_scope | {"kind": "accruals"})
        self.assertEqual(journal.status_code, 200, journal.data)
        self.assertEqual([row["kind"] for row in journal.data["rows"]], ["plan_charge_reversal", "plan_charge"])
        cash = self.client.get("/api/analytics/reports/finance-journal/", journal_scope | {"kind": "receipt"})
        self.assertEqual(cash.status_code, 200, cash.data)
        self.assertEqual([row["amount"] for row in cash.data["rows"]], ["40.00"])
        export_request = scope | {"export_revision": result.data["revision"]}
        export = self.client.get(url, export_request)
        self.assertEqual(export.status_code, 200)
        exported = list(csv.DictReader(StringIO(export.content.decode("utf-8"))))
        self.assertEqual({(row["period"], row["line"]): row["amount"] for row in exported},
                         {(name, key): value["amount"] or "" for name, lines in (("current", current), ("previous", previous))
                          for key, value in lines.items()})
        comparison_start = str(yesterday - timedelta(days=16))
        custom_scope = scope | {"compare_start": comparison_start, "compare_end": str(yesterday)}
        custom_response = self.client.get(url, custom_scope)
        self.assertEqual(custom_response.status_code, 200, custom_response.data)
        custom = custom_response.data
        self.assertEqual(custom["comparison_mode"], "custom")
        self.assertEqual((custom["previous"]["start"], custom["previous"]["end"]), (comparison_start, str(yesterday)))
        self.assertEqual(custom["previous"]["lines"]["recognized_net"]["amount"], "150.03")
        self.assertIsNone(custom["previous"]["lines"]["direct_costs"]["amount"])
        custom_export = self.client.get(url, custom_scope | {"export_revision": custom["revision"]})
        self.assertEqual(custom_export.status_code, 200)
        custom_rows = [row for row in csv.DictReader(StringIO(custom_export.content.decode("utf-8")))
                       if row["period"] == "comparison"]
        self.assertEqual({row["start"] for row in custom_rows}, {comparison_start})
        self.assertEqual(next(row for row in custom_rows if row["line"] == "recognized_net")["amount"], "150.03")
        self.assertEqual(self.client.get(url, custom_scope | {"export_revision": result.data["revision"]}).status_code, 409)
        self.assertEqual(self.client.get(url, scope | {"compare_start": comparison_start}).status_code, 400)
        self.assertEqual(self.client.get(url, custom_scope | {"compare": "false"}).status_code, 400)
        self.assertEqual(self.client.get(url, custom_scope | {"compare_end": str(today + timedelta(days=1))}).status_code, 400)
        self.assertEqual(self.client.get(url, custom_scope | {"compare_start": str(today)}).status_code, 400)

        other_branch = Branch.objects.create(business=self.business, name="Synthetic other branch")
        self.assertEqual(self.client.get(url, export_request | {"branch": other_branch.pk}).status_code, 409)
        separate = self.client.get(url, custom_scope | {"branch": other_branch.pk}).data
        self.assertIsNone(separate["previous"]["lines"]["recognized_net"]["amount"])
        self.client.force_authenticate(self.doctor)
        self.assertEqual(self.client.get(url, export_request).status_code, 403)

    def test_charge_and_calculation_roll_back_together_after_audit_failure(self):
        with patch("apps.payments.visit_calculations.write_actor_audit_log", side_effect=RuntimeError("Audit unavailable")) as audit:
            response = self.client.post(self.url, self.payload, format="json")
            self.assertEqual(response.status_code, 500)
        audit.assert_called_once()
        self.assertFalse(VisitCalculation.objects.exists())
        self.assertFalse(FinancialEvent.objects.exists())
        self.assertFalse(Payment.objects.exists())

    def test_report_shows_partial_accrual_only_with_full_financial_and_branch_access(self):
        self.business.financial_source_mode = "manual"
        self.business.save(update_fields=["financial_source_mode"])
        BusinessCapability.objects.update_or_create(business=self.business, module_key="analytics",
            defaults={"is_enabled": True})
        day = timezone.localdate(timezone=ZoneInfo(self.business.timezone))
        url = "/api/analytics/reports/accruals/"
        params = {"business": self.business.pk, "start": day.isoformat(), "end": day.isoformat()}
        empty = self.client.get(url, params)
        self.assertEqual(empty.status_code, 200, empty.data)
        self.assertEqual(empty.data["state"], "unknown")

        def do_report(actor):
            return financial_report(self.business, user=actor, start_date=day, end_date=day)

        initial = do_report(self.owner)
        self.assertEqual(initial["state"], "available", initial)
        self.assertEqual(initial["accrual_coverage"], {"state": "unknown", "posted_amount": None})
        response = self.client.post(self.url, self.payload, format="json")
        self.assertEqual(response.status_code, 200, response.data)
        report = do_report(self.owner)
        self.assertEqual(report["accrual_coverage"], {"state": "partial", "posted_amount": "150.03"})
        self.assertEqual(Decimal(report["net_receipts"]), Decimal("0"))
        self.assertIsNone(report["profit"])
        detail = self.client.get(url, params)
        self.assertEqual(detail.status_code, 200, detail.data)
        self.assertEqual(detail["Cache-Control"], "private, no-store")
        self.assertEqual(detail.data["total"], report["accrual_coverage"]["posted_amount"])
        row, = detail.data["rows"]
        self.assertEqual(row["visit_id"], self.appointment.pk)
        self.assertEqual(row["effective_date"], day.isoformat())
        self.assertNotContains(detail, "Закрытый текст")
        self.assertEqual(self.client.get(url, params | {"export_revision": empty.data["revision"]}).status_code, 409)
        export_params = params | {"export_revision": detail.data["revision"]}
        exported = self.client.get(url, export_params)
        self.assertEqual(exported.status_code, 200)
        csv_row, = csv.DictReader(StringIO(exported.content.decode()))
        self.assertEqual(csv_row["amount"], row["amount"])
        self.assertEqual(csv_row["coverage"], "partial")
        self.assertEqual(csv_row["visit_id"], str(row["visit_id"]))
        self.assertTrue(AuditLog.objects.filter(business=self.business, metadata__report="workspace_accruals").exists())
        previous_day = (day - timedelta(days=1)).isoformat()
        self.assertEqual(self.client.get(url, params | {"start": previous_day, "end": previous_day}).data["rows"], [])
        with patch("apps.analytics.accrual_register.MAX_REGISTER_ROWS", 0):
            self.assertEqual(self.client.get(url, params).data, {"state": "too_many", "limit": 0})
            self.assertEqual(self.client.get(url, export_params).status_code, 409)
        scoped_user = User.objects.create_user(username="limited-report-accountant", role="business_manager")
        scoped_member = BusinessMember.objects.create(business=self.business, user=scoped_user, role="manager",
            crm_access={resource: {"view": "business"}
                        for resource in ("analytics", "billing", "payments", "appointments", "clients")})
        grant = BranchAccess.objects.create(member=scoped_member)
        grant.branches.add(self.second)
        self.assertNotIn("accrual_coverage", do_report(scoped_user))
        self.client.force_authenticate(scoped_user)
        self.assertEqual(self.client.get(url, params).status_code, 403)
        self.assertEqual(self.client.get(url, export_params).status_code, 403)
        outsider = User.objects.create_user(username="out-of-business-analytics", email="outsider-finance@example.test")
        self.client.force_authenticate(outsider)
        self.assertEqual(self.client.get(url, params).status_code, 400)
        self.client.force_authenticate(self.owner)
        self.business.financial_source_mode = "external"
        self.business.save(update_fields=["financial_source_mode"])
        self.assertNotIn("accrual_coverage", do_report(self.owner))
        self.assertEqual(self.client.get(url, export_params).status_code, 403)

    def test_kpi_preview_uses_confirmed_charge_and_preserves_verified_total(self):
        self.business.financial_source_mode = "manual"
        self.business.save(update_fields=["financial_source_mode"])
        BusinessCapability.objects.update_or_create(business=self.business, module_key="analytics",
            defaults={"is_enabled": True})
        response = self.client.post(self.url, self.payload, format="json")
        self.assertEqual(response.status_code, 200, response.data)
        charge = FinancialEvent.objects.get(kind=FinancialEvent.Kinds.CHARGE)
        colleagues = [self.member]
        for i in range(2):
            user = User.objects.create_user(username=f"kpi-colleague-{i}", email=f"kpi-colleague-{i}@example.test")
            member = BusinessMember.objects.create(business=self.business, user=user, role="specialist")
            BranchAccess.objects.create(member=member).branches.add(self.first)
            colleagues.append(member)
        scope = {"business": self.business.pk, "basis": "rendered"}
        url = "/api/analytics/reports/kpi-preview/"
        available = self.client.get(url, scope)
        self.assertEqual(available.status_code, 200, available.data)
        self.assertEqual(available.data["facts"][0]["id"], charge.pk)
        self.assertEqual(self.client.get(url, scope | {"basis": "allocated"}).data["facts"], [])
        options = self.client.get(url, scope | {"event_id": charge.pk})
        self.assertEqual(options.status_code, 200, options.data)
        self.assertTrue(set(member.pk for member in colleagues).issubset(row["id"] for row in options.data["staff"]))
        shares = [{"member": member.pk, "percent": percent}
                  for member, percent in zip(colleagues, ("33.33", "33.33", "33.34"), strict=True)]
        payload = scope | {"event_id": charge.pk, "rate": "0.01", "verified": True, "shares": shares}
        preview = self.client.post(url, payload, format="json")
        self.assertEqual(preview.status_code, 200, preview.data)
        self.assertEqual(preview.data["state"], "ready")
        self.assertEqual(preview.data["total"], "0.02")
        self.assertEqual(sorted(row["amount"] for row in preview.data["rows"]), ["0.00", "0.01", "0.01"])
        self.assertEqual(self.client.post(url, payload | {"verified": False}, format="json").data["state"], "review_required")
        self.assertEqual(self.client.post(url, payload | {"shares": shares[:2]}, format="json").data["total"], None)
        self.assertEqual(self.client.post(url, payload | {"basis": "allocated"}, format="json").status_code, 404)
        self.client.force_authenticate(self.doctor)
        self.assertEqual(self.client.post(url, payload, format="json").status_code, 403)
        self.assertEqual(FinancialEvent.objects.count(), 1)

    def test_booked_service_replacement_confirms_new_amount_and_keeps_original_money(self):
        booked = Service.objects.create(business=self.business, name="Originally booked service",
                                        price_from=Decimal("200.00"), duration_minutes=30)
        self.appointment.service = booked
        self.appointment.booked_price = Decimal("200.00")
        self.appointment.save(update_fields=["service", "booked_price"])
        draft = self.client.get(self.url, self.params)
        self.assertEqual(draft.status_code, 200, draft.data)
        self.assertEqual(draft.data["state"], "pending")
        self.assertEqual(draft.data["booking"], {"service": booked.pk, "name": booked.name,
                                                 "price": "200.00", "currency": None})
        self.assertNotContains(draft, "Закрытый текст")
        self.assertEqual(self.client.post(self.url, self.payload, format="json").status_code, 400)
        confirmed = self.payload | {"reason": "Client confirmed the performed services"}
        outdated = confirmed | {"source_version": self.source.pk + 1000}
        self.assertEqual(self.client.post(self.url, outdated, format="json").status_code, 409)
        self.assertEqual(self.client.post(self.url, confirmed | {"consent": False}, format="json").status_code, 400)

        record_payment(actor=self.owner, data={"business": self.business.pk, "amount": Decimal("160.00"),
            "client": self.patient_client.pk, "currency": self.business.currency, "appointment": self.appointment.pk,
            "method": "cash", "occurred_at": timezone.now(), "submission_id": uuid4()})
        saved = self.client.post(self.url, confirmed, format="json")
        self.assertEqual(saved.status_code, 200, saved.data)
        self.assertEqual([Decimal(saved.data[key]) for key in ("total", "paid", "remaining", "overpaid")],
                         [Decimal("150.03"), Decimal("160.00"), Decimal("0.00"), Decimal("9.97")])
        self.appointment.refresh_from_db()
        self.assertEqual(self.appointment.booked_price, Decimal("200.00"))
        self.assertEqual(self.appointment.status, "completed")
        self.assertEqual(Payment.objects.count(), 1)
        calculation = VisitCalculation.objects.get(appointment=self.appointment)
        audit = AuditLog.objects.get(business=self.business, entity_type="VisitCalculation", entity_id=str(calculation.pk))
        self.assertEqual(audit.metadata["booked_terms"]["price"], "200.00")
        self.assertIsNone(audit.metadata["booked_terms"]["currency"])
        self.assertEqual(audit.metadata["calculated_currency"], "KZT")
        self.assertEqual(audit.metadata["reason"], confirmed["reason"])
        self.assertEqual(self.client.post(self.url, confirmed, format="json").data, saved.data)

    def test_exact_booked_service_retains_agreed_price(self):
        self.appointment.service = self.service
        self.appointment.booked_price = Decimal("200.00")
        self.appointment.save(update_fields=["service", "booked_price"])
        BookingPriceBasis.objects.create(appointment=self.appointment, service=self.service,
            amount=self.appointment.booked_price, currency="KZT")
        line = {"procedure_id": self.procedures[0], "service_id": self.service.pk, "name": self.service.name}
        self.appointment.refresh_from_db()
        self.source.refresh_from_db()
        record_booked_visit_event(self.appointment, version=self.source, items=[line],
                                  service_ended_at=self.source.encounter.ended_at, actor=self.doctor)
        data = self.payload | {"amounts": [{"procedure_id": self.procedures[0], "amount": "100.00"}],
                               "reason": "Unexpected new price"}
        self.business.financial_source_mode = "manual"
        self.business.currency = "KZT"
        self.business.save(update_fields=["financial_source_mode", "currency"])
        debt_url = "/api/client-payments/visit-debt/"
        self.assertEqual(self.client.get(debt_url, self.params).data, {"remaining": "200.00"})
        self.business.currency = "USD"
        self.business.save(update_fields=["currency"])
        self.assertEqual(self.client.get(debt_url, self.params).data, {"remaining": None})
        with patch("apps.payments.visit_calculations._lines", return_value=([line], 0)):
            result = self.client.get(self.url, self.params).data
            self.assertEqual((result["state"], result["total"], result["currency"]), ("booked", "200.00", "KZT"))
            self.assertEqual(self.client.post(self.url, data, format="json").status_code, 409)
        self.assertFalse(VisitCalculation.objects.exists())
        self.assertEqual(FinancialEvent.objects.count(), 1)

    def test_older_booking_with_unknown_price_basis_can_confirm_current_price(self):
        self.appointment.service = self.service
        self.appointment.booked_price = Decimal("200.00")
        self.appointment.save(update_fields=["service", "booked_price"])
        line = {"procedure_id": self.procedures[0], "service_id": self.service.pk, "name": self.service.name}
        data = self.payload | {"amounts": [{"procedure_id": self.procedures[0], "amount": "200.00"}],
                               "reason": "The patient accepted the price in KZT"}
        with patch("apps.payments.visit_calculations._lines", return_value=([line], 0)):
            self.assertEqual(self.client.get(self.url, self.params).data["state"], "pending")
            confirmed = self.client.post(self.url, data, format="json")
        self.assertEqual(confirmed.status_code, 200, confirmed.data)
        self.assertEqual(confirmed.data["currency"], "KZT")
        self.assertEqual(FinancialEvent.objects.get().amount, Decimal("200.00"))

    def test_validation_and_finance_permissions(self):
        for update, code in [
            ({"source_version": self.source.pk + 1}, 409),
            ({"consent": False}, 400),
            ({"amounts": self.payload["amounts"][:1]}, 400),
            ({"amounts": [self.payload["amounts"][0]] * 2}, 400),
            ({"amounts": [self.payload["amounts"][0], {"procedure_id": self.procedures[-1], "amount": "1.00"}]}, 400),
        ]:
            self.assertEqual(self.client.post(self.url, self.payload | update, format="json").status_code, code)
        doctor = APIClient()
        doctor.force_authenticate(self.doctor)
        self.assertEqual(doctor.get(self.url, self.params).status_code, 403)
        self.assertEqual(doctor.post(self.url, self.payload, format="json").status_code, 403)
        self.assertFalse(VisitCalculation.objects.exists())

    def test_branch_scoped_cashier_cannot_load_or_confirm_another_branch(self):
        cashier = User.objects.create_user(username="calculation-cashier")
        member = BusinessMember.objects.create(business=self.business, user=cashier, role="accountant", crm_access={
            "payments": {"view": "business", "manage": "business"}, "appointments": {"view": "business"},
            "clients": {"view": "business"}, "billing": {"view": "business"},
        })
        BranchAccess.objects.create(member=member).branches.add(self.second)
        api = APIClient()
        api.force_authenticate(cashier)
        self.assertIn(api.get(self.url, self.params).status_code, (403, 404))
        self.assertIn(api.post(self.url, self.payload, format="json").status_code, (403, 404))
        self.assertFalse(VisitCalculation.objects.exists())

    def test_history_after_completion_uses_current_participation_in_the_visit_branch(self):
        api = APIClient()
        api.force_authenticate(self.doctor)
        endpoint = "/api/medical/encounters/completed-history-scope/"
        scope = {"business_id": self.business.pk, "appointment_id": self.appointment.pk}
        self.assertEqual(api.get(endpoint, scope).status_code, 403)

        now = timezone.now()
        participation = TreatmentParticipation.objects.create(patient=self.patient, member=self.member, branch=self.first,
            state="active", proposed_at=now, accepted_at=now, proposed_by=self.owner)
        response = api.get(endpoint, scope)
        self.assertEqual(response.status_code, 200, response.data)
        self.assertEqual(response.data["version_id"], self.source.pk)
        self.assertEqual(response.data["participation_id"], participation.pk)
        TreatmentParticipation.objects.filter(pk=participation.pk).update(state="revoked", closed_at=timezone.now(),
                                                                            closed_by=self.owner)
        self.assertEqual(api.get(endpoint, scope).status_code, 403)

    def test_visit_already_covered_by_a_plan_cannot_be_charged_again(self):
        plan = VisitPlan.objects.create(business=self.business, client=self.patient_client,
            responsible_user=self.owner, created_by=self.owner)
        VisitPlanStep.objects.create(plan=plan, position=1, service=self.service, appointment=self.appointment)
        self.assertEqual(self.client.get(self.url, self.params).data, {"state": "unavailable"})
        self.assertEqual(self.client.post(self.url, self.payload, format="json").status_code, 409)
        self.assertFalse(VisitCalculation.objects.exists())
