from email.message import Message
from unittest.mock import patch
from urllib.error import HTTPError

from django.test import SimpleTestCase, TestCase, override_settings
from rest_framework.test import APIClient

from apps.accounts.models import User
from apps.businesses.models import Business, BusinessMember, BusinessRole, RolePermission
from apps.integrations.connectors import create_or_update_credential
from apps.integrations.models import BusinessConnector, BusinessEvent, ConnectorSyncRun
from apps.integrations.moysklad.base import MoySkladAccessError, fetch_moysklad_json
from apps.integrations.moysklad.pull import due_moysklad_runs, process_moysklad_run, queue_moysklad_sync


ACCOUNT_ID = "07811850-eb0d-4482-acf2-79d438163b2b"


@override_settings(MOYSKLAD_ENABLED=True)
class MoySkladPullTests(TestCase):
    def setUp(self):
        self.owner = User.objects.create_user(username="warehouse-owner", email="warehouse-owner@example.test", role=User.Roles.BUSINESS_OWNER)
        self.business = Business.objects.create(owner=self.owner, name="Warehouse", slug="warehouse")
        BusinessMember.objects.create(business=self.business, user=self.owner, role=BusinessMember.Roles.OWNER)
        self.api = APIClient()
        self.api.force_authenticate(self.owner)
        response = self.api.post("/api/business-connectors/moysklad-config/", {
            "business": self.business.pk, "access_token": "test-only-token", "entities": ["stock"], "page_size": 1,
        }, format="json")
        self.assertEqual(response.status_code, 201)
        self.assertEqual(response.data["status"], "needs_attention")
        self.assertNotIn("test-only-token", str(response.data))
        self.connector = BusinessConnector.objects.get(pk=response.data["id"])

    def test_worker_follows_pages_and_updates_snapshot_on_the_same_external_id(self):
        url = f"/api/business-connectors/{self.connector.pk}/moysklad-sync/"
        response = self.api.post(url)
        self.assertEqual(response.status_code, 202)
        run_id = response.data["sync_run"]["id"]
        self.assertEqual(self.api.post(url).data["sync_run"]["id"], run_id)
        self.assertIn(run_id, due_moysklad_runs())
        with patch("apps.integrations.moysklad.base.fetch_moysklad_json", side_effect=[
            {"accountId": ACCOUNT_ID},
            {"rows": [{"id": "p1", "stock": 3, "quantity": 1, "custom": "discarded-value"}], "meta": {"nextHref": "https://other.invalid/ignored"}},
            {"rows": [{"id": "p2", "stock": 7}]},
        ]) as fetch:
            process_moysklad_run(run_id)
        self.assertEqual(fetch.call_args_list[2].args, ("report/stock/all", "test-only-token", {"limit": "1", "offset": "1", "stockMode": "all"}))
        rows = BusinessEvent.objects.filter(connector=self.connector)
        self.assertEqual(rows.count(), 2)
        self.assertEqual(rows.get(external_id="p1").payload_json["quantity"], "3")
        self.assertEqual(rows.get(external_id="p1").payload_json["available"], "1")
        self.assertNotIn("discarded-value", str(rows.get(external_id="p1").payload_json))
        self.assertEqual(ConnectorSyncRun.objects.get(pk=run_id).status, "succeeded")
        with patch("apps.integrations.moysklad.base.fetch_moysklad_json", side_effect=[
            {"accountId": ACCOUNT_ID}, {"rows": [{"id": "p1", "stock": 11}]},
        ]):
            process_moysklad_run(queue_moysklad_sync(self.connector.pk).pk)
        self.assertEqual(rows.count(), 2)
        self.assertEqual(rows.get(external_id="p1").payload_json["quantity"], "11")
        self.connector.refresh_from_db()
        self.assertEqual(self.connector.status, "connected")
        self.assertIsNotNone(self.connector.last_sync_at)
        self.assertGreater(self.connector.next_sync_at, self.connector.last_sync_at)

    def test_failed_page_does_not_commit_earlier_rows_and_disables_automatic_auth_retries(self):
        run = queue_moysklad_sync(self.connector.pk)
        with patch("apps.integrations.moysklad.base.fetch_moysklad_json", side_effect=[
            {"accountId": ACCOUNT_ID},
            {"rows": [{"id": "p1", "stock": 3}], "meta": {"nextHref": "next"}},
            MoySkladAccessError("The access token was rejected or lacks permissions."),
        ]):
            process_moysklad_run(run.pk)
        self.assertFalse(BusinessEvent.objects.filter(connector=self.connector).exists())
        run.refresh_from_db()
        self.connector.refresh_from_db()
        self.assertEqual(run.status, "failed")
        self.assertIsNone(self.connector.next_sync_at)
        self.assertIsNone(self.connector.last_sync_at)

    def test_result_of_previous_token_is_discarded_after_rotation(self):
        run = queue_moysklad_sync(self.connector.pk)

        def provider_response(path, *args, **kwargs):
            if path == "context/employee":
                return {"accountId": ACCOUNT_ID}
            create_or_update_credential(self.connector, "access_token", "rotated-test-token")
            return {"rows": [{"id": "p1", "stock": 3}]}

        with patch("apps.integrations.moysklad.base.fetch_moysklad_json", side_effect=provider_response):
            process_moysklad_run(run.pk)
        run.refresh_from_db()
        self.assertEqual(run.status, "deferred")
        self.assertFalse(BusinessEvent.objects.filter(connector=self.connector).exists())

    def test_list_is_scoped_to_selected_business_and_permission(self):
        second = Business.objects.create(owner=self.owner, name="Second warehouse", slug="warehouse-second")
        BusinessMember.objects.create(business=second, user=self.owner, role=BusinessMember.Roles.OWNER)
        BusinessConnector.objects.create(business=second, provider="moysklad", name="Second")
        foreign_owner = User.objects.create_user(username="foreign-warehouse-owner", email="foreign-warehouse-owner@example.test", role=User.Roles.BUSINESS_OWNER)
        foreign = Business.objects.create(owner=foreign_owner, name="Foreign warehouse", slug="warehouse-foreign")
        BusinessConnector.objects.create(business=foreign, provider="moysklad", name="Foreign")
        url = "/api/business-connectors/"
        self.assertEqual([item["id"] for item in self.api.get(url, {"business": self.business.pk}).data["results"]], [self.connector.pk])
        self.assertEqual(self.api.get(url, {"business": foreign.pk}).data["results"], [])

    def test_inventory_joins_catalog_and_stock_by_id_and_keeps_unknown_separate_from_zero(self):
        self.api.post("/api/business-connectors/moysklad-config/", {
            "business": self.business.pk, "entities": ["products", "stock"], "page_size": 1,
        }, format="json")
        self.import_inventory(
            products=[
                {"id": "p1", "name": "Paper", "article": "A4"},
                {"id": "p2", "name": "Карандаш", "article": "P2"},
                {"id": "p3", "name": "Old SKU", "archived": True},
            ],
            stock=[
                {"meta": {"href": "https://api.moysklad.ru/api/remap/1.2/entity/product/p1"}, "name": "Old paper name", "stock": 0, "reserve": 0, "quantity": 0},
                {"id": "p3", "name": "Old SKU", "stock": 12},
                {"id": "v1", "name": "Stock-only variant", "stock": 3, "reserve": 1, "quantity": 2},
            ],
        )
        data = self.inventory().data
        self.assertEqual(data["count"], 3)
        self.assertIsNotNone(data["connection"]["stock_synced_at"])
        results = {item["external_id"]: item for item in data["results"]}
        self.assertEqual(results["p1"], {
            "external_id": "p1", "name": "Paper", "sku": "A4", "quantity": "0", "reserve": "0", "available": "0",
        })
        self.assertIsNone(results["p2"]["quantity"])
        self.assertEqual(results["v1"]["available"], "2")
        self.assertEqual(self.inventory(search="a4").data["count"], 1)
        self.assertEqual(self.inventory(search="карандаш").data["count"], 1)
        self.assertEqual(self.inventory(search="Old paper name").data["count"], 0)

    def test_inventory_advances_only_sections_successfully_loaded(self):
        first = self.import_inventory(stock=[{"id": "p1", "name": "Paper", "stock": 4}])
        previous_date = self.inventory().data["connection"]["stock_synced_at"]
        self.import_inventory(stock=MoySkladAccessError("The access token was rejected or lacks permissions."))
        data = self.inventory().data
        self.assertEqual(data["results"][0]["quantity"], "4")
        self.assertEqual(data["connection"]["stock_synced_at"], previous_date)
        self.assertEqual(data["connection"]["latest"]["status"], "failed")
        self.import_inventory(stock=[])
        self.assertEqual(self.inventory().data["results"], [])
        event = BusinessEvent.objects.get(connector=self.connector, external_id="p1")
        self.assertEqual(event.payload_json["inventory_run"], str(first))

    def test_inventory_rejects_foreign_business_and_excludes_demo_events(self):
        self.import_inventory(stock=[{"id": "p1", "name": "Paper", "stock": 4}])
        BusinessEvent.objects.create(
            business=self.business, connector=self.connector, source="moysklad", event_type="moysklad_stock_imported",
            external_id="demo", deduplication_key="demo", payload_json={"name": "Demo", "quantity": "9"},
        )
        other = User.objects.create_user(username="other-warehouse", email="other-warehouse@example.test", role=User.Roles.BUSINESS_OWNER)
        other_business = Business.objects.create(owner=other, name="Other", slug="other-warehouse")
        self.assertEqual(self.inventory(business=other_business.pk).status_code, 404)
        self.assertEqual(self.inventory().data["count"], 1)
        self.api.force_authenticate(other)
        self.assertEqual(self.inventory().status_code, 404)

    def test_inventory_requires_business_wide_view_and_keeps_sync_management_separate(self):
        reader = User.objects.create_user(username="stock-reader", email="stock-reader@example.test")
        role = BusinessRole.objects.create(business=self.business, name="Stock reader")
        BusinessMember.objects.create(business=self.business, user=reader, business_role=role, role=BusinessMember.Roles.OPERATOR)
        grant = RolePermission.objects.create(business_role=role, resource="integrations", action="view", scope="own")
        self.api.force_authenticate(reader)
        self.assertEqual(self.inventory().status_code, 403)
        grant.scope = "business"
        grant.save(update_fields=["scope"])
        self.assertEqual(self.inventory().status_code, 200)
        self.assertIn(self.api.post(f"/api/business-connectors/{self.connector.pk}/moysklad-sync/").status_code, (403, 404))

    def test_generic_event_cannot_masquerade_as_a_successful_inventory_import(self):
        response = self.api.post(f"/api/business-connectors/{self.connector.pk}/events/", {
            "event_type": "moysklad_stock_imported",
            "external_id": "fake",
            "payload_json": {"inventory_run": "1", "quantity": "1"},
        }, format="json")
        self.assertEqual(response.status_code, 400)
        response = self.api.patch(f"/api/business-connectors/{self.connector.pk}/", {
            "config_json": {"inventory_snapshots": {"stock": {"run": "1"}}},
        }, format="json")
        self.assertEqual(response.status_code, 400)

    def inventory(self, **params):
        return self.api.get("/api/business-connectors/moysklad-inventory/", {"business": self.business.pk, **params})

    def import_inventory(self, *, stock, products=None):
        responses = {"context/employee": {"accountId": ACCOUNT_ID}, "report/stock/all": stock}
        if products is not None:
            responses["entity/product"] = products

        def response(path, *args, **kwargs):
            payload = responses[path]
            if isinstance(payload, Exception):
                raise payload
            return payload if isinstance(payload, dict) else {"rows": payload}

        run = queue_moysklad_sync(self.connector.pk)
        with patch("apps.integrations.moysklad.base.fetch_moysklad_json", side_effect=response):
            process_moysklad_run(run.pk)
        return run.pk

    @override_settings(MOYSKLAD_ENABLED=False, ALLOW_DEMO_MERCHANT_FLOWS=False)
    def test_disabled_runtime_cannot_store_demo_data(self):
        response = self.api.post(f"/api/business-connectors/{self.connector.pk}/moysklad-sync/")
        self.assertEqual(response.status_code, 400)
        self.assertFalse(self.connector.sync_runs.exists())


@override_settings(MOYSKLAD_API_BASE_URL="https://api.moysklad.ru/api/remap/1.2")
class MoySkladHTTPTests(SimpleTestCase):
    @patch("apps.integrations.moysklad.base.time.sleep")
    @patch("apps.integrations.moysklad.base.urllib_request.build_opener")
    def test_rate_limit_waits_and_auth_failure_stops(self, build_opener, sleep):
        headers = Message()
        headers["X-Lognex-Retry-After"] = "1500"
        opener = build_opener.return_value
        opener.open.side_effect = [
            HTTPError("https://api.moysklad.ru", 429, "limited", headers, None),
            HTTPError("https://api.moysklad.ru", 401, "unauthorized", Message(), None),
        ]
        with self.assertRaises(MoySkladAccessError):
            fetch_moysklad_json("context/employee", "synthetic")
        sleep.assert_called_once_with(1.5)
        self.assertEqual(opener.open.call_count, 2)
        self.assertEqual(opener.open.call_args.args[0].get_method(), "GET")
