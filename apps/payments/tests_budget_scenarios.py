import csv
from concurrent.futures import ThreadPoolExecutor
from io import StringIO
from threading import Barrier
from unittest import skipUnless
from unittest.mock import patch

from django.db import close_old_connections, connection, connections
from django.test import TestCase, TransactionTestCase
from rest_framework.test import APIClient

from apps.analytics.tests_manual_finance import SelectedFinancialSourceFixtures
from apps.branches.models import Branch
from apps.core.models import AuditLog

from .budget_models import BudgetScenarioDraft
from .models import FinancialEvent, Payment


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
