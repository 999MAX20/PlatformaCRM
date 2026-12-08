from datetime import date, datetime, UTC, timedelta
from decimal import Decimal

from django.test import TestCase, override_settings

from apps.analytics.tests_manual_finance import SelectedFinancialSourceFixtures
from apps.branches.models import Branch
from apps.scheduling.models import Appointment, VisitPlan
from .financial_events import record_manual_payment_event, record_plan_allocation_event
from .models import FinancialEvent, Payment, PlanAllocation, PlanTerms


@override_settings(DENTAL_FINANCIAL_EVENTS_ENABLED=True)
class CashflowReportTests(SelectedFinancialSourceFixtures, TestCase):
    url = "/api/analytics/reports/cashflow/"

    def setUp(self):
        super().setUp()
        self.business.business_type = "dentistry"
        self.business.timezone = "Asia/Qyzylorda"
        self.business.save(update_fields=["business_type", "timezone"])
        self.first = Branch.objects.create(business=self.business, name="First")
        self.second = Branch.objects.create(business=self.business, name="Second")
        self.previous = datetime(2025, 12, 31, 18, 40, tzinfo=UTC)
        self.next_month = datetime(2025, 12, 31, 19, 10, tzinfo=UTC)

    def add_movement(self, amount, *, at, branch, kind="receipt", original=None, plan=None, method="cash"):
        payment = self.payment(amount, occurred_at=at, kind=kind, original=original)
        appt = Appointment.objects.create(business=self.business, client=self.person, branch=branch,
            start_at=at, end_at=at + timedelta(minutes=30))
        payment.appointment = appt
        payment.method = method
        payment.plan = plan
        payment.save(update_fields=["appointment", "method", "plan"])
        record_manual_payment_event(payment)
        FinancialEvent.objects.filter(payment=payment).update(recorded_at=at)
        return payment

    def report(self, **params):
        return self.api.get(self.url, {"business": self.business.pk, "start": "2025-12-01",
            "end": "2026-01-31", **params})

    def test_report_sums_published_money_by_date_branch_and_method(self):
        plan = VisitPlan.objects.create(business=self.business, client=self.person,
                                        responsible_user=self.owner, created_by=self.owner)
        terms = PlanTerms.objects.create(plan=plan, revision=1, mode="per_visit", currency="KZT",
            total="60.00", lines=[], composition={}, reason="Test", consent=True, actor=self.owner)
        advance = self.add_movement("60.00", at=self.previous, branch=self.first, plan=plan)
        alloc = PlanAllocation.objects.create(receipt=advance, terms=terms, appointment=advance.appointment,
            amount=Decimal("60.00"), actor=self.owner)
        record_plan_allocation_event(alloc)
        FinancialEvent.objects.filter(allocation=alloc).update(
            recorded_at=self.next_month, effective_date=date(2026, 1, 1), occurred_at=self.next_month)
        other = self.add_movement("40.00", at=self.next_month, branch=self.second, method="card")
        self.add_movement("10.00", at=self.next_month, branch=self.second, kind="refund", original=other, method="card")
        result = self.report(group_by="month")
        self.assertEqual(result.status_code, 200, result.data)
        summary = result.data
        self.assertEqual(result["Cache-Control"], "private, no-store")
        self.assertEqual(summary["totals"], {"receipts": "100.00", "refunds": "10.00", "net": "90.00",
                                             "opening": None, "closing": None})
        self.assertEqual([(row["date"], row["net"]) for row in summary["groups"]],
                         [("2025-12-01", "60.00"), ("2026-01-01", "30.00")])
        self.assertEqual(len(summary["rows"]), 3)
        self.assertEqual(summary["rows"][0]["payment"], advance.pk)
        self.assertEqual(summary["rows"][0]["source_date"], "2025-12-31")
        self.assertEqual(self.report(branch=self.first.pk).data["totals"]["net"], "60.00")
        self.assertEqual(self.report(branch=self.second.pk, method="cash").data["rows"], [])
        self.assertEqual(self.report(method="card").data["totals"]["net"], "30.00")
        self.assertEqual(self.report(start="2026-01-01").data["totals"]["receipts"], "40.00")
        download = self.report(group_by="month", export_revision=summary["revision"])
        self.assertEqual(download.status_code, 200)
        self.assertEqual(len(download.content.splitlines()), 4)
        self.assertIn(b",receipt,60.00,", download.content)
        self.assertEqual(self.report(group_by="week", export_revision=summary["revision"]).status_code, 409)

    def test_report_enforces_business_rights_and_branch_filter(self):
        foreign = Branch.objects.create(business=self.other_business, name="Foreign")
        self.assertEqual(self.report(branch=foreign.pk).status_code, 400)
        self.api.force_authenticate(self.other_owner)
        self.assertEqual(self.report().status_code, 403)
