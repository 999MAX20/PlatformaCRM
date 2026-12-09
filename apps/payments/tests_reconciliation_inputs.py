import csv
from datetime import UTC, datetime, timedelta
from decimal import Decimal
from io import StringIO
from types import SimpleNamespace
from unittest.mock import patch
from uuid import uuid4

from django.core.files.uploadedfile import SimpleUploadedFile
from django.test import TestCase, override_settings

from apps.analytics.tests_manual_finance import SelectedFinancialSourceFixtures
from apps.branches.models import Branch, BranchAccess
from apps.businesses.models import Business, BusinessMember
from apps.clients.models import Client
from apps.core.antivirus import ScanUnavailable
from apps.core.models import AuditLog
from apps.integrations.models import BusinessEvent
from apps.scheduling.models import Appointment
from .financial_events import record_manual_payment_event
from .models import FinancialEvent, Payment, ReconciliationInput


@override_settings(DENTAL_FINANCIAL_EVENTS_ENABLED=True)
class NormalizedReconciliationTests(SelectedFinancialSourceFixtures, TestCase):
    url = "/api/analytics/reports/reconciliation/"

    def setUp(self):
        super().setUp()
        self.business.business_type = self.other_business.business_type = Business.BusinessTypes.DENTISTRY
        self.other_business.financial_source_mode = "manual"
        self.business.save(update_fields=["business_type"])
        self.other_business.save(update_fields=["business_type", "financial_source_mode"])
        self.branch = Branch.objects.create(business=self.business, name="Main branch")
        self.neighbor = Branch.objects.create(business=self.business, name="Second branch")
        self.foreign = Branch.objects.create(business=self.other_business, name="Foreign branch")
        self.at = datetime(2025, 11, 18, 9, tzinfo=UTC)
        self.query = {"business": self.business.pk, "source": "normalized_input", "branch": self.branch.pk,
                      "start": self.at.date().isoformat(), "end": self.at.date().isoformat()}
        self.input = {"branch_id": self.branch.pk, "source_date": self.at.date().isoformat(),
                      "reference": "normalized-001", "kind": "receipt", "amount": "90.00"}

    def movement(self, branch, *, amount="90.00", at=None):
        at = at or self.at
        client = self.person if branch.business_id == self.business.pk else Client.objects.create(
            business=branch.business, full_name="Foreign synthetic customer",
        )
        visit = Appointment.objects.create(business=branch.business, branch=branch, client=client,
                                           start_at=at, end_at=at + timedelta(minutes=15))
        payment = Payment.objects.create(business=branch.business, client=client, appointment=visit,
            kind="receipt", method="transfer", currency="KZT", amount=Decimal(amount), occurred_at=at,
            submission_id=uuid4(), request_hash="synthetic-reconciliation")
        fact = record_manual_payment_event(payment)
        FinancialEvent.objects.filter(pk=fact.pk).update(recorded_at=at)
        return payment

    def submit(self, **changes):
        return self.api.post(f"{self.url}?business={self.business.pk}", {**self.input, **changes}, format="json")

    def upload_statement(self, *lines, branch=None):
        payload = "\ufeffreference,source_date,kind,amount,currency\n" + "\n".join(lines) + "\n"
        return self.api.post(f"{self.url}?business={self.business.pk}", {
            "branch_id": branch.pk if branch else self.branch.pk,
            "statement": SimpleUploadedFile("normalized.csv", payload.encode(), content_type="text/csv"),
        }, format="multipart")

    def test_ambiguous_candidates_stay_unlinked_in_report_and_csv(self):
        empty = self.api.get(self.url, self.query)
        self.assertEqual(empty.status_code, 200, empty.data)
        self.assertEqual((empty.data["rows"], empty.data["issue_count"]), ([], 0))
        first, second = self.movement(self.branch), self.movement(self.branch)
        single = self.movement(self.branch, amount="91.00")
        self.movement(self.neighbor)
        self.movement(self.foreign)
        self.movement(self.branch, at=self.at + timedelta(days=1))
        before = {model: list(model.objects.order_by("pk").values()) for model in (Payment, FinancialEvent, BusinessEvent)}

        imported = self.submit()
        self.assertEqual(imported.status_code, 201, imported.data)
        repeat = self.submit()
        self.assertEqual((repeat.status_code, repeat.data), (200, imported.data))
        self.assertEqual(self.submit(amount="90.01").status_code, 409)
        self.assertEqual(self.submit(reference="normalized-single", amount="91.00").status_code, 201)
        self.assertEqual(self.submit(reference="normalized-missing", amount="92.00").status_code, 201)
        self.assertEqual(self.submit(branch_id=self.neighbor.pk).status_code, 201)

        report = self.api.get(self.url, self.query)
        self.assertEqual(report.status_code, 200, report.data)
        self.assertEqual(report.data["issue_count"], 3)
        self.assertEqual(report.data["sections"][0]["matched_count"], 0)
        ambiguous, review, unmatched = report.data["rows"]
        self.assertEqual((ambiguous["source_id"], ambiguous["expected"]), (imported.data["id"], "90.00"))
        self.assertEqual((ambiguous["issue"], ambiguous["candidate_count"], ambiguous["candidate_payments"]),
                         ("ambiguous_candidates", 2, [first.pk, second.pk]))
        self.assertEqual((review["issue"], review["candidate_payments"]), ("review_required", [single.pk]))
        self.assertEqual((unmatched["issue"], unmatched["candidate_payments"]), ("no_candidate", []))
        for row in report.data["rows"]:
            self.assertIsNone(row["fact_id"])
            self.assertIsNone(row["recorded"])
            self.assertNotIn("payment_reference", row)

        filters = {**self.query, "export_revision": report.data["revision"], "issue": "ambiguous_candidates"}
        exported = self.api.get(self.url, filters)
        self.assertEqual(exported.status_code, 200, exported.data if hasattr(exported, "data") else "")
        row, = csv.DictReader(StringIO(exported.content.decode("utf-8-sig")))
        self.assertEqual((row["reference"], row["fact_id"], row["candidate_count"], row["candidate_payments"]),
                         (self.input["reference"], "", "2", f"{first.pk} {second.pk}"))
        self.assertEqual(AuditLog.objects.filter(entity_type="ReconciliationInput").count(), 4)
        self.assertEqual(ReconciliationInput.objects.count(), 4)
        for model, records in before.items():
            self.assertEqual(list(model.objects.order_by("pk").values()), records)

        self.movement(self.neighbor)
        self.assertEqual(self.api.get(self.url, filters).content, exported.content)
        self.movement(self.branch)
        self.assertEqual(self.api.get(self.url, filters).status_code, 409)

    def test_invalid_input_and_revoked_access_do_not_expose_or_record_data(self):
        for changes in ({"branch_id": self.foreign.pk}, {"amount": "0"}, {"reference": "=SUM(1)"},
                        {"source_date": "9998-01-01"}, {"kind": "charge"}):
            self.assertEqual(self.submit(**changes).status_code, 400, changes)
        self.assertFalse(ReconciliationInput.objects.exists())
        self.assertEqual(self.submit().status_code, 201)
        member = BusinessMember.objects.create(business=self.business, user=self.other_owner, role="accountant",
            crm_access={resource: {"view": "business"} for resource in
                        ("analytics", "appointments", "billing", "clients", "payments")})
        grant = BranchAccess.objects.create(member=member, all_branches=True)
        grant.branches.add(self.branch)
        self.api.force_authenticate(self.other_owner)
        report = self.api.get(self.url, self.query)
        self.assertEqual(report.status_code, 200, report.data)
        self.assertFalse(report.data["can_add_input"])
        self.assertEqual(self.submit(reference="not-authorized").status_code, 403)
        grant.all_branches = False
        grant.save(update_fields=["all_branches"])
        denied = self.api.get(self.url, {**self.query, "export_revision": report.data["revision"]})
        self.assertEqual(denied.status_code, 403)
        self.assertNotIn("Content-Disposition", denied)
        self.assertNotIn("rows", denied.data)
        self.assertEqual(ReconciliationInput.objects.count(), 1)

    @patch("apps.core.import_workspace.uploads.scan_stream", return_value=SimpleNamespace(clean=True))
    def test_normalized_statement_stays_in_manual_review_without_linking(self, scan):
        first, second = self.movement(self.branch), self.movement(self.branch)
        self.movement(self.neighbor)
        self.movement(self.foreign)
        self.assertEqual(self.submit(reference="statement-001").status_code, 201)
        before = {model: list(model.objects.order_by("pk").values()) for model in (Payment, FinancialEvent, BusinessEvent)}
        line = f"statement-001,{self.at.date()},receipt,90.00,KZT"
        added = self.upload_statement(line)
        self.assertEqual((added.status_code, added.data), (201, {"created": 1, "row_count": 1}))
        repeated = self.upload_statement(line)
        self.assertEqual((repeated.status_code, repeated.data), (200, {"created": 0, "row_count": 1}))
        self.assertEqual(scan.call_count, 2)
        report = self.api.get(self.url, self.query)
        self.assertEqual(report.status_code, 200, report.data)
        rows = {row["input_origin"]: row for row in report.data["rows"]}
        self.assertEqual(set(rows), {"manual", "statement_csv"})
        statement = rows["statement_csv"]
        self.assertEqual((statement["reference"], statement["issue"], statement["candidate_payments"]),
                         ("statement-001", "ambiguous_candidates", [first.pk, second.pk]))
        self.assertIsNone(statement["fact_id"])
        self.assertEqual(report.data["sections"][0]["matched_count"], 0)
        exported = self.api.get(self.url, {**self.query, "export_revision": report.data["revision"]})
        matches = {row["input_origin"]: row for row in csv.DictReader(StringIO(exported.content.decode("utf-8-sig")))}
        self.assertEqual((matches["statement_csv"]["candidate_payments"], matches["statement_csv"]["fact_id"]),
                         (f"{first.pk} {second.pk}", ""))
        for model, records in before.items():
            self.assertEqual(list(model.objects.order_by("pk").values()), records)

    @patch("apps.core.import_workspace.uploads.scan_stream", return_value=SimpleNamespace(clean=True))
    def test_statement_import_is_atomic_and_scanner_or_scope_refusal_creates_no_rows(self, scan):
        existing = f"statement-001,{self.at.date()},receipt,90.00,KZT"
        new = f"statement-002,{self.at.date()},receipt,17.00,KZT"
        updated = existing.replace("90.00", "91.00")
        self.assertEqual(self.upload_statement(existing).status_code, 201)
        self.assertEqual(self.upload_statement(new, updated).status_code, 409)
        self.assertEqual(self.upload_statement(new, new).status_code, 400)
        self.assertEqual(self.upload_statement(new.replace("KZT", "USD")).status_code, 400)
        calls = scan.call_count
        self.assertEqual(self.upload_statement(new, branch=self.foreign).status_code, 400)
        self.assertEqual(scan.call_count, calls)
        scan.side_effect = ScanUnavailable()
        self.assertEqual(self.upload_statement(new).status_code, 503)
        self.assertEqual(list(ReconciliationInput.objects.values_list("reference", flat=True)), ["statement-001"])
        self.assertEqual(AuditLog.objects.filter(entity_type="ReconciliationInput").count(), 1)
