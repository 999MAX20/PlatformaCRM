from concurrent.futures import ThreadPoolExecutor
from datetime import date
from threading import Barrier
from unittest import skipUnless
from unittest.mock import patch

from django.db import close_old_connections, connection, connections
from django.test import TestCase, TransactionTestCase, override_settings
from rest_framework.test import APIClient

from apps.analytics.tests_manual_finance import SelectedFinancialSourceFixtures
from apps.branches.models import Branch
from apps.businesses.models import BusinessMember
from apps.core.models import AuditLog
from .kpi_rule_models import KPIRewardRule, KPIRewardRuleDraft
from .models import FinancialEvent, Payment


class RuleDraftFixtures(SelectedFinancialSourceFixtures):
    url = "/api/kpi-rule-drafts/"

    def setUp(self):
        super().setUp()
        self.business.business_type = "dentistry"
        self.business.save(update_fields=["business_type"])
        self.branch = Branch.objects.create(business=self.business, name="Pilot site")
        self.owner_membership = BusinessMember.objects.get(business=self.business, user=self.owner)
        self.fields = {"business": self.business.pk, "basis": "rendered", "rate": "7.25", "starts_on": "2026-12-01",
                       "reason": "Synthetic proposed terms", "branch": self.branch.pk,
                       "performer": self.owner_membership.pk}

    def create_draft(self, key="first", **fields):
        return self.api.post(self.url, {"name": "Draft policy", **self.fields, **fields},
            format="json", HTTP_IDEMPOTENCY_KEY=key)

    def revise(self, rule, key="revise", **fields):
        return self.api.post(f"{self.url}{rule}/versions/", self.fields | {"expected_version": 1, **fields},
            format="json", HTTP_IDEMPOTENCY_KEY=key)


@override_settings(DENTAL_FINANCIAL_EVENTS_ENABLED=True)
class KPIRuleDraftTests(RuleDraftFixtures, TestCase):
    def test_versions_keep_original_terms_and_never_post_money(self):
        created = self.create_draft()
        self.assertEqual(created.status_code, 201, created.data)
        rule = created.data["rule"]
        self.assertEqual(created.data["status"], "draft")
        self.assertEqual(self.create_draft().data, created.data)
        self.assertEqual(self.create_draft(rate="9.25").status_code, 409)
        revised = self.revise(rule, basis="allocated", rate="9.25", ends_on="2026-12-31")
        self.assertEqual(revised.status_code, 201, revised.data)
        self.assertEqual(self.revise(rule, basis="allocated", rate="9.25", ends_on="2026-12-31").data, revised.data)
        self.assertEqual(self.revise(rule, key="stale").status_code, 409)
        self.assertEqual(KPIRewardRule.objects.count(), 1)
        self.assertEqual(KPIRewardRuleDraft.objects.get(rule_id=rule, version=1).basis, "rendered")
        self.assertEqual(KPIRewardRuleDraft.objects.get(rule_id=rule, version=2).ends_on, date(2026, 12, 31))
        scope = {"business": self.business.pk}
        listed = self.api.get(self.url, scope)
        self.assertEqual(listed.status_code, 200, listed.data)
        self.assertEqual([row["version"] for row in listed.data["items"]], [2])
        history = self.api.get(f"{self.url}{rule}/", scope)
        self.assertEqual([row["rate"] for row in history.data["items"]], ["9.25", "7.25"])
        self.assertEqual(AuditLog.objects.filter(business=self.business, entity_type="KPIRewardRuleDraft").count(), 2)
        self.assertFalse(FinancialEvent.objects.exists())
        self.assertFalse(Payment.objects.exists())

    def test_scope_fields_and_replay_require_current_permissions(self):
        other = Branch.objects.create(business=self.other_business, name="Other")
        self.assertEqual(self.create_draft(branch=other.pk).status_code, 400)
        self.assertEqual(self.create_draft(ends_on="2026-11-30").status_code, 400)
        self.assertEqual(self.create_draft(rate="100.01").status_code, 400)
        self.assertEqual(self.create_draft(performer=999999).status_code, 400)
        self.assertEqual(self.create_draft(publish=True).status_code, 400)
        created = self.create_draft()
        self.api.force_authenticate(self.other_owner)
        rule = created.data["rule"]
        self.assertEqual(self.create_draft().status_code, 403)
        self.assertEqual(self.revise(rule).status_code, 403)
        self.other_business.business_type = "dentistry"
        self.other_business.financial_source_mode = "manual"
        self.other_business.save(update_fields=["business_type", "financial_source_mode"])
        self.assertEqual(self.api.get(f"{self.url}{rule}/", {"business": self.other_business.pk}).status_code, 404)
        self.assertEqual(self.revise(rule, business=self.other_business.pk, branch=None, performer=None).status_code, 404)

    def test_audit_failure_rolls_back_draft_and_allows_same_key_retry(self):
        with patch("apps.payments.kpi_rules.write_actor_audit_log", side_effect=RuntimeError("Audit unavailable")):
            self.assertEqual(self.create_draft().status_code, 500)
        self.assertFalse(KPIRewardRule.objects.exists())
        self.assertFalse(KPIRewardRuleDraft.objects.exists())
        self.assertEqual(self.create_draft().status_code, 201)


@skipUnless(connection.vendor == "postgresql", "row-lock acceptance uses PostgreSQL")
@override_settings(DENTAL_FINANCIAL_EVENTS_ENABLED=True)
class ConcurrentKPIRuleDraftTests(RuleDraftFixtures, TransactionTestCase):
    def test_only_one_writer_can_append_to_the_same_version(self):
        created = self.create_draft()
        self.assertEqual(created.status_code, 201, created.data)
        rule = created.data["rule"]
        barrier = Barrier(2)

        def append(key):
            close_old_connections()
            try:
                client = APIClient()
                client.force_authenticate(self.owner)
                barrier.wait(timeout=12)
                return client.post(f"{self.url}{rule}/versions/", self.fields | {"expected_version": 1},
                    format="json", HTTP_IDEMPOTENCY_KEY=key).status_code
            finally:
                connections.close_all()

        with ThreadPoolExecutor(max_workers=2) as workers:
            statuses = sorted(workers.map(append, ("append-one", "append-two")))
        self.assertEqual(statuses, [201, 409])
        self.assertEqual(KPIRewardRuleDraft.objects.filter(rule_id=rule).count(), 2)
