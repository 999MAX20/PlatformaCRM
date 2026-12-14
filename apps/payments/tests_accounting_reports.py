import csv
from datetime import timedelta
from decimal import Decimal
from io import BytesIO, StringIO
from uuid import uuid4
from zoneinfo import ZoneInfo

from django.test import TestCase, override_settings
from django.utils import timezone
from rest_framework.test import APIClient

from apps.accounts.models import User
from apps.branches.models import Branch
from apps.businesses.models import Business, BusinessMember
from apps.core.models import AuditLog
from apps.medical.encounter_content import append_encounter_revision
from apps.medical.tests_patient_services import key
from apps.medical import tests_reception_api as fixture
from .financial_events import record_booked_visit_event, record_manual_payment_event
from .models import BookingPriceBasis, FinancialEvent, Payment


@override_settings(DENTAL_MEDICAL_RELEASE_ENABLED=True, DENTAL_FINANCIAL_EVENTS_ENABLED=True,
                   MEDICAL_DATA_KEYS={"test": key(7)}, MEDICAL_DATA_ACTIVE_KEY_ID="test", MEDICAL_IDENTITY_INDEX_KEY=key(8))
class AccountingReportTests(TestCase):
    client_class = APIClient
    setUpTestData = classmethod(fixture.ReceptionAPITests.setUpTestData.__func__)
    path = "/api/cash-shifts/accounting-report/"

    def setUp(self):
        self.business.financial_source_mode = "manual"
        self.business.save(update_fields=["financial_source_mode"])
        BusinessMember.objects.get_or_create(business=self.business, user=self.owner, defaults={"role": "owner"})
        self.scope = {"business": self.business.pk}
        self.today = timezone.localdate(timezone=ZoneInfo(self.business.timezone))
        self.yesterday = self.today - timedelta(days=1)
        self.appointment.service = self.service
        self.appointment.status = "completed"
        self.appointment.booked_price = Decimal("150.03")
        self.appointment.save(update_fields=["service", "status", "booked_price"])
        BookingPriceBasis.objects.update_or_create(appointment=self.appointment, defaults={
            "service": self.service, "amount": self.appointment.booked_price, "currency": "KZT"})
        version = append_encounter_revision(encounter=self.encounter_record, author=self.doctor, content={})
        record_booked_visit_event(self.appointment, version=version, items=[{"service_id": self.service.pk}],
                                  service_ended_at=timezone.now(), actor=self.doctor)
        self.reader = User.objects.create_user(username="report-reader")
        self.accountant = BusinessMember.objects.create(
            business=self.business, user=self.reader, role="accountant", staff_position="accountant",
            crm_access={"cash_accounting_reports": {"view": "business"}})
        self.receipt("40.02")
        self.receipt("90.00", advance=True)
        self.client.force_authenticate(self.reader)

    def receipt(self, amount, *, advance=False, post=True):
        payment = Payment.objects.create(
            business=self.business, client=self.patient_client, appointment=None if advance else self.appointment,
            advance_branch=self.first if advance else None, kind="receipt", method="transfer" if advance else "card",
            amount=Decimal(amount), currency="KZT", occurred_at=timezone.now(), submission_id=uuid4(),
            created_by=self.owner, request_hash="fixture")
        if post:
            record_manual_payment_event(payment)

    def read(self, report, **params):
        filters = {"report": report, "end": self.today.isoformat(), **self.scope}
        if report in ("cashflow", "journal"):
            filters["start"] = self.yesterday.isoformat()
        return self.client.get(self.path, filters | params)

    def test_exact_registers_and_files_without_clinical_data_or_financial_writes(self):
        from openpyxl import load_workbook
        from pypdf import PdfReader

        for report, count in (("cashflow", 2), ("journal", 3), ("receivables", 1), ("advances", 1)):
            with self.subTest(report=report):
                result = self.read(report)
                self.assertEqual(result.status_code, 200, result.data)
                self.assertEqual(result["Cache-Control"], "private, no-store")
                data = result.data
                self.assertEqual(data["count"], count)
                self.assertNotIn(self.patient_client.full_name, result.content.decode())
                self.assertNotIn("client_name", result.content.decode())
                if report == "cashflow":
                    self.assertEqual(data["totals"]["net"], "130.02")
                    self.assertNotIn("client", data["rows"][0])
                elif report == "journal":
                    self.assertNotIn("totals", data)
                    self.assertNotIn("visit", data["rows"][0])
                    self.assertEqual(data["rows"][-1]["kind"], "booked_charge")
                else:
                    self.assertEqual(data["total"], "110.01" if report == "receivables" else "90.00")
                for fmt in ("csv", "xlsx", "pdf"):
                    result = self.read(report, revision=data["revision"], export_format=fmt)
                    self.assertEqual(result.status_code, 200)
                    self.assertEqual(result["Cache-Control"], "private, no-store")
                    if fmt == "csv":
                        rows = list(csv.DictReader(StringIO(result.content.decode("utf-8-sig"))))
                        self.assertEqual([int(row["id"]) for row in rows], [row["id"] for row in data["rows"]])
                        for row, item in zip(rows, data["rows"], strict=True):
                            self.assertEqual(row["revision"], data["revision"])
                            for field, value in item.items():
                                self.assertEqual(row[field], str(value) if value is not None else "")
                    elif fmt == "xlsx":
                        book = load_workbook(BytesIO(result.content), read_only=True)
                        self.assertEqual(len(list(book["Rows"].values)), count + 1)
                        self.assertEqual(dict(book["Summary"].values)["revision"], data["revision"])
                        book.close()
                    else:
                        content = "".join(p.extract_text() for p in PdfReader(BytesIO(result.content)).pages)
                        self.assertIn(data["revision"], content)
                        self.assertNotIn(self.patient_client.full_name, content)
        self.assertEqual(AuditLog.objects.filter(business=self.business, metadata__entity_type="cash_accounting_report").count(), 12)
        self.assertEqual((Payment.objects.count(), FinancialEvent.objects.count()), (2, 3))

    def test_filters_full_selection_revision_unknown_and_no_silent_truncation(self):
        for _ in range(50):
            self.receipt("1.00")
        full = self.read("journal", kind="receipt").data
        self.assertEqual(full["count"], 52)
        exported = self.read("journal", kind="receipt", revision=full["revision"], export_format="csv")
        self.assertEqual(len(list(csv.DictReader(StringIO(exported.content.decode("utf-8-sig"))))), 52)
        self.assertEqual(self.read("journal", kind="booked_charge", revision=full["revision"], export_format="pdf").status_code, 409)
        self.assertEqual(self.read("cashflow", method="transfer").data["totals"]["net"], "90.00")
        self.assertEqual(self.read("advances", client=self.patient_client.pk).data["total"], "90.00")
        empty = Branch.objects.create(business=self.business, name="Empty")
        self.assertEqual(self.read("cashflow", branch_id=empty.pk).data["count"], 0)
        self.assertEqual(self.read("cashflow", kind="charge").status_code, 400)
        self.assertEqual(self.read("journal", shift_id=11).status_code, 400)
        self.assertEqual(self.read("receivables", start=self.today).status_code, 400)
        self.assertEqual(self.read("journal", export_format="xlsx").status_code, 400)
        self.receipt("2.00")
        self.assertEqual(self.read("journal", kind="receipt", revision=full["revision"], export_format="csv").status_code, 409)
        self.receipt("1.00", post=False)
        uncertain = self.read("receivables").data
        self.assertIsNone(uncertain["total"])
        self.assertEqual(uncertain["unknown_count"], 1)
        self.assertIsNone(uncertain["rows"][0]["balance"])

    def test_current_business_explicit_read_grant_and_revocation_at_each_download(self):
        other = Business.objects.create(owner=self.owner, name="Other", slug="other-ledger", business_type="dentistry")
        branch = Branch.objects.create(business=other, name="Elsewhere")
        revisions = {}
        for report in ("cashflow", "journal", "receivables", "advances"):
            revisions[report] = self.read(report).data["revision"]
            self.assertEqual(self.read(report, business=other.pk).status_code, 403)
            self.assertEqual(self.read(report, branch_id=branch.pk).status_code, 400)
        self.assertEqual(self.client.get("/api/cash-shifts/", self.scope).status_code, 403)
        self.assertEqual(self.client.get("/api/client-payments/", self.scope).status_code, 403)
        self.assertEqual(self.client.post(self.path, self.scope, format="json").status_code, 405)
        self.assertEqual(self.client.post("/api/cash-shifts/register/", self.scope | {
            "name": "Front desk", "branch_id": self.first.pk}, format="json").status_code, 403)
        BusinessMember.objects.filter(pk=self.accountant.pk).update(crm_access={})
        for report, revision in revisions.items():
            self.assertEqual(self.read(report).status_code, 403)
            for fmt in ("csv", "xlsx", "pdf"):
                self.assertEqual(self.read(report, revision=revision, export_format=fmt).status_code, 403)
        self.client.force_authenticate(self.owner)
        result = self.read("journal")
        self.assertEqual(result.status_code, 200, result.data)
        self.assertEqual(self.client.get(self.path, self.scope).status_code, 200)

    def test_unavailable_ledger_never_exports_a_partial_register(self):
        from unittest.mock import patch

        ready = self.read("cashflow").data
        with patch("apps.payments.cashflow_report.MAX_MOVEMENTS", 1):
            result = self.read("cashflow").data
            self.assertEqual(result["state"], "too_many")
            self.assertNotIn("rows", result)
            self.assertEqual(self.read("cashflow", revision=ready["revision"], export_format="xlsx").status_code, 409)
        with self.settings(DENTAL_FINANCIAL_EVENTS_ENABLED=False):
            self.assertEqual(self.read("cashflow").status_code, 403)
        self.business.financial_source_mode = "external"
        self.business.save(update_fields=["financial_source_mode"])
        self.assertEqual(self.read("cashflow").status_code, 403)
        self.assertEqual(self.read("cashflow", revision=ready["revision"], export_format="pdf").status_code, 403)
