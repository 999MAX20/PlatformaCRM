import csv
from datetime import date

from django.contrib.auth import get_user_model
from django.test import TestCase, override_settings

from apps.branches.models import Branch
from apps.businesses.models import BusinessMember
from apps.core.models import AuditLog

from .kpi_rule_models import KPIRewardRule, KPIRewardRuleDraft
from .models import FinancialEvent
from .tests_kpi_rule_drafts import RuleDraftFixtures


@override_settings(DENTAL_FINANCIAL_EVENTS_ENABLED=True)
class KPIRuleRegisterTests(RuleDraftFixtures, TestCase):
    def scoped_list(self, **filters):
        return self.api.get(self.url, {"business": self.business.pk, "include_export": True, **filters})

    def export(self, revision, **filters):
        return self.api.get(f"{self.url}csv/", {"business": self.business.pk, "revision": revision, **filters})

    def test_filter_uses_latest_version_with_inclusive_dates_and_branch_scope(self):
        local = self.create_draft(key="local", name="=Pilot sum", ends_on="2026-12-20").data["rule"]
        shared = self.create_draft(key="shared", branch=None).data["rule"]
        different = Branch.objects.create(business=self.business, name="Another pilot site")
        self.create_draft(key="different-branch", branch=different.pk)
        moved = self.create_draft(key="moved").data["rule"]
        self.assertEqual(self.revise(moved, key="move-effective-date", starts_on="2026-12-21").status_code, 201)
        other_basis = self.create_draft(key="allocation-rule", basis="allocated").data["rule"]
        detached = KPIRewardRule.objects.create(business=self.business, name="Deleted branch")
        KPIRewardRuleDraft.objects.create(rule=detached, version=1, basis="rendered", rate=7,
            starts_on=date(2026, 12, 1), branch_name="Deleted branch")

        filters = {"basis": "rendered", "effective_on": "2026-12-20", "branch": self.branch.pk}
        selection = self.scoped_list(**filters)
        self.assertEqual(selection.status_code, 200, selection.data)
        self.assertEqual([row["rule"] for row in selection.data["items"]], [shared, local])
        revision = selection.data["export"]["revision"]
        response = self.export(revision, **filters)
        self.assertEqual(response.status_code, 200)
        rows = list(csv.DictReader(response.content.decode("utf-8-sig").splitlines()))
        self.assertEqual([int(row["rule"]) for row in rows], [shared, local])
        self.assertEqual(rows[1]["name"], "'=Pilot sum")
        self.assertNotIn("reason", rows[0])
        self.assertEqual(self.scoped_list(**(filters | {"effective_on": "2026-12-21"})).data["items"][0]["rule"], moved)
        self.assertEqual(self.revise(other_basis, key="revise-other-basis", basis="allocated", rate="9.00").status_code, 201)
        self.assertEqual(self.export(revision, **filters).content, response.content)
        self.assertEqual(self.revise(local, key="revise-filtered-rule", ends_on="2026-12-20", rate="9.00").status_code, 201)
        self.assertEqual(self.export(revision, **filters).status_code, 409)

        foreign = Branch.objects.create(business=self.other_business, name="Foreign branch")
        self.assertEqual(self.scoped_list(branch=foreign.pk).status_code, 400)
        self.assertEqual(self.export(revision, branch=foreign.pk).status_code, 400)
        self.api.force_authenticate(self.other_owner)
        self.assertEqual(self.export(revision, **filters).status_code, 403)
        self.assertFalse(FinancialEvent.objects.exists())
        self.assertEqual(AuditLog.objects.filter(business=self.business, metadata__entity_type="kpi_rule_drafts").count(), 2)

    def test_export_contains_pages_and_empty_headers_up_to_configured_limit(self):
        rules = KPIRewardRule.objects.bulk_create([
            KPIRewardRule(business=self.business, name=f"Rule {number}") for number in range(101)
        ])
        KPIRewardRuleDraft.objects.bulk_create([
            KPIRewardRuleDraft(rule=rule, version=1, basis="rendered", rate=5, starts_on=date(2026, 12, 1))
            for rule in rules
        ])
        first = self.scoped_list().data
        self.assertEqual(len(first["items"]), 100)
        second = self.scoped_list(before=first["next"]).data
        self.assertEqual(len(second["items"]), 1)
        self.assertEqual(second["export"], first["export"])
        response = self.export(first["export"]["revision"])
        rows = list(csv.DictReader(response.content.decode("utf-8-sig").splitlines()))
        self.assertEqual([int(row["rule"]) for row in rows], [row["rule"] for row in first["items"] + second["items"]])
        no_match = self.scoped_list(basis="allocated").data
        self.assertEqual(no_match["items"], [])
        empty = self.export(no_match["export"]["revision"], basis="allocated")
        self.assertEqual(len(empty.content.decode("utf-8-sig").splitlines()), 1)
        with self.settings(EXPORT_SYNC_MAX_ROWS=100):
            limited = self.scoped_list().data
            self.assertEqual(limited["export"], {"state": "too_many", "limit": 100})
            self.assertEqual(self.export(first["export"]["revision"]).status_code, 409)

    def test_exact_performer_scope_keeps_shared_rules_and_rejects_other_business(self):
        get_user_model().objects.filter(pk__in=(self.owner.pk, self.other_owner.pk)).update(full_name="Synthetic same name")
        other_member = BusinessMember.objects.create(business=self.business, user=self.other_owner,
                                                     role=BusinessMember.Roles.SPECIALIST)
        first = self.create_draft(key="first-performer", branch=None).data["rule"]
        second = self.create_draft(key="second-performer", branch=None, performer=other_member.pk).data["rule"]
        shared = self.create_draft(key="all-performers", performer=None, branch=None).data["rule"]
        self.create_draft(key="different-date", starts_on="2026-12-21", performer=other_member.pk, branch=None)
        self.create_draft(key="different-basis", basis="allocated", performer=other_member.pk, branch=None)
        detached = KPIRewardRule.objects.create(business=self.business, name="Detached specialist")
        KPIRewardRuleDraft.objects.create(rule=detached, version=1, basis="rendered", rate=7,
            starts_on=date(2026, 12, 1), performer_name="Former specialist")
        filters = {"performer": other_member.pk, "basis": "rendered", "effective_on": "2026-12-20", "branch": self.branch.pk}
        found = self.scoped_list(**filters).data
        self.assertEqual([(row["rule"], row["performer_name"]) for row in found["items"]],
                         [(shared, ""), (second, "Synthetic same name")])
        original = self.scoped_list(**(filters | {"performer": self.owner_membership.pk})).data
        self.assertEqual([row["rule"] for row in original["items"]], [shared, first])
        revision = found["export"]["revision"]
        exported = self.export(revision, **filters)
        self.assertEqual(exported.status_code, 200)
        rows = list(csv.DictReader(exported.content.decode("utf-8-sig").splitlines()))
        self.assertEqual([(row["rule"], row["performer"]) for row in rows], [(str(shared), ""), (str(second), str(other_member.pk))])
        self.assertEqual(self.export(revision, **(filters | {"performer": self.owner_membership.pk})).status_code, 409)
        foreign = BusinessMember.objects.get(business=self.other_business, user=self.other_owner)
        self.assertEqual(self.scoped_list(performer=foreign.pk).status_code, 400)
        self.assertEqual(self.export(revision, **(filters | {"performer": foreign.pk})).status_code, 400)
