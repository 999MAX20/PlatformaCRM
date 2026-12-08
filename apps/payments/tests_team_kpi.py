import csv
from datetime import datetime, time, timedelta
from io import StringIO
from zoneinfo import ZoneInfo

from django.test import TestCase, override_settings
from django.utils import timezone

from apps.branches.models import Branch
from apps.businesses.models import BusinessMember, BusinessRole
from .financial_events import record_plan_allocation_event
from .kpi_attribution_models import KPIAttributionRevision
from .models import FinancialEvent, PlanAllocation
from .tests_kpi_attribution import AttributionFixture


@override_settings(DENTAL_FINANCIAL_EVENTS_ENABLED=True)
class TeamKPITests(AttributionFixture, TestCase):
    report_url = "/api/analytics/reports/team-kpi/"

    def setUp(self):
        super().setUp()
        self.zone = ZoneInfo(self.business.timezone)
        self.today = timezone.localdate(timezone=self.zone)
        self.filters = {"business": self.business.pk, "basis": "allocated",
                        "start": self.today.isoformat(), "end": self.today.isoformat()}

    def confirm_shares(self, revision=0):
        self.other_member.branch_access.branches.add(self.branch)
        result = self.command(expected_revision=revision, verified=True, shares=[
            {"member": self.owner_member.pk, "percent": "75.00"},
            {"member": self.other_member.pk, "percent": "25.00"},
        ])
        self.assertEqual(result.status_code, 201, result.data)

    def test_team_scope_distinguishes_unassigned_review_and_confirmed_basis(self):
        initial = self.api.get(self.report_url, self.filters)
        self.assertEqual(initial.status_code, 200, initial.data)
        self.assertEqual((initial.data["basis_total"], initial.data["unattributed_count"], initial.data["review_count"]),
                         (None, 1, 0))
        self.assertEqual(self.command().status_code, 201)
        review = self.api.get(self.report_url, self.filters).data
        self.assertEqual((review["rows"][0]["basis_amount"], review["review_count"], review["unattributed_count"]),
                         (None, 1, 0))
        self.confirm_shares(revision=1)
        shown = self.api.get(self.report_url, self.filters).data
        self.assertEqual((shown["basis_total"], shown["confirmed_count"], shown["review_count"]), ("40.0000", 1, 0))
        self.assertEqual({row["member"]: row["basis_amount"] for row in shown["rows"]},
                         {self.owner_member.pk: "30.0000", self.other_member.pk: "10.0000"})
        selection = self.filters | {"member": self.other_member.pk, "branch": self.branch.pk}
        selected = self.api.get(self.report_url, selection).data
        self.assertEqual((selected["basis_total"], selected["confirmed_count"], len(selected["rows"])), ("10.0000", 1, 1))
        downloaded = self.api.get(self.report_url, selection | {"export_revision": selected["revision"]})
        self.assertEqual(downloaded.status_code, 200)
        rows = list(csv.DictReader(StringIO(downloaded.content.decode("utf-8-sig"))))
        self.assertEqual([(row["type"], row["member"], row["basis_amount"]) for row in rows],
                         [("total", str(self.other_member.pk), "10.0000"), ("member", str(self.other_member.pk), "10.0000")])
        self.assertEqual(self.api.get(self.report_url, selection | {"export_revision": review["revision"]}).status_code, 409)
        self.assertEqual(self.api.get(self.report_url, selection | {"basis": "rendered"}).data["rows"], [])
        empty_branch = Branch.objects.create(business=self.business, name="No KPI facts")
        self.assertEqual(self.api.get(self.report_url, selection | {"branch": empty_branch.pk}).data["rows"], [])
        foreign = BusinessMember.objects.get(business=self.other_business, user=self.other_owner)
        self.assertEqual(self.api.get(self.report_url, selection | {"member": foreign.pk}).status_code, 400)
        self.api.force_authenticate(self.other_owner)
        self.assertEqual(self.api.get(self.report_url, selection | {"export_revision": selected["revision"]}).status_code, 403)
        own = self.api.get("/api/analytics/reports/personal-kpi/", self.filters)
        self.assertEqual((own.status_code, own.data["basis_total"]), (200, "10.0000"))

    def test_late_reversal_preserves_past_team_csv(self):
        self.confirm_shares()
        yesterday = self.today - timedelta(days=1)
        before = datetime.combine(yesterday, time(12), tzinfo=self.zone)
        FinancialEvent.objects.filter(pk=self.event.pk).update(recorded_at=before, effective_date=yesterday, occurred_at=before)
        KPIAttributionRevision.objects.filter(event=self.event).update(recorded_at=before)
        prior = self.filters | {"start": yesterday.isoformat(), "end": yesterday.isoformat()}
        old = self.api.get(self.report_url, prior).data
        self.assertEqual(old["basis_total"], "40.0000")
        csv_scope = prior | {"export_revision": old["revision"]}
        old_csv = self.api.get(self.report_url, csv_scope).content
        reversal = PlanAllocation.objects.create(receipt=self.allocation.receipt, terms=self.allocation.terms,
            appointment=self.allocation.appointment, amount="40.00", actor=self.owner, reversal_of=self.allocation)
        record_plan_allocation_event(reversal)
        self.assertEqual(self.api.get(self.report_url, csv_scope).content, old_csv)
        now = self.api.get(self.report_url, prior | {"end": self.today.isoformat()}).data
        self.assertEqual((now["rows"], now["basis_total"]), ([], None))

    def test_current_role_filter_is_exact_for_standard_and_custom_memberships(self):
        self.confirm_shares()
        self.other_member.role = BusinessMember.Roles.DOCTOR
        self.other_member.save(update_fields=["role"])
        scope = self.filters | {"branch": self.branch.pk}
        leader = self.api.get(self.report_url, scope | {"role": "owner"}).data
        self.assertEqual((leader["basis_total"], leader["rows"][0]["member"]), ("30.0000", self.owner_member.pk))
        specialists = self.api.get(self.report_url, scope | {"role": "specialist"}).data
        self.assertEqual((specialists["basis_total"], specialists["rows"][0]["member"]), ("10.0000", self.other_member.pk))
        self.assertEqual({role["code"] for role in specialists["roles"]}, {"owner", "specialist"})
        wrong_pair = self.api.get(self.report_url, scope | {"member": self.owner_member.pk, "role": "specialist"})
        self.assertEqual(wrong_pair.data["rows"], [])
        custom = BusinessRole.objects.create(business=self.business, name="Synthetic coordinator", preset_key="settings-role")
        external = BusinessRole.objects.create(business=self.other_business, name="Foreign coordinator", preset_key="settings-role")
        self.other_member.business_role = custom
        self.other_member.save(update_fields=["business_role"])
        self.assertEqual(self.api.get(self.report_url, scope | {"role": "specialist",
            "export_revision": specialists["revision"]}).status_code, 409)
        selected = scope | {"role": f"custom:{custom.pk}", "member": self.other_member.pk}
        current = self.api.get(self.report_url, selected).data
        self.assertEqual(current["basis_total"], "10.0000")
        self.assertIn({"code": f"custom:{custom.pk}", "name": custom.name}, current["roles"])
        downloaded = self.api.get(self.report_url, selected | {"export_revision": current["revision"]})
        rows = list(csv.DictReader(StringIO(downloaded.content.decode("utf-8-sig"))))
        self.assertEqual([(row["type"], row["basis_amount"], row["role_filter"]) for row in rows], [
            ("total", "10.0000", selected["role"]), ("member", "10.0000", selected["role"]),
        ])
        self.assertEqual(self.api.get(self.report_url, scope | {"role": f"custom:{external.pk}"}).status_code, 400)
        self.other_member.business_role = None
        self.other_member.role = "business_manager"
        self.other_member.save(update_fields=["business_role", "role"])
        managers = self.api.get(self.report_url, scope | {"role": "manager"}).data
        self.assertEqual(managers["basis_total"], "10.0000")
        self.assertIn({"code": "manager", "name": None}, managers["roles"])
        self.api.force_authenticate(self.other_owner)
        own = self.api.get("/api/analytics/reports/personal-kpi/", self.filters)
        self.assertEqual((own.status_code, own.data["basis_total"]), (200, "10.0000"))
