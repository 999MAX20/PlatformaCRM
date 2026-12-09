import csv
from concurrent.futures import ThreadPoolExecutor
from datetime import timedelta
from decimal import Decimal
from io import StringIO
from threading import Barrier
from unittest import skipUnless
from unittest.mock import patch
from uuid import uuid4
from zoneinfo import ZoneInfo

from django.db import close_old_connections, connection, connections
from django.test import TestCase, TransactionTestCase, override_settings
from django.utils import timezone
from rest_framework.test import APIClient

from apps.analytics.tests_manual_finance import SelectedFinancialSourceFixtures
from apps.branches.models import Branch
from apps.core.models import AuditLog
from apps.scheduling.models import Appointment, VisitPlan

from .budget_models import BudgetScenarioDraft
from .financial_events import record_manual_payment_event, record_plan_allocation_event
from .models import FinancialEvent, Payment, PlanAllocation, PlanTerms


class BudgetScenarioFixtures(SelectedFinancialSourceFixtures):
    root = "/api/finance-budget-scenarios/"

    def setUp(self):
        super().setUp()
        self.branch = Branch.objects.create(business=self.business, name="Forecast branch")
        self.foreign_branch = Branch.objects.create(business=self.other_business, name="Foreign forecast branch")
        self.scenario = {
            "business": self.business.pk, "kind": "base", "branch": self.branch.pk, "title": "=Forecast draft",
            "starts_on": "2027-01-01", "ends_on": "2027-01-31", "opening_estimate": "80.50",
            "assumptions": "Confirmed budget policies are under review.",
            "lines": [
                {"day": "2027-01-02", "direction": "expense", "title": "Planned rent", "amount": "100.75"},
                {"day": "2027-01-04", "direction": "receipt", "title": "Expected receipts", "amount": "50.10"},
            ],
        }

    def post(self, location, body, key):
        return self.api.post(location, body, format="json", HTTP_IDEMPOTENCY_KEY=key)


class BudgetScenarioTests(BudgetScenarioFixtures, TestCase):
    def test_calculates_forecast_and_exports_the_selected_immutable_version(self):
        created = self.post(self.root, self.scenario, "create-scenario")
        self.assertEqual(created.status_code, 201, created.data)
        replay = self.post(self.root, self.scenario, "create-scenario")
        self.assertEqual(replay.data, created.data)
        detail = f"{self.root}{created.data['id']}/"
        scope = {"business": self.business.pk}
        first = self.api.get(detail, scope).data
        self.assertEqual(first["forecast_net"], "-50.65")
        self.assertEqual(first["calendar"][0]["balance"], "-20.25")
        self.assertEqual(first["closing_estimate"], "29.85")
        self.assertEqual(first["first_deficit"], "2027-01-02")
        self.assertIsNone(first["obligations"])
        self.assertIsNone(first["confirmed_money"])

        terms = {key: value for key, value in self.scenario.items() if key not in ("branch", "kind")}
        revised = self.post(detail + "revisions/", terms | {"expected_revision": 1, "opening_estimate": None}, "review-draft")
        self.assertEqual(revised.status_code, 201, revised.data)
        self.assertEqual(revised.data["revision"], 2)
        error = self.post(detail + "revisions/", terms | {"expected_revision": 1}, "stale-draft")
        self.assertEqual(error.status_code, 409, error.data)
        second = self.api.get(detail, scope).data
        self.assertIsNone(second["closing_estimate"])
        self.assertIsNone(second["first_deficit"])
        self.assertEqual(second["forecast_net"], "-50.65")
        self.assertEqual(second["revisions"][1]["revision"], 1)
        exported = self.api.get(detail + "export/", scope | {"revision": 1})
        self.assertEqual(exported.status_code, 200)
        rows = list(csv.reader(StringIO(exported.content.decode("utf-8"))))
        self.assertEqual(rows[1][6], "'=Forecast draft")
        self.assertIn(["draft", str(created.data["id"]), "1", "KZT", "total", "2027-01-31", "",
                       first["forecast_receipts"], first["forecast_expenses"], first["forecast_net"], first["closing_estimate"]], rows)
        self.assertEqual(BudgetScenarioDraft.objects.count(), 2)
        self.assertEqual(AuditLog.objects.filter(business=self.business, metadata__kind="budget_forecast_export").count(), 1)
        self.assertFalse(Payment.objects.exists())
        self.assertFalse(FinancialEvent.objects.exists())

    def test_filters_and_checks_branch_actor_and_input(self):
        self.assertEqual(self.api.get(self.root, {"business": self.business.pk}).data["items"], [])
        for index, changes in enumerate((
            {"branch": self.foreign_branch.pk}, {"ends_on": "2026-12-31"},
            {"lines": [self.scenario["lines"][0] | {"day": "2027-04-01"}]},
            {"lines": [self.scenario["lines"][0] | {"amount": "0"}]},
        )):
            response = self.post(self.root, self.scenario | changes, f"bad-input-{index}")
            self.assertEqual(response.status_code, 400, response.data)
        created = self.post(self.root, self.scenario, "allowed-scenario")
        self.assertEqual(created.status_code, 201, created.data)
        detail = f"{self.root}{created.data['id']}/"
        own = {"business": self.business.pk}
        self.assertEqual(len(self.api.get(self.root, own | {"kind": "base", "branch": self.branch.pk}).data["items"]), 1)
        self.assertEqual(self.api.get(self.root, own | {"kind": "optimistic"}).data["items"], [])
        self.api.force_authenticate(self.other_owner)
        self.assertEqual(self.api.get(detail, own).status_code, 403)
        self.assertEqual(self.api.get(detail + "export/", {"business": self.other_business.pk}).status_code, 404)
        self.assertEqual(self.post(self.root, self.scenario, "blocked-scenario").status_code, 403)

    @override_settings(DENTAL_FINANCIAL_EVENTS_ENABLED=True)
    def test_confirmed_cash_activity_is_separate_from_forecast_and_tied_to_csv_revision(self):
        self.business.business_type = "dentistry"
        self.business.save(update_fields=["business_type"])
        now = timezone.now()
        today = timezone.localdate(now, timezone=ZoneInfo(self.business.timezone))
        other = Branch.objects.create(business=self.business, name="Another forecast branch")
        visit, other_visit = [
            Appointment.objects.create(business=self.business, branch=branch, client=self.person, start_at=now,
                                       end_at=now + timedelta(minutes=25))
            for branch in (self.branch, other)
        ]

        def cash(visit, amount, *, at=now, original=None, confirmed=True):
            row = Payment.objects.create(business=self.business, client=self.person, appointment=visit,
                amount=Decimal(amount), kind="refund" if original else "receipt", original=original, method="cash",
                currency="KZT", occurred_at=at, submission_id=uuid4(), request_hash="synthetic forecast cash")
            if confirmed:
                record_manual_payment_event(row)
            return row

        previous_day = today - timedelta(days=1)
        terms = {"starts_on": str(previous_day), "ends_on": str(today + timedelta(days=1)),
                 "lines": [{"day": str(today), "direction": "receipt", "title": "Expected receipts", "amount": "120.00"}]}
        scenario = self.post(self.root, self.scenario | terms, "current-forecast")
        self.assertEqual(scenario.status_code, 201, scenario.data)
        url = f"{self.root}{scenario.data['id']}/"
        scope = {"business": self.business.pk}
        self.assertEqual(self.api.get(url, scope).data["cash_activity"]["state"], "empty")
        receipt = cash(visit, "90.00")
        cash(visit, "10.00", original=receipt)
        cash(visit, "25.00", at=now - timedelta(days=1))
        cash(other_visit, "500.00")
        cash(visit, "123.00", confirmed=False)
        cash(visit, "200.00", at=now + timedelta(days=1))
        plan = VisitPlan.objects.create(business=self.business, client=self.person,
                                       responsible_user=self.owner, created_by=self.owner)
        contract = PlanTerms.objects.create(plan=plan, revision=1, mode="per_visit", currency="KZT", total=Decimal("90.00"),
            lines=[], composition={}, reason="Synthetic scenario", consent=True, actor=self.owner)
        allocation = PlanAllocation.objects.create(receipt=receipt, terms=contract, appointment=visit,
                                                   amount=Decimal("30.00"), actor=self.owner)
        record_plan_allocation_event(allocation)

        detail = self.api.get(url, scope).data
        activity = detail["cash_activity"]
        self.assertEqual((activity["state"], activity["start"], activity["end"], activity["count"]),
                         ("ready", str(previous_day), str(today), 3))
        self.assertEqual((activity["receipts"], activity["refunds"], activity["net"]), ("115.00", "10.00", "105.00"))
        self.assertEqual(activity["days"], [
            {"day": str(previous_day), "count": 1, "receipts": "25.00", "refunds": "0.00", "net": "25.00"},
            {"day": str(today), "count": 2, "receipts": "90.00", "refunds": "10.00", "net": "80.00"},
        ])
        self.assertEqual((detail["forecast_net"], detail["closing_estimate"], detail["obligations"]), ("120.00", "200.50", None))
        export = url + "export/"
        export_scope = scope | {"revision": 1, "cash_revision": activity["revision"]}
        downloaded = self.api.get(export, export_scope)
        self.assertEqual(downloaded.status_code, 200)
        rows = list(csv.DictReader(StringIO(downloaded.content.decode("utf-8"))))
        actual = next(row for row in rows if row["type"] == "crm_cash_activity")
        self.assertEqual((actual["receipt"], actual["refund"], actual["net"], actual["expense"]), ("115.00", "10.00", "105.00", ""))
        self.assertEqual([(row["date"], row["receipt"], row["refund"], row["net"], row["cash_count"])
                          for row in rows if row["type"] == "crm_cash_day"], [
            (item["day"], item["receipts"], item["refunds"], item["net"], str(item["count"])) for item in activity["days"]
        ])
        self.assertNotIn(b"crm_cash_activity", self.api.get(export, scope | {"revision": 1}).content)
        self.assertNotIn(b"crm_cash_day", self.api.get(export, scope | {"revision": 1}).content)

        with patch("apps.payments.budget_cash_activity.can_view_manual_accruals", return_value=False):
            self.assertEqual(self.api.get(url, scope).data["cash_activity"]["state"], "access_limited")
            self.assertEqual(self.api.get(export, export_scope).status_code, 409)
        cash(visit, "25.00")
        self.assertEqual(self.api.get(export, export_scope).status_code, 409)
        future = self.post(self.root, self.scenario | {"starts_on": str(today + timedelta(days=1)),
            "ends_on": str(today + timedelta(days=2)), "lines": []}, "future-forecast")
        self.assertEqual(self.api.get(f"{self.root}{future.data['id']}/", scope).data["cash_activity"]["state"], "future")
        self.assertEqual(FinancialEvent.objects.count(), 7)

    def test_failed_audit_rolls_back_data_and_retry_reuses_command(self):
        with patch("apps.payments.budget_scenarios.write_actor_audit_log", side_effect=RuntimeError("audit unavailable")):
            self.assertEqual(self.post(self.root, self.scenario, "retry-scenario").status_code, 500)
        self.assertFalse(BudgetScenarioDraft.objects.exists())
        self.assertEqual(self.post(self.root, self.scenario, "retry-scenario").status_code, 201)

    def test_missing_schema_explains_the_state_and_denies_saving(self):
        with patch("apps.payments.budget_views._available", return_value=False):
            listed = self.api.get(self.root, {"business": self.business.pk})
            self.assertEqual(listed.data["state"], "setup_required")
            self.assertFalse(listed.data["can_manage"])
            self.assertEqual(self.post(self.root, self.scenario, "pending-migration").status_code, 409)


@skipUnless(connection.vendor == "postgresql", "row-lock acceptance uses PostgreSQL")
class ConcurrentBudgetScenarioTests(BudgetScenarioFixtures, TransactionTestCase):
    def test_only_one_writer_can_append_to_the_same_version(self):
        created = self.post(self.root, self.scenario, "create-forecast")
        self.assertEqual(created.status_code, 201, created.data)
        scenario = created.data["id"]
        terms = {key: value for key, value in self.scenario.items() if key not in ("branch", "kind")}
        barrier = Barrier(2)

        def append(key):
            close_old_connections()
            try:
                client = APIClient()
                client.force_authenticate(self.owner)
                barrier.wait(timeout=12)
                return client.post(f"{self.root}{scenario}/revisions/", terms | {"expected_revision": 1},
                                   format="json", HTTP_IDEMPOTENCY_KEY=key).status_code
            finally:
                connections.close_all()

        with ThreadPoolExecutor(max_workers=2) as workers:
            self.assertEqual(sorted(workers.map(append, ("append-forecast-a", "append-forecast-b"))), [201, 409])
        self.assertEqual(BudgetScenarioDraft.objects.filter(scenario_id=scenario).count(), 2)
