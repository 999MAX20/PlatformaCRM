from concurrent.futures import ThreadPoolExecutor
from datetime import date
from decimal import Decimal
from threading import Barrier
from unittest import skipUnless
from uuid import uuid4

from django.db import close_old_connections, connection, connections
from django.test import TestCase, TransactionTestCase

from apps.analytics.tests_manual_finance import SelectedFinancialSourceFixtures
from apps.branches.models import Branch, BranchAccess
from apps.businesses.models import BusinessMember
from apps.core.domain_errors import InvalidTransition
from apps.core.models import AuditLog
from apps.payments.models import FinancialEvent

from .models import LoyaltyProgram, LoyaltyProgramDraft
from .programs import revise_program


class ProgramFixture(SelectedFinancialSourceFixtures):
    url = "/api/loyalty-programs/"

    def setUp(self):
        super().setUp()
        self.scope = {"business": self.business.pk}
        self.terms = {"name": "Synthetic program", "method": "percent", "value": "12.50", "budget_points": "120.00",
                      "starts_on": "2026-12-01", "ends_on": "2026-12-31", "evidence": "Synthetic approval reference"}

    def create(self, *, key=None, audience="b2c", **terms):
        return self.api.post(self.url, self.scope | {"audience": audience, "terms": self.terms | terms},
                             format="json", HTTP_IDEMPOTENCY_KEY=key or uuid4().hex)

    def preview(self, program, revision=1, day="2026-12-08", amount="900.42"):
        return self.api.post(f"{self.url}{program}/preview/",
                             self.scope | {"day": day, "amount": amount, "revision": revision}, format="json")


class LoyaltyProgramTests(ProgramFixture, TestCase):
    def test_draft_budget_and_period_preview_do_not_post_points_or_money(self):
        response = self.create()
        self.assertEqual(response.status_code, 201, response.data)
        self.assertEqual(response.data["value"], "12.50")
        program = response.data["id"]
        self.assertEqual(self.preview(program).data,
                         {"state": "estimate", "revision": 1, "points": "112.5525", "budget": "within"})
        self.assertEqual(self.preview(program, amount="1000").data["budget"], "exceeded")
        self.assertEqual(self.preview(program, day="2027-01-01").data["state"], "outside_period")
        self.assertEqual(self.preview(program, amount="0").status_code, 400)
        fixed = self.create(audience="b2b", method="fixed", value="30.00", budget_points=None)
        self.assertEqual(fixed.status_code, 201, fixed.data)
        self.assertEqual(self.preview(fixed.data["id"]).data["points"], "30")
        self.assertEqual(self.preview(fixed.data["id"]).data["budget"], "unknown")
        filtered = self.api.get(self.url, self.scope | {"audience": "b2b"})
        self.assertEqual([row["id"] for row in filtered.data["items"]], [fixed.data["id"]])
        self.assertFalse(FinancialEvent.objects.exists())
        self.assertEqual(LoyaltyProgramDraft.objects.count(), 2)

    def test_retries_new_versions_and_audit_preserve_version_one(self):
        token = uuid4().hex
        response = self.create(key=token)
        self.assertEqual(response.status_code, 201, response.data)
        program = response.data["id"]
        self.assertEqual(self.create(key=token).data["id"], program)
        self.assertEqual(self.create(key=token, value="13.00").status_code, 409)
        self.assertEqual(self.create(value="105.00").status_code, 400)
        self.assertEqual(self.create(ends_on="2026-11-30").status_code, 400)
        key = uuid4().hex
        url = f"{self.url}{program}/drafts/"
        payload = self.scope | {"expected_revision": 1, "terms": self.terms | {"value": "15.00"}}
        revision = self.api.post(url, payload, format="json", HTTP_IDEMPOTENCY_KEY=key)
        self.assertEqual(revision.status_code, 201, revision.data)
        self.assertEqual(self.api.post(url, payload, format="json", HTTP_IDEMPOTENCY_KEY=key).data["revision"], 2)
        self.assertEqual(self.api.post(url, payload, format="json", HTTP_IDEMPOTENCY_KEY=uuid4().hex).status_code, 409)
        versions = self.api.get(url, self.scope).data["items"]
        self.assertEqual([(row["revision"], row["value"]) for row in versions], [(2, "15.00"), (1, "12.50")])
        self.assertEqual(self.api.get(url, self.scope | {"before": 2}).data["items"], versions[1:])
        self.assertEqual(self.preview(program).data["points"], "112.5525")
        self.assertEqual(self.preview(program, revision=2).data["points"], "135.063")
        self.assertEqual(LoyaltyProgram.objects.count(), 1)
        self.assertEqual(AuditLog.objects.filter(business=self.business, metadata__kind="loyalty_program_draft").count(), 2)

    def test_foreign_and_branch_restricted_access_and_read_only_controls(self):
        program = self.create().data["id"]
        history = f"{self.url}{program}/drafts/"
        self.api.force_authenticate(self.other_owner)
        self.assertEqual(self.api.get(self.url, self.scope).status_code, 403)
        self.assertEqual(self.api.get(history, {"business": self.other_business.pk}).status_code, 404)
        member = BusinessMember.objects.create(business=self.business, user=self.other_owner,
            role=BusinessMember.Roles.MANAGER, crm_access={"settings": {"view": "business"}})
        Branch.objects.create(business=self.business, name="Synthetic restricted branch")
        branch_access = BranchAccess.objects.create(member=member)
        self.assertEqual(self.api.get(self.url, self.scope).status_code, 403)
        branch_access.all_branches = True
        branch_access.save(update_fields=["all_branches"])
        report = self.api.get(self.url, self.scope)
        self.assertEqual(report.status_code, 200, report.data)
        self.assertFalse(report.data["can_edit"])
        self.assertEqual(self.preview(program).status_code, 200)
        self.assertEqual(self.create().status_code, 403)


@skipUnless(connection.vendor == "postgresql", "Requires PostgreSQL row locking")
class LoyaltyDraftConcurrencyTests(ProgramFixture, TransactionTestCase):
    def test_second_author_cannot_overwrite_the_latest_draft(self):
        program = self.create().data["id"]
        ready = Barrier(2, timeout=10)
        terms = self.terms | {"starts_on": date(2026, 12, 1), "ends_on": date(2026, 12, 31),
                              "budget_points": Decimal("120.00")}

        def revise(value):
            close_old_connections()
            try:
                ready.wait()
                result = revise_program(self.owner, self.business, program_id=program, expected_revision=1,
                                        terms=terms | {"value": value})
                return result.status_code
            except InvalidTransition:
                return 409
            finally:
                connections.close_all()

        with ThreadPoolExecutor(max_workers=2) as pool:
            self.assertEqual(sorted(pool.map(revise, [Decimal("15.00"), Decimal("17.00")])), [201, 409])
        self.assertEqual(LoyaltyProgramDraft.objects.count(), 2)
