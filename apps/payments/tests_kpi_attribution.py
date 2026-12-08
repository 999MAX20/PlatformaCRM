from concurrent.futures import ThreadPoolExecutor
from datetime import timedelta
from decimal import Decimal
from threading import Barrier
from unittest import skipUnless
from uuid import uuid4

from django.db import close_old_connections, connection, connections
from django.test import TestCase, TransactionTestCase, override_settings
from django.utils import timezone

from apps.analytics.tests_manual_finance import SelectedFinancialSourceFixtures
from apps.branches.models import Branch, BranchAccess
from apps.businesses.models import BusinessMember
from apps.core.domain_errors import InvalidTransition
from apps.scheduling.models import Appointment, VisitPlan

from .financial_events import record_plan_allocation_event
from .kpi_attribution import record_attribution
from .kpi_attribution_models import KPIAttributionRevision
from .models import FinancialEvent, PlanAllocation, PlanTerms


class AttributionFixture(SelectedFinancialSourceFixtures):
    url = "/api/analytics/reports/kpi-attribution/"

    def setUp(self):
        super().setUp()
        self.business.business_type = "dentistry"
        self.business.save(update_fields=["business_type"])
        self.branch = Branch.objects.create(business=self.business, name="Synthetic KPI branch")
        other_branch = Branch.objects.create(business=self.business, name="Other branch")
        self.owner_member = BusinessMember.objects.get(business=self.business, user=self.owner)
        self.other_member = BusinessMember.objects.create(business=self.business, user=self.other_owner, role=BusinessMember.Roles.SPECIALIST)
        BranchAccess.objects.create(member=self.other_member).branches.add(other_branch)
        paid = self.payment("60.00")
        now = timezone.now()
        appointment = Appointment.objects.create(business=self.business, client=self.person, branch=self.branch,
            start_at=now, end_at=now + timedelta(minutes=20))
        plan = VisitPlan.objects.create(business=self.business, client=self.person,
                                        responsible_user=self.owner, created_by=self.owner)
        terms = PlanTerms.objects.create(plan=plan, revision=1, mode="per_visit", currency="KZT", total="60.00",
                         lines=[], composition={}, consent=True, reason="Synthetic plan", actor=self.owner)
        self.allocation = PlanAllocation.objects.create(receipt=paid, terms=terms, appointment=appointment,
                                                       amount="40.00", actor=self.owner)
        record_plan_allocation_event(self.allocation)
        self.event = FinancialEvent.objects.get(allocation=self.allocation)
        self.scope = {"business": self.business.pk, "basis": "allocated", "event_id": self.event.pk}

    def command(self, key=None, **changes):
        payload = self.scope | {"expected_revision": 0, "verified": False, "evidence": "Synthetic review",
                                "shares": [{"member": self.owner_member.pk, "percent": "60.00"}]} | changes
        return self.api.post(self.url, payload, format="json", HTTP_IDEMPOTENCY_KEY=key or uuid4().hex)


@override_settings(DENTAL_FINANCIAL_EVENTS_ENABLED=True)
class KPIAttributionTests(AttributionFixture, TestCase):
    def test_review_confirmation_replay_and_reversal_preserve_history(self):
        self.assertEqual(self.command(verified=True).status_code, 400)
        review = self.command()
        self.assertEqual(review.status_code, 201, review.data)
        self.assertEqual(review.data["state"], "review_required")
        proposed = {"expected_revision": 1, "verified": True,
                    "shares": [{"member": self.owner_member.pk, "percent": "100.00"}]}
        token = uuid4().hex
        confirm = self.command(token, **proposed)
        self.assertEqual(confirm.status_code, 201, confirm.data)
        self.assertEqual(confirm.data["state"], "confirmed")
        self.assertEqual(self.command(token, **proposed).data["revision"], 2)
        self.assertEqual(self.command(**proposed).status_code, 409)
        self.assertEqual(FinancialEvent.objects.count(), 1)
        reversal = PlanAllocation.objects.create(receipt=self.allocation.receipt, terms=self.allocation.terms,
                                                appointment=self.allocation.appointment, amount="40.00", actor=self.owner,
                                                reversal_of=self.allocation)
        record_plan_allocation_event(reversal)
        history = self.api.get(self.url, self.scope)
        self.assertEqual(history.status_code, 200, history.data)
        self.assertFalse(history.data["eligible"])
        self.assertEqual([row["state"] for row in history.data["items"]], ["confirmed", "review_required"])
        self.assertEqual(self.command(expected_revision=2).status_code, 409)
        self.assertEqual(KPIAttributionRevision.objects.count(), 2)

    def test_performer_branch_and_finance_permissions_are_enforced(self):
        other = [{"member": self.other_member.pk, "percent": "100.00"}]
        self.assertEqual(self.command(shares=other, verified=True).status_code, 400)
        self.assertEqual(self.command(basis="rendered").status_code, 404)
        self.api.force_authenticate(self.other_owner)
        self.assertEqual(self.api.get(self.url, self.scope).status_code, 403)
        self.assertEqual(self.command(verified=True, shares=other).status_code, 403)
        self.assertFalse(KPIAttributionRevision.objects.exists())


@skipUnless(connection.vendor == "postgresql", "Requires PostgreSQL row locking")
@override_settings(DENTAL_FINANCIAL_EVENTS_ENABLED=True)
class AttributionConcurrencyTests(AttributionFixture, TransactionTestCase):
    def test_concurrent_confirmation_writes_one_attribution(self):
        ready = Barrier(2, timeout=10)

        def confirm(evidence):
            close_old_connections()
            try:
                ready.wait()
                result = record_attribution(self.owner, self.business, basis="allocated", event_id=self.event.pk,
                    expected_revision=0, shares=[{"member": self.owner_member.pk, "percent": Decimal(100)}],
                    verified=True, evidence=evidence)
                return result.status_code
            except InvalidTransition:
                return 409
            finally:
                connections.close_all()

        with ThreadPoolExecutor(max_workers=2) as pool:
            self.assertEqual(sorted(pool.map(confirm, ["First review", "Second review"])), [201, 409])
        self.assertEqual(KPIAttributionRevision.objects.count(), 1)
