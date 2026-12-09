from dataclasses import replace
import csv
from datetime import UTC, date, datetime, time, timedelta
from decimal import Decimal
from io import StringIO
from unittest.mock import patch
from uuid import uuid4

from django.test import TestCase
from django.utils import timezone
from rest_framework.test import APIClient

from apps.accounts.models import User
from apps.branches.models import Branch, BranchAccess
from apps.businesses.models import Business, BusinessMember, BusinessRole, RolePermission
from apps.clients.models import Client
from apps.integrations.financial_sources import FinancialSnapshot
from apps.integrations.models import BusinessConnector, BusinessEvent, ConnectorSyncRun
from apps.integrations.providers.registry import FINANCIAL_SOURCE_READERS
from apps.payments.models import Payment


class FinancialSourceContractTests(TestCase):
    """Only isolated tests register this synthetic reader; production has none."""

    def setUp(self):
        self.owner = User.objects.create_user(username="finance-owner", email="finance-owner@example.test")
        self.business = Business.objects.create(owner=self.owner, name="Source contract", slug="financial-source", currency="KZT")
        self.api = APIClient()
        self.api.force_authenticate(self.owner)
        self.start, self.end = date(2026, 9, 1), date(2026, 9, 15)
        self.connector = BusinessConnector.objects.create(
            business=self.business, provider="1c", capability="finance", name="Isolated accounting fixture", status="connected",
        )
        self.business.financial_connector = self.connector
        self.business.save(update_fields=["financial_connector"])
        self.updated_at = timezone.now() - timedelta(hours=2)
        self.run = ConnectorSyncRun.objects.create(
            business=self.business, connector=self.connector, mode="pull", status="succeeded",
            started_at=self.updated_at - timedelta(minutes=1), finished_at=self.updated_at,
        )
        ConnectorSyncRun.objects.filter(pk=self.run.pk).update(created_at=self.updated_at - timedelta(minutes=1))
        self.snapshot = FinancialSnapshot(
            business_id=self.business.pk, connector_id=self.connector.pk, sync_run_id=self.run.pk,
            period_start=self.start, period_end=self.end, currency="KZT",
            receipts=Decimal("500.00"), refunds=Decimal("200.00"), receipt_count=2, refund_count=1, complete=True,
        )
        self.snapshots = [self.snapshot]
        self.registration = patch.dict(FINANCIAL_SOURCE_READERS, {"1c": lambda connector, start, end: self.snapshots}, clear=True)
        self.registration.start()
        self.addCleanup(self.registration.stop)

    def response(self, endpoint="owner-dashboard", **params):
        return self.api.get(f"/api/analytics/{endpoint}/", {
            "business": self.business.pk, "start": self.start.isoformat(), "end": self.end.isoformat(), **params,
        })

    def financial(self, endpoint="owner-dashboard", **params):
        response = self.response(endpoint, **params)
        self.assertEqual(response.status_code, 200, response.data)
        return response.data["financial"]

    def assert_unavailable(self, payload, reason=None):
        self.assertEqual(payload["state"], "unavailable")
        if reason:
            self.assertEqual(payload["reason"], reason)
        for key in ("receipts", "refunds", "net_receipts", "last_successful_sync_at"):
            self.assertIsNone(payload[key])

    def test_no_source_keeps_operational_metrics_and_finance_is_not_zero(self):
        self.connector.delete()
        response = self.response()
        self.assertEqual(response.status_code, 200)
        self.assert_unavailable(response.data["financial"], "no_source")
        self.assertIn("crm_funnel", response.data)
        self.assertIn("appointments_today", response.data)
        self.assertIsNone(response.data["revenue_estimate"])
        self.assertIsNone(response.data["revenue"]["today"])

    def test_connected_flag_and_arbitrary_events_do_not_create_financial_source(self):
        BusinessEvent.objects.create(
            business=self.business, connector=self.connector, event_type="sale.recorded", source="1c",
            deduplication_key="unverified", payload_json={"amount": "999999.00", "verified": True}, status="processed",
        )
        with patch.dict(FINANCIAL_SOURCE_READERS, {}, clear=True):
            result = self.response()
            self.assert_unavailable(result.data["financial"], "unsupported_source")
            self.assertIsNone(result.data["latest_business_events"][0]["amount"])
            self.assertIsNone(result.data["revenue"]["total_estimate"])

    def test_incomplete_first_load_and_healthcheck_are_not_ready(self):
        self.connector.status = "syncing"
        self.connector.save()
        self.snapshots = [replace(self.snapshot, complete=False)]
        self.assert_unavailable(self.financial(), "initial_sync")
        self.connector.status = "connected"
        self.connector.save()
        self.snapshots = [self.snapshot]
        self.run.mode = "healthcheck"
        self.run.save()
        self.assert_unavailable(self.financial(), "no_verified_snapshot")

    def test_financial_sources_distinguish_healthcheck_from_verified_period_and_export(self):
        url = "/api/analytics/reports/finance-sources/"
        scope = {"business": self.business.pk, "start": self.start, "end": self.end}
        self.connector.name = "=Source"
        self.connector.config_json = {"debug": "synthetic-private-connector-value"}
        self.connector.save(update_fields=["name", "config_json"])
        self.run.mode = ConnectorSyncRun.Modes.HEALTHCHECK
        self.run.save(update_fields=["mode"])
        health = self.api.get(url, scope)
        self.assertEqual(health.status_code, 200, health.data)
        self.assertEqual(health.data["accounting"],
                         {"state": "unavailable", "reason": "no_verified_snapshot", "verified_at": None})
        self.assertEqual(health.data["rows"][0]["health_status"], "succeeded")
        self.assertIsNone(health.data["rows"][0]["sync_at"])
        self.assertNotContains(health, "synthetic-private-connector-value")
        export = self.api.get(url, scope | {"export_revision": health.data["revision"]})
        self.assertEqual(export.status_code, 200)
        rows = list(csv.DictReader(StringIO(export.content.decode("utf-8"))))
        self.assertEqual(rows[0]["accounting_state"], "unavailable")
        self.assertEqual(rows[1]["name"], "'=Source")
        self.assertEqual(rows[1]["health_status"], "succeeded")

        verified_run = ConnectorSyncRun.objects.create(
            business=self.business, connector=self.connector, mode=ConnectorSyncRun.Modes.PULL,
            status=ConnectorSyncRun.Statuses.SUCCEEDED, finished_at=self.updated_at + timedelta(minutes=15),
        )
        self.snapshots.append(replace(self.snapshot, sync_run_id=verified_run.pk, period_end=self.end - timedelta(days=1)))
        unverified = self.api.get(url, scope | {"provider": self.connector.provider})
        self.assertEqual(unverified.status_code, 200, unverified.data)
        self.assertEqual(unverified.data["accounting"], health.data["accounting"])
        row, = unverified.data["rows"]
        self.assertEqual((row["health_status"], row["sync_status"]), ("succeeded", "succeeded"))
        self.assertEqual((row["health_at"], row["sync_at"]),
                         (self.updated_at.isoformat(), verified_run.finished_at.isoformat()))
        only_confirmed_period = self.api.get(url, scope | {"end": self.end - timedelta(days=1)}).data
        self.assertEqual(only_confirmed_period["accounting"]["state"], "available")
        export_scope = scope | {"provider": self.connector.provider, "export_revision": unverified.data["revision"]}
        download = self.api.get(url, export_scope)
        self.assertEqual(download.status_code, 200)
        _, loaded_row = csv.DictReader(StringIO(download.content.decode("utf-8")))
        self.assertEqual((loaded_row["accounting_state"], loaded_row["verified_at"], loaded_row["health_status"],
                          loaded_row["sync_status"]), ("unavailable", "", "succeeded", "succeeded"))

        self.snapshots.append(replace(self.snapshot, sync_run_id=verified_run.pk))
        current = self.api.get(url, scope).data
        self.assertEqual(current["accounting"]["state"], "available")
        self.assertEqual(current["accounting"]["verified_at"], verified_run.finished_at.isoformat())
        self.assertEqual(current["rows"][0]["sync_status"], "succeeded")
        self.assertEqual(current["rows"][0]["health_status"], "succeeded")
        self.assertEqual(self.api.get(url, export_scope).status_code, 409)
        self.assertEqual(self.api.get(url, scope | {"export_revision": health.data["revision"]}).status_code, 409)
        self.assertEqual(self.api.get(url, scope | {"provider": "kaspi"}).data["rows"], [])
        self.assertEqual(self.api.get(url, scope | {"status": "failed"}).data["rows"], [])
        foreign = User.objects.create_user(username="other-finance-sources", email="other-finance@example.test")
        self.api.force_authenticate(foreign)
        self.assertEqual(self.api.get(url, scope).status_code, 403)
        Branch.objects.create(business=self.business, name="Restricted branch")
        access = {resource: {"view": "business"} for resource in ("payments", "clients", "analytics", "integrations")}
        member = BusinessMember.objects.create(business=self.business, user=foreign, role="accountant",
                                                crm_access=access)
        self.assertEqual(self.api.get(url, scope).status_code, 403)
        BranchAccess.objects.create(member=member, all_branches=True)
        allowed = self.api.get(url, scope)
        self.assertEqual(allowed.status_code, 200, allowed.data)
        member.crm_access.pop("integrations")
        member.save(update_fields=["crm_access"])
        self.assertEqual(self.api.get(url, scope | {"export_revision": allowed.data["revision"]}).status_code, 403)

    def test_verified_zero_is_available_only_for_its_complete_period(self):
        self.snapshots = [replace(self.snapshot, receipts=Decimal("0"), refunds=Decimal("0"), receipt_count=0, refund_count=0)]
        for endpoint in ("owner-dashboard", "reports/summary"):
            with self.subTest(endpoint=endpoint):
                payload = self.financial(endpoint)
                self.assertEqual(payload["state"], "available")
                self.assertEqual(payload["net_receipts"], "0")
                self.assertEqual(payload["period"], {"start": "2026-09-01", "end": "2026-09-15"})
                self.assertEqual(payload["last_successful_sync_at"], self.updated_at.isoformat())
        self.assert_unavailable(self.financial(start="2026-09-02"), "no_verified_snapshot")

    def test_financial_sources_operational_filters_keep_coverage_and_csv_consistent(self):
        self.run.mode = ConnectorSyncRun.Modes.HEALTHCHECK
        self.run.save(update_fields=["mode"])
        older_error = ConnectorSyncRun.objects.create(
            business=self.business, connector=self.connector, mode="healthcheck", status="failed",
            error="Safe synthetic marker never present in reports",
        )
        ConnectorSyncRun.objects.filter(pk=older_error.pk).update(created_at=self.updated_at - timedelta(days=1))
        pending = BusinessConnector.objects.create(business=self.business, provider="kaspi", capability="finance",
                                                    name="Synthetic pending import", status="connected")
        ConnectorSyncRun.objects.create(business=self.business, connector=pending, mode="pull", status="queued")
        failed = BusinessConnector.objects.create(business=self.business, provider="kaspi", capability="finance",
                                                   name="Synthetic failed import", status="error")
        ConnectorSyncRun.objects.create(business=self.business, connector=failed, mode="pull", status="failed",
                                        error="Safe synthetic marker never present in reports")
        ConnectorSyncRun.objects.create(business=self.business, connector=failed, mode="healthcheck", status="failed")

        endpoint = "reports/finance-sources"
        for operation, connector in (
            ("pending", pending), ("health_failed", failed), ("sync_failed", failed), ("no_sync", self.connector),
        ):
            report = self.response(endpoint, operation=operation)
            self.assertEqual(report.status_code, 200, report.data)
            self.assertNotContains(report, "Safe synthetic marker never present in reports")
            self.assertEqual([row["id"] for row in report.data["rows"]], [connector.pk])
            self.assertEqual(report.data["accounting"]["reason"], "no_verified_snapshot")
            current = report.data["revision"]
            csv_response = self.response(endpoint, operation=operation, export_revision=current)
            self.assertEqual(csv_response.status_code, 200)
            records = list(csv.DictReader(StringIO(csv_response.content.decode("utf-8"))))
            self.assertEqual([(row["operation"], row["id"]) for row in records], [(operation, ""), (operation, str(connector.pk))])
            self.assertEqual(self.response(endpoint, export_revision=current).status_code, 409)

        selected = self.response(endpoint, operation="sync_failed", provider="kaspi", status="error").data
        self.assertEqual([row["id"] for row in selected["rows"]], [failed.pk])
        self.assertEqual(self.response(endpoint, operation="sync_failed", provider="kaspi", status="connected").data["rows"], [])
        self.assertEqual(self.response(endpoint, operation="invalid").status_code, 400)

    def test_receipt_refund_snapshot_is_not_added_to_manual_ledger(self):
        client = Client.objects.create(business=self.business, full_name="Manual client")
        payload = {"business": self.business.pk, "client": client.pk, "submission_id": str(uuid4()),
                   "amount": "120.00", "currency": "KZT", "method": "cash", "occurred_at": self.updated_at.isoformat()}
        receipt = self.api.post("/api/client-payments/", payload, format="json")
        self.assertEqual(receipt.status_code, 201, receipt.data)
        self.assertEqual(self.api.post("/api/client-payments/", payload, format="json").status_code, 200)
        refund = self.api.post("/api/client-payments/", {
            "business": self.business.pk, "original": receipt.data["id"], "submission_id": str(uuid4()),
            "amount": "20.00", "method": "cash", "occurred_at": timezone.now().isoformat(), "reason": "Manual refund",
        }, format="json")
        self.assertEqual(refund.status_code, 201, refund.data)
        for endpoint in ("owner-dashboard", "reports/summary"):
            data = self.financial(endpoint)
            self.assertEqual((data["receipts"], data["refunds"], data["net_receipts"]), ("500.00", "200.00", "300.00"))
            self.assertEqual(data["source"]["id"], self.connector.pk)
        self.assertEqual(Payment.objects.count(), 2)
        self.assertEqual(self.api.get("/api/client-payments/", {"business": self.business.pk}).data["count"], 2)

    def test_failed_refresh_preserves_snapshot_and_uses_success_time_not_failure_time(self):
        self.connector.status = "failed"
        self.connector.last_sync_at = timezone.now()
        self.connector.save()
        ConnectorSyncRun.objects.create(business=self.business, connector=self.connector, mode="pull", status="failed", finished_at=timezone.now())
        payload = self.financial()
        self.assertEqual(payload["state"], "stale")
        self.assertEqual(payload["reason"], "sync_failed")
        self.assertEqual(payload["last_successful_sync_at"], self.updated_at.isoformat())
        self.assertEqual(payload["net_receipts"], "300.00")
        self.snapshots = []
        self.assert_unavailable(self.financial(), "sync_failed")

    def test_selected_failed_source_retains_only_its_verified_snapshot_and_reason(self):
        client = Client.objects.create(business=self.business, full_name="Synthetic manual client")
        Payment.objects.create(business=self.business, client=client, amount=Decimal("9876.54"), currency="KZT",
            kind="receipt", method="cash", occurred_at=datetime.combine(self.start + timedelta(days=6), time(9), UTC),
            submission_id=uuid4(), request_hash="manual-ignored")
        other = BusinessConnector.objects.create(
            business=self.business, provider="1c", name="Independent source", capability="finance", status="connected")
        verified_other = ConnectorSyncRun.objects.create(business=self.business, connector=other, mode="pull",
            status="succeeded", finished_at=self.updated_at)
        other_snapshot = replace(self.snapshot, connector_id=other.pk, sync_run_id=verified_other.pk, receipts=Decimal("7654.32"))
        failed = ConnectorSyncRun.objects.create(business=self.business, connector=self.connector, mode="pull",
            status="failed", finished_at=timezone.now(), error="Private synthetic failure diagnostic")
        partial = replace(self.snapshot, sync_run_id=failed.pk, complete=False, receipts=Decimal("6543.21"))
        self.snapshots = [self.snapshot, partial, other_snapshot]

        finance = self.financial()
        self.assertEqual((finance["state"], finance["reason"], finance["net_receipts"]), ("stale", "sync_failed", "300.00"))
        self.assertEqual(finance["source"]["id"], self.connector.pk)
        endpoint = "reports/finance-sources"
        previous = self.response(endpoint).data
        self.assertEqual(previous["accounting"]["verified_at"], self.updated_at.isoformat())

        self.snapshots = [partial, other_snapshot]
        self.assert_unavailable(self.financial(), "sync_failed")
        current = self.response(endpoint)
        self.assertEqual(current.status_code, 200, current.data)
        self.assertEqual(current.data["accounting"], {"state": "unavailable", "reason": "sync_failed", "verified_at": None})
        self.assertNotContains(current, "Private synthetic failure diagnostic")
        self.assertEqual(self.response(endpoint, export_revision=previous["revision"]).status_code, 409)
        exported = self.response(endpoint, export_revision=current.data["revision"])
        self.assertEqual(exported.status_code, 200)
        coverage = next(csv.DictReader(StringIO(exported.content.decode("utf-8"))))
        self.assertEqual((coverage["selected_connector"], coverage["accounting_state"], coverage["accounting_reason"]),
                         (str(self.connector.pk), "unavailable", "sync_failed"))
        for private in (b"9876.54", b"7654.32", b"6543.21", b"Private synthetic failure diagnostic"):
            self.assertNotIn(private, exported.content)

    def test_connector_for_another_capability_cannot_become_accounting_source(self):
        self.connector.capability = BusinessConnector.Capabilities.SALES
        self.connector.save(update_fields=["capability"])
        self.assert_unavailable(self.financial(), "no_source")

    def test_stopped_and_overdue_refresh_retain_data_without_invented_ttl(self):
        for status in ("disconnected", "disabled"):
            self.connector.status = status
            self.connector.save()
            self.assertEqual(self.financial()["reason"], "sync_stopped")
        self.connector.status = "connected"
        self.connector.next_sync_at = timezone.now() - timedelta(minutes=1)
        self.connector.save()
        self.assertEqual(self.financial()["reason"], "sync_overdue")
        self.connector.next_sync_at = None
        self.connector.save()
        self.assertEqual(self.financial()["state"], "available")

    def test_incomplete_later_snapshot_does_not_replace_previous_verified_one(self):
        later = ConnectorSyncRun.objects.create(business=self.business, connector=self.connector, mode="pull", status="succeeded", finished_at=timezone.now())
        self.snapshots.append(replace(self.snapshot, sync_run_id=later.pk, complete=False, receipts=Decimal("900")))
        payload = self.financial()
        self.assertEqual(payload["state"], "stale")
        self.assertEqual(payload["net_receipts"], "300.00")
        self.assertEqual(payload["last_successful_sync_at"], self.updated_at.isoformat())

    def test_invalid_snapshot_values_and_provenance_fail_closed(self):
        cases = [
            {"business_id": self.business.pk + 100}, {"connector_id": self.connector.pk + 100},
            {"sync_run_id": self.run.pk + 100}, {"currency": "USD"}, {"complete": False},
            {"receipts": Decimal("NaN")}, {"refunds": Decimal("-1")},
            {"receipts": Decimal("0"), "receipt_count": 1}, {"receipt_count": 0},
            {"sync_run_id": "invalid"}, {"business_id": True},
        ]
        for changes in cases:
            with self.subTest(changes=changes):
                self.snapshots = [replace(self.snapshot, **changes)]
                self.assert_unavailable(self.financial(), "no_verified_snapshot")

    def test_scope_and_tenant_guards_apply_to_stale_snapshots(self):
        self.connector.status = "failed"
        self.connector.save()
        operator = User.objects.create_user(username="finance-operator", email="finance-operator@example.test")
        BusinessMember.objects.create(business=self.business, user=operator, role="operator")
        self.api.force_authenticate(operator)
        self.assertEqual(self.response().status_code, 403)
        for scope in ("own", "team"):
            user = User.objects.create_user(username=f"finance-{scope}", email=f"finance-{scope}@example.test")
            role = BusinessRole.objects.create(business=self.business, name=scope)
            RolePermission.objects.create(business_role=role, resource="analytics", action="view", scope=scope)
            BusinessMember.objects.create(business=self.business, user=user, role="operator", business_role=role,
                                          crm_access={"analytics": {"view": scope}})
            self.api.force_authenticate(user)
            payload = self.financial()
            self.assert_unavailable(payload, "permission_denied")
            self.assertIsNone(payload["source"])
        foreign = User.objects.create_user(username="finance-foreign", email="finance-foreign@example.test")
        self.api.force_authenticate(foreign)
        self.assertEqual(self.response().status_code, 400)

    def test_foreign_successful_run_cannot_certify_this_business_snapshot(self):
        user = User.objects.create_user(username="other-finance-owner", email="other-finance-owner@example.test")
        business = Business.objects.create(owner=user, name="Foreign finance", slug="foreign-finance")
        connector = BusinessConnector.objects.create(business=business, provider="1c", name="Foreign source", status="connected")
        run = ConnectorSyncRun.objects.create(business=business, connector=connector, mode="pull", status="succeeded", finished_at=self.updated_at)
        self.snapshots = [replace(self.snapshot, sync_run_id=run.pk)]
        self.assert_unavailable(self.financial(), "no_verified_snapshot")

    def test_multiple_supported_sources_are_not_automatically_summed(self):
        BusinessConnector.objects.create(business=self.business, provider="1c", name="Second isolated source", status="connected")
        self.assertEqual(self.financial()["source"]["id"], self.connector.pk)
        self.assertEqual(Decimal(self.financial()["receipts"]), Decimal("500.00"))
        self.business.financial_connector = None
        self.business.save(update_fields=["financial_connector"])
        self.assert_unavailable(self.financial(), "no_source")

    def test_future_success_and_reader_failure_do_not_expose_finance(self):
        self.run.finished_at = timezone.now() + timedelta(days=1)
        self.run.save()
        self.assert_unavailable(self.financial(), "no_verified_snapshot")
        with patch("apps.analytics.financial_metrics.get_financial_source_reader") as lookup:
            lookup.return_value.side_effect = RuntimeError("private provider credential")
            response = self.response()
            self.assertEqual(response.status_code, 200)
            self.assert_unavailable(response.data["financial"], "source_unavailable")
            self.assertNotIn("private provider credential", str(response.data))

    def test_overlapping_failed_refresh_keeps_verified_snapshot_stale(self):
        failed = ConnectorSyncRun.objects.create(
            business=self.business, connector=self.connector, mode="pull", status="failed", finished_at=timezone.now(),
        )
        # A later run can begin while the verified run is still finishing.
        ConnectorSyncRun.objects.filter(pk=failed.pk).update(created_at=self.updated_at - timedelta(seconds=30))
        payload = self.financial()
        self.assertEqual(payload["state"], "stale")
        self.assertEqual(payload["reason"], "sync_failed")
        self.assertEqual(payload["net_receipts"], "300.00")
