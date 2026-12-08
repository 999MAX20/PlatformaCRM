import csv
from datetime import timedelta
from io import StringIO
from zoneinfo import ZoneInfo

from django.test import TestCase, override_settings
from django.utils import timezone

from apps.analytics.tests_manual_finance import SelectedFinancialSourceFixtures
from apps.branches.models import Branch, BranchAccess
from apps.businesses.models import BusinessMember
from apps.core.models import AuditLog

from .migration_preview import FIELDS, MAX_ROWS
from .models import FinancialEvent, Payment


@override_settings(DENTAL_FINANCIAL_EVENTS_ENABLED=True)
class FinanceHistoryPreviewTests(SelectedFinancialSourceFixtures, TestCase):
    url = "/api/financial-history-preview/"

    def setUp(self):
        super().setUp()
        self.business.business_type = "dentistry"
        self.business.save(update_fields=["business_type"])
        self.scope = {"business": self.business.pk}
        self.branch = Branch.objects.create(business=self.business, name="Synthetic import branch")
        self.other_branch = Branch.objects.create(business=self.other_business, name="Foreign import branch")
        self.today = timezone.localdate(timezone=ZoneInfo(self.business.timezone))

    def check(self, text, **extra):
        return self.api.post(self.url, self.scope | {"csv": text} | extra, format="json")

    def line(self, ref, kind, amount, *, branch=None, day=None, currency="KZT"):
        return f"{ref},{kind},{day or self.today},{currency},{branch or self.branch.pk},cash-1,{amount}"

    def file(self, *rows):
        return "\n".join([",".join(FIELDS), *rows, ""])

    def test_checks_repeated_and_conflicting_rows_without_recording_operations(self):
        receipt = self.line("A1", "receipt", "150.10")
        content = self.file(receipt, self.line("A2", "refund", "30.25"), receipt,
            self.line("A3", "receipt", "200"), self.line("A3", "receipt", "201"),
            self.line("A4", "receipt", "50", branch=self.other_branch.pk))
        response = self.check(content)
        self.assertEqual(response.status_code, 200, response.data)
        report = response.data
        self.assertEqual(response.headers["Cache-Control"], "private, no-store")
        self.assertEqual(self.check(content).data, report)
        self.assertEqual((report["state"], report["rows"], report["valid_rows"]), ("review_required", 6, 2))
        self.assertEqual([(issue["row"], issue["code"]) for issue in report["issues"]],
                         [(4, "repeated_id"), (5, "conflicting_id"), (6, "conflicting_id"), (7, "branch")])
        self.assertEqual(report["controls"], [{"branch": self.branch.pk, "account_key": "cash-1", "rows": 2,
                                              "received": "150.10", "refunded": "30.25", "net": "119.85"}])
        exported = self.check(content, export_revision=report["revision"])
        self.assertEqual(exported.status_code, 200)
        rows = list(csv.DictReader(StringIO(exported.content.decode("utf-8"))))
        total = next(row for row in rows if row["type"] == "control")
        self.assertEqual((total["received"], total["refunded"], total["net"]), ("150.10", "30.25", "119.85"))
        self.assertEqual(self.check(content.replace("30.25", "31.25"), export_revision=report["revision"]).status_code, 409)
        self.assertEqual(AuditLog.objects.filter(business=self.business, metadata__report="finance_history_preview").count(), 1)
        self.assertFalse(Payment.objects.exists())
        self.assertFalse(FinancialEvent.objects.exists())

    def test_rejects_summary_rows_wrong_currency_dates_schema_and_excess_volume(self):
        self.assertEqual(self.check(self.file()).data["state"], "empty")
        samples = self.file(self.line("A1", "opening", "150"), self.line("A2", "receipt", "150", currency="USD"),
            self.line("A3", "receipt", "150", day=self.today + timedelta(days=1)),
            self.line("A4", "receipt", "1e6"), "A5,extra", self.line("=A5", "receipt", "1"))
        report = self.check(samples)
        self.assertEqual(report.status_code, 200, report.data)
        self.assertEqual([item["code"] for item in report.data["issues"]],
                         ["unsupported_kind", "currency", "date", "amount", "column_count", "source_id"])
        self.assertEqual(report.data["controls"], [])
        self.assertEqual(self.check("name,amount\nSample,50").status_code, 400)
        self.assertEqual(self.check(self.file(self.line("A1", "receipt", "1")) + '"unclosed').status_code, 400)
        self.assertEqual(self.check(self.file(*(self.line("A1", "receipt", "1") for _ in range(MAX_ROWS + 1)))).status_code, 400)

    def test_finance_viewer_cannot_submit_or_export_history(self):
        submitted = self.file(self.line("A1", "receipt", "150"))
        revision = self.check(submitted).data["revision"]
        self.api.force_authenticate(self.other_owner)
        self.assertEqual(self.check(submitted).status_code, 403)
        member = BusinessMember.objects.create(business=self.business, user=self.other_owner,
            role=BusinessMember.Roles.ACCOUNTANT, crm_access={resource: {"view": "business"} for resource in
                ("payments", "clients", "billing", "analytics", "appointments")})
        BranchAccess.objects.create(member=member, all_branches=True)
        self.assertEqual(self.check(submitted, export_revision=revision).status_code, 403)
