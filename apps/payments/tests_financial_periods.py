from datetime import datetime, time, timedelta, timezone as dt_timezone
from decimal import Decimal

from django.test import TestCase, override_settings
from django.utils import timezone

from apps.analytics.tests_manual_finance import SelectedFinancialSourceFixtures
from apps.branches.models import Branch, BranchAccess
from apps.businesses.models import BusinessMember, RolePermission

from .financial_events import record_manual_payment_event
from .models import FinancialEvent
from .period_models import ClosedFinancialPeriodFact, LateFinancialPosting
from .posted_facts import posted_facts_until


@override_settings(DENTAL_FINANCIAL_EVENTS_ENABLED=True)
class FinancialPeriodTests(SelectedFinancialSourceFixtures, TestCase):
    root = "/api/financial-periods/"

    def setUp(self):
        super().setUp()
        self.business.business_type = "dentistry"
        self.business.timezone = "UTC"
        self.business.save(update_fields=["business_type", "timezone"])
        self.today = timezone.localdate(timezone=dt_timezone.utc)
        self.start = self.today - timedelta(days=4)
        self.end = self.today - timedelta(days=1)
        self.scope = {"business": self.business.pk}

    def command(self, route="", *, expected=200, key="test", **data):
        response = self.api.post(self.root + route, self.scope | data, format="json", HTTP_IDEMPOTENCY_KEY=key)
        self.assertEqual(response.status_code, expected, response.data)
        return response.data

    def detail(self, period):
        response = self.api.get(self.root + f"{period['id']}/", self.scope)
        self.assertEqual(response.status_code, 200, response.data)
        return response.data

    def add_cash(self, amount, *, kind="receipt", original=None):
        payment = self.payment(amount, kind=kind, original=original,
            occurred_at=datetime.combine(self.start, time(hour=9), tzinfo=dt_timezone.utc))
        record_manual_payment_event(payment)
        return payment

    def test_late_fact_keeps_source_date_and_frozen_report(self):
        original = self.command(start=str(self.start), end=str(self.end), expected=201, key="old-period")
        target = self.command(start=str(self.end), end=str(self.today + timedelta(days=1)), expected=201, key="next-period")
        self.command(start=str(self.start + timedelta(days=1)), end=str(self.end),
                     expected=409, key="overlap")
        outdated = self.detail(original)["report"]["revision"]
        receipt = self.add_cash("25.20")
        route = f"{original['id']}/close/"
        self.command(route, revision=outdated, acknowledged=True, expected=409, key="stale")
        report = self.detail(original)["report"]
        self.command(route, revision=report["revision"], acknowledged=False, expected=400, key="ack")
        closed = self.command(route, revision=report["revision"], acknowledged=True, key="close")
        self.assertEqual(closed["closed_report"], report)
        self.assertEqual(closed["closed_report"]["receipts"], "25.20")
        self.assertEqual(self.command(route, revision=report["revision"], acknowledged=True, key="close"), closed)
        refund = self.add_cash("4.15", kind="refund", original=receipt)
        late = FinancialEvent.objects.get(payment=refund)
        detail = self.detail(original)
        self.assertEqual(detail["report"], report)
        self.assertEqual(detail["late_facts"][0]["id"], late.pk)
        self.assertEqual(self.detail(target)["report"]["refunds"], "0.00")
        self.assertFalse(posted_facts_until(self.business, self.today).filter(payment=refund).exists())
        posting = {"target_id": target["id"], "event_id": late.pk, "posting_date": str(self.today),
                   "reason": "Late confirmed refund"}
        self.command(f"{original['id']}/post-late/", **(posting | {"posting_date": str(self.start)}), expected=409, key="bad-date")
        result = self.command(f"{original['id']}/post-late/", **posting, expected=201, key="post")
        self.assertEqual(result["source_date"], str(self.start))
        self.assertEqual(result["posting_date"], str(self.today))
        self.command(f"{original['id']}/post-late/", **posting, expected=409, key="duplicate")
        self.assertEqual(self.detail(original)["report"], report)
        self.assertEqual(self.detail(original)["late_facts"], [])
        adjusted = self.detail(target)["report"]
        self.assertEqual(adjusted["refunds"], "4.15")
        self.assertEqual(adjusted["count"], 1)
        self.assertEqual(posted_facts_until(self.business, self.today).get(payment=refund).posting_day, self.today)
        overview_url = "/api/analytics/reports/finance-overview/"
        current = self.api.get(overview_url, self.scope | {"start": str(self.today), "end": str(self.today)})
        self.assertEqual(current.status_code, 200, current.data)
        self.assertEqual(current.data["metrics"]["refunds"]["amount"], "4.15")
        self.assertEqual(current.data["metrics"]["net"]["amount"], "-4.15")
        self.assertIsNone(current.data["metrics"]["receipts"]["amount"])
        past = self.api.get(overview_url, self.scope | {"start": str(self.start), "end": str(self.end)})
        self.assertIsNone(past.data["metrics"]["refunds"]["amount"])
        source_rows = self.api.get(self.root + f"{original['id']}/facts/", self.scope).data["items"]
        target_rows = self.api.get(self.root + f"{target['id']}/facts/", self.scope).data["items"]
        self.assertEqual([row["kind"] for row in source_rows], ["receipt"])
        self.assertEqual(target_rows, [{"id": late.pk, "kind": "refund", "amount": "4.15",
                                        "source_date": self.start, "posting_date": self.today}])
        self.assertEqual(ClosedFinancialPeriodFact.objects.count(), 1)
        self.assertEqual(LateFinancialPosting.objects.count(), 1)
        late.refresh_from_db()
        self.assertEqual(late.effective_date, self.start)
        self.assertEqual(late.amount, Decimal("4.15"))

    def test_foreign_business_cannot_read_report_or_replay_close(self):
        original = self.command(start=str(self.start), end=str(self.end), expected=201, key="old-period")
        report = self.detail(original)["report"]
        self.api.force_authenticate(self.other_owner)
        self.assertEqual(self.api.get(self.root, self.scope).status_code, 403)
        self.command(f"{original['id']}/close/", revision=report["revision"], acknowledged=True, expected=403, key="close")

    def test_overview_rechecks_catalog_and_branch_rights_for_export(self):
        branch = Branch.objects.create(business=self.business, name="Network test")
        permissions = {resource: {"view": RolePermission.Scopes.BUSINESS} for resource in
                       ("payments", "clients", "analytics", "appointments", "billing", "clinic_services")}
        member = BusinessMember.objects.create(business=self.business, user=self.other_owner,
            role=BusinessMember.Roles.ACCOUNTANT, crm_access=permissions)
        access = BranchAccess.objects.create(member=member, all_branches=True)
        self.api.force_authenticate(self.other_owner)
        url = "/api/analytics/reports/finance-overview/"
        scope = self.scope | {"branch": branch.pk}
        allowed = self.api.get(url, scope)
        self.assertEqual(allowed.status_code, 200, allowed.data)
        self.assertEqual(allowed.data["metrics"]["material_costs"]["state"], "empty")
        pnl_url = "/api/analytics/reports/profit-loss/"
        pnl = self.api.get(pnl_url, scope)
        self.assertEqual(pnl.status_code, 200, pnl.data)
        self.assertEqual(pnl.data["current"]["lines"]["material_costs"]["state"], "empty")

        member.crm_access.pop("clinic_services")
        member.save(update_fields=["crm_access"])
        restricted = self.api.get(url, scope)
        self.assertEqual(restricted.status_code, 200, restricted.data)
        self.assertEqual(restricted.data["metrics"]["material_costs"],
            {"state": "access_limited", "amount": None, "count": None, "unknown": None})
        export = self.api.get(url, scope | {"export_revision": allowed.data["revision"]})
        self.assertEqual(export.status_code, 409)
        restricted_pnl = self.api.get(pnl_url, scope)
        self.assertEqual(restricted_pnl.data["current"]["lines"]["material_costs"]["state"], "access_limited")
        self.assertEqual(self.api.get(pnl_url, scope | {"export_revision": pnl.data["revision"]}).status_code, 409)
        access.all_branches = False
        access.save(update_fields=["all_branches"])
        self.assertEqual(self.api.get(url, scope).status_code, 403)
        self.assertEqual(self.api.get(pnl_url, scope).status_code, 403)
