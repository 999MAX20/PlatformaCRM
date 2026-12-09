from datetime import datetime, time, timedelta, timezone as dt_timezone
from decimal import Decimal
from unittest.mock import patch
from uuid import uuid4
from zoneinfo import ZoneInfo

from django.test import TestCase, override_settings
from django.utils import timezone

from apps.analytics.tests_manual_finance import SelectedFinancialSourceFixtures
from apps.branches.models import Branch, BranchAccess
from apps.businesses.models import BusinessMember, RolePermission
from apps.core.models import AuditLog

from .financial_events import record_manual_payment_event
from .models import FinancialEvent, Payment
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

    def test_late_fact_keeps_source_date_and_frozen_report(self):
        zone = ZoneInfo("Asia/Qyzylorda")
        self.business.timezone = zone.key
        self.business.save(update_fields=["timezone"])
        self.today = timezone.localdate(timezone=zone)
        self.end = self.today.replace(day=1)
        previous_day = self.end - timedelta(days=1)
        self.start = previous_day.replace(day=1)
        next_month = (self.end + timedelta(days=32)).replace(day=1)
        original = self.command(start=str(self.start), end=str(self.end), expected=201, key="old-period")
        target = self.command(start=str(self.end), end=str(next_month), expected=201, key="next-period")
        self.command(start=str(self.start + timedelta(days=1)), end=str(self.end),
                     expected=409, key="overlap")
        outdated = self.detail(original)["report"]["revision"]
        paid_at = datetime.combine(self.start, time(hour=9), tzinfo=zone)
        payments_url = "/api/client-payments/"
        payment_args = self.scope | {"occurred_at": paid_at.isoformat(), "method": "cash"}
        with patch("django.utils.timezone.now", return_value=paid_at):
            receipt = self.api.post(payments_url, payment_args | {"client": self.person.pk, "currency": "KZT",
                "submission_id": str(uuid4()), "amount": "25.20"}, format="json")
        self.assertEqual(receipt.status_code, 201, receipt.data)
        route = f"{original['id']}/close/"
        self.command(route, revision=outdated, acknowledged=True, expected=409, key="stale")
        report = self.detail(original)["report"]
        self.command(route, revision=report["revision"], acknowledged=False, expected=400, key="ack")
        closed = self.command(route, revision=report["revision"], acknowledged=True, key="close")
        self.assertEqual(closed["closed_report"], report)
        self.assertEqual(closed["closed_report"]["receipts"], "25.20")
        self.assertEqual(self.command(route, revision=report["revision"], acknowledged=True, key="close"), closed)
        refund_data = payment_args | {"original": receipt.data["id"], "amount": "4.15",
            "submission_id": str(uuid4()), "reason": "Late confirmed refund"}
        refund = self.api.post(payments_url, refund_data, format="json")
        self.assertEqual(refund.status_code, 201, refund.data)
        replay = self.api.post(payments_url, refund_data, format="json")
        self.assertEqual(replay.status_code, 200, replay.data)
        self.assertEqual(replay.data["id"], refund.data["id"])
        late = FinancialEvent.objects.get(payment_id=refund.data["id"])
        detail = self.detail(original)
        self.assertEqual(detail["report"], report)
        self.assertEqual(detail["late_facts"][0]["id"], late.pk)
        self.assertEqual(self.detail(target)["report"]["refunds"], "0.00")
        self.assertFalse(posted_facts_until(self.business, self.today).filter(pk=late.pk).exists())
        posting = {"target_id": target["id"], "event_id": late.pk, "posting_date": str(self.today),
                   "reason": "Late confirmed refund"}
        self.command(f"{original['id']}/post-late/", **(posting | {"posting_date": str(self.start)}), expected=409, key="bad-date")
        result = self.command(f"{original['id']}/post-late/", **posting, expected=201, key="post")
        self.assertEqual(result["source_date"], str(self.start))
        self.assertEqual(result["posting_date"], str(self.today))
        self.assertEqual(self.command(f"{original['id']}/post-late/", **posting, expected=201, key="post"), result)
        self.command(f"{original['id']}/post-late/", **posting, expected=409, key="duplicate")
        self.assertEqual(self.detail(original)["report"], report)
        self.assertEqual(self.detail(original)["late_facts"], [])
        adjusted = self.detail(target)["report"]
        self.assertEqual(adjusted["refunds"], "4.15")
        self.assertEqual(adjusted["count"], 1)
        self.assertEqual(posted_facts_until(self.business, self.today).get(pk=late.pk).posting_day, self.today)
        overview_url = "/api/analytics/reports/finance-overview/"
        current = self.api.get(overview_url, self.scope | {"start": str(self.today), "end": str(self.today)})
        self.assertEqual(current.status_code, 200, current.data)
        self.assertEqual(current.data["metrics"]["refunds"]["amount"], "4.15")
        self.assertEqual(current.data["metrics"]["net"]["amount"], "-4.15")
        self.assertIsNone(current.data["metrics"]["receipts"]["amount"])
        past = self.api.get(overview_url, self.scope | {"start": str(self.start), "end": str(previous_day)})
        self.assertIsNone(past.data["metrics"]["refunds"]["amount"])
        source_rows = self.api.get(self.root + f"{original['id']}/facts/", self.scope).data["items"]
        target_rows = self.api.get(self.root + f"{target['id']}/facts/", self.scope).data["items"]
        self.assertEqual([row["kind"] for row in source_rows], ["receipt"])
        self.assertEqual(target_rows, [{"id": late.pk, "kind": "refund", "amount": "4.15",
                                        "source_date": self.start, "posting_date": self.today}])
        self.assertEqual(ClosedFinancialPeriodFact.objects.count(), 1)
        adjustment = LateFinancialPosting.objects.get()
        self.assertEqual((adjustment.original_period_id, adjustment.target_period_id, adjustment.event_id, adjustment.reason),
                         (original["id"], target["id"], late.pk, posting["reason"]))
        self.assertEqual(AuditLog.objects.get(business=self.business, entity_type="LateFinancialPosting",
            entity_id=str(adjustment.pk), metadata__kind="late_financial_fact_posted").actor_id, self.owner.pk)
        self.assertEqual(Payment.objects.count(), 2)
        late.refresh_from_db()
        self.assertEqual(late.effective_date, self.start)
        self.assertEqual(late.amount, Decimal("4.15"))

    def test_month_close_blocks_posted_payment_that_disagrees_with_its_source(self):
        end = self.today.replace(day=1)
        previous = end - timedelta(days=1)
        start = previous.replace(day=1)
        period = self.command(start=str(start), end=str(end), expected=201, key="unreconciled-month")
        route = f"{period['id']}/close/"
        paid_at = datetime.combine(previous, time(22), tzinfo=dt_timezone.utc)
        clean = self.payment("25.20", occurred_at=paid_at)
        conflicting = self.payment("70.00", occurred_at=paid_at)
        clean_fact = record_manual_payment_event(clean)
        issue = record_manual_payment_event(conflicting)
        outside = record_manual_payment_event(self.payment("1.00", occurred_at=paid_at + timedelta(days=1)))
        FinancialEvent.objects.filter(pk=outside.pk).update(amount=Decimal("9.00"))
        confirmed = self.detail(period)["report"]
        self.assertEqual((confirmed["count"], confirmed["unreconciled_payments"]), (2, 0))

        FinancialEvent.objects.filter(pk=issue.pk).update(amount=Decimal("75.00"))
        blocked = self.detail(period)["report"]
        self.assertEqual((blocked["count"], blocked["receipts"], blocked["unreconciled_payments"]), (1, "25.20", 1))
        self.assertEqual(blocked["unreconciled_payment_date"], previous.isoformat())
        self.assertNotEqual(confirmed["revision"], blocked["revision"])
        facts = self.api.get(self.root + f"{period['id']}/facts/", self.scope).data["items"]
        self.assertEqual([fact["id"] for fact in facts], [clean_fact.pk])
        for version in (confirmed["revision"], blocked["revision"]):
            denied = self.api.post(self.root + route, self.scope | {"revision": version, "acknowledged": True},
                                   format="json", HTTP_IDEMPOTENCY_KEY=str(uuid4()))
            self.assertEqual(denied.status_code, 409, denied.data)
            self.assertIn("unreconciled_payments", denied.data["errors"])
        self.assertIsNone(self.detail(period)["closed_at"])
        self.assertFalse(ClosedFinancialPeriodFact.objects.exists())
        self.assertFalse(AuditLog.objects.filter(metadata__kind="financial_period_closed").exists())

        self.business.timezone = "Asia/Qyzylorda"
        self.business.save(update_fields=["timezone"])
        self.assertEqual(self.detail(period)["report"]["unreconciled_payment_date"], end.isoformat())
        self.business.timezone = "UTC"
        self.business.save(update_fields=["timezone"])

        FinancialEvent.objects.filter(pk=issue.pk).update(amount=conflicting.amount)
        ready = self.detail(period)["report"]
        self.assertEqual(ready, confirmed)
        closed = self.command(route, revision=ready["revision"], acknowledged=True, key="close-after-reconcile")
        self.assertEqual(closed["closed_report"], ready)
        self.assertEqual(self.command(route, revision=ready["revision"], acknowledged=True, key="close-after-reconcile"),
                         closed)
        self.assertEqual(ClosedFinancialPeriodFact.objects.count(), 2)
        self.assertEqual(AuditLog.objects.filter(metadata__kind="financial_period_closed").count(), 1)

    def test_late_payment_conflict_uses_original_payment_date(self):
        prior_day = self.start - timedelta(days=1)
        prior = self.command(start=str(prior_day), end=str(self.start), expected=201, key="prior")
        target = self.command(start=str(self.start), end=str(self.end), expected=201, key="target")
        report = self.detail(prior)["report"]
        self.command(f"{prior['id']}/close/", revision=report["revision"], acknowledged=True, key="prior-close")
        payment = self.payment("42.00", occurred_at=datetime.combine(prior_day, time(17), tzinfo=dt_timezone.utc))
        fact = record_manual_payment_event(payment)
        self.command(f"{prior['id']}/post-late/", target_id=target["id"], event_id=fact.pk,
                     posting_date=str(self.start), reason="Synthetic late receipt", expected=201, key="post-late")
        FinancialEvent.objects.filter(pk=fact.pk).update(amount=Decimal("43.00"))
        blocked = self.detail(target)["report"]
        self.assertEqual((blocked["unreconciled_payments"], blocked["unreconciled_payment_date"]),
                         (1, str(prior_day)))
        self.command(f"{target['id']}/close/", revision=blocked["revision"], acknowledged=True,
                     expected=409, key="target-close")
        self.assertEqual(self.detail(prior)["report"], report)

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
