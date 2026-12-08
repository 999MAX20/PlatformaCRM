from concurrent.futures import ThreadPoolExecutor
from datetime import timedelta
from decimal import Decimal
from threading import Barrier
from unittest import skipUnless
from unittest.mock import patch
from uuid import uuid4

from django.contrib.auth import get_user_model
from django.db import close_old_connections, connection, connections
from django.test import TestCase, TransactionTestCase, override_settings
from django.utils import timezone
from rest_framework.test import APIClient

from apps.branches.models import Branch, BranchAccess
from apps.businesses.models import Business, BusinessMember
from apps.clients.models import Client
from apps.scheduling.models import Appointment, Resource
from apps.services.models import Service

from . import stock
from .stock_models import StockLotAllocation, StockMovement, StockReceiptDetails


class InternalStockTests(TestCase):
    @classmethod
    def setUpTestData(cls):
        User = get_user_model()
        cls.owner = User.objects.create_user(username="stock-owner", email="stock-owner@example.test")
        cls.foreign = User.objects.create_user(username="stock-other", email="stock-other@example.test")
        cls.doctor = User.objects.create_user(username="stock-doctor", email="stock-doctor@example.test",
                                             full_name="Synthetic Stock Dentist")
        cls.business = Business.objects.create(name="Stock clinic", slug="stock-clinic", owner=cls.owner, business_type="dentistry")
        cls.other_business = Business.objects.create(name="Other clinic", slug="other-clinic", owner=cls.foreign)
        cls.branch = Branch.objects.create(business=cls.business, name="First")
        cls.other_branch = Branch.objects.create(business=cls.business, name="Second")
        member = BusinessMember.objects.create(business=cls.business, user=cls.doctor, role="specialist",
            crm_access={"appointments": {"view": "own", "update": "own"}})
        BranchAccess.objects.create(member=member).branches.add(cls.branch)
        patient = Client.objects.create(business=cls.business, full_name="Stock patient")
        specialist = Resource.objects.create(business=cls.business, name="Doctor", resource_type="staff", linked_user=cls.doctor)
        service = Service.objects.create(business=cls.business, name="Appointment", duration_minutes=30)
        cls.visit = Appointment.objects.create(business=cls.business, branch=cls.branch, client=patient, service=service,
            resource=specialist, start_at=timezone.now() - timedelta(hours=1), end_at=timezone.now(), status="completed")

    def setUp(self):
        self.api = APIClient()
        self.api.force_authenticate(self.owner)
        self.scope = {"business": self.business.pk, "branch": self.branch.pk}

    def post(self, path, payload, key=None, expect=201):
        response = self.api.post(f"/api/stock/{path}", payload, format="json", HTTP_IDEMPOTENCY_KEY=key or uuid4().hex)
        self.assertEqual(response.status_code, expect, response.data)
        return response.data

    def add(self, name="Gloves M", sku="GL-M", initial="10", **kwargs):
        return self.post("", self.scope | {"name": name, "sku": sku, "unit": "piece", "initial": initial}, **kwargs)

    def row(self, material, **scope):
        response = self.api.get("/api/stock/", self.scope | scope)
        self.assertEqual(response.status_code, 200, response.data)
        return next(item for item in response.data["items"] if item["id"] == material)

    def count(self, lines, **options):
        return self.post("movements/", self.scope | {"kind": "count", "reason": "Physical count", "lines": lines}, **options)

    def line(self, material, quantity):
        return {"material": material, "quantity": quantity, "revision": self.row(material)["revision"]}

    def test_opening_count_receipt_history_branch_and_idempotency(self):
        material = self.add(key="same-create")["id"]
        self.assertEqual(self.add(key="same-create")["id"], material)
        self.assertEqual(Decimal(self.row(material, branch=self.other_branch.pk)["quantity"]), 0)
        lines = [self.line(material, "8")]
        self.count(lines, key="same-count")
        self.count(lines, key="same-count")
        self.count(lines, expect=409)
        self.post("movements/", self.scope | {"kind": "receipt", "lines": [self.line(material, "5")]})
        self.assertEqual(Decimal(self.row(material, search="gl-m")["quantity"]), 13)
        history = self.api.get(f"/api/stock/{material}/history/", self.scope).data["items"]
        self.assertEqual([row["kind"] for row in history], ["receipt", "count", "opening"])
        self.assertTrue(history[1]["actor"])

    @override_settings(DENTAL_FINANCIAL_EVENTS_ENABLED=True)
    def test_visit_chooses_usable_lots_by_expiration_then_falls_back_without_a_price(self):
        material = self.add(initial="1")["id"]
        today = timezone.localdate()

        def receive(code, days, cost, quantity):
            return self.post("movements/", self.scope | {"kind": "receipt",
                "lines": [self.line(material, quantity) | {"receipt_details": {
                    "lot_code": code, "expires_on": str(today + timedelta(days=days)), "unit_cost": cost,
                }}]})["items"][0]["id"]

        late = receive("LATER", 20, "5.00", "2")
        expired = receive("EXPIRED", -3, "1.00", "4")
        early = receive("EARLIER", 10, "7.50", "2")
        url = f"visit/{self.visit.pk}/"
        visit_scope = {"business": self.business.pk}
        available = self.api.get(f"/api/stock/{url}catalog/", visit_scope)
        self.assertEqual(available.status_code, 200, available.data)
        self.assertEqual(Decimal(available.data["items"][0]["quantity"]), Decimal(5))
        self.assertEqual(Decimal(self.row(material)["quantity"]), Decimal(9))
        self.post(url, visit_scope | {"lines": [self.line(material, "6")]}, expect=400)
        self.assertFalse(StockLotAllocation.objects.exists())
        self.assertEqual(Decimal(self.row(material)["quantity"]), Decimal(9))

        first = visit_scope | {"lines": [self.line(material, "3")]}
        self.post(url, first, key="issue-lots")
        self.post(url, first, key="issue-lots")
        self.assertEqual(list(StockLotAllocation.objects.order_by("pk").values_list(
            "receipt__movement_id", "quantity", "unit_cost")), [(early, Decimal(2), Decimal("7.50")),
                                                                  (late, Decimal(1), Decimal(5))])
        self.post(url, visit_scope | {"lines": [self.line(material, "2")]})
        self.assertFalse(StockLotAllocation.objects.filter(receipt__movement_id=expired).exists())
        self.assertTrue(StockLotAllocation.objects.filter(receipt__isnull=True, unit_cost__isnull=True,
                                                          quantity=Decimal(1)).exists())
        no_usable = self.api.get(f"/api/stock/{url}catalog/", visit_scope)
        self.assertEqual(no_usable.data["items"], [])
        owner = self.api.get(f"/api/stock/{url}", visit_scope)
        self.assertEqual(owner.data["items"][0]["cost_status"], "partial")
        self.assertEqual(Decimal(owner.data["items"][1]["recorded_cost"]), Decimal("20.00"))
        self.assertEqual(owner.data["items"][1]["cost_status"], "known")
        self.assertIn("no-store", owner["Cache-Control"])
        with override_settings(DENTAL_FINANCIAL_EVENTS_ENABLED=False):
            self.post(url, visit_scope | {"lines": [self.line(material, "1")]}, expect=400)
            self.assertEqual(Decimal(self.row(material)["quantity"]), Decimal(4))
            lots = self.api.get(f"/api/stock/{material}/lots/", self.scope)
            self.assertEqual(lots.data["items"][0]["receipt_id"], expired)
            decrease = self.line(material, "3")
            self.count([decrease], expect=400)
            self.count([decrease | {"lot_removals": [{"receipt_id": early, "quantity": "1"}]}], expect=400)
            self.count([decrease | {"lot_removals": [{"receipt_id": expired, "quantity": "1"}]}])
            self.assertEqual(Decimal(self.row(material)["quantity"]), Decimal(3))
            self.assertEqual(StockLotAllocation.objects.get(receipt__movement_id=expired).movement.kind,
                             StockMovement.Kinds.COUNT)
        self.api.force_authenticate(self.doctor)
        clinician = self.api.get(f"/api/stock/{url}", visit_scope)
        self.assertEqual(clinician.status_code, 200, clinician.data)
        self.assertNotIn("recorded_cost", clinician.data["items"][0])
        self.assertNotIn("unit_cost", clinician.data["items"][0]["lot_allocations"][0])
        self.assertEqual(self.api.get(f"/api/stock/{material}/lots/", self.scope).status_code, 403)

    @override_settings(DENTAL_FINANCIAL_EVENTS_ENABLED=True)
    def test_untracked_stock_issued_without_attributing_historical_price(self):
        material = self.add(initial="0")["id"]
        with override_settings(DENTAL_FINANCIAL_EVENTS_ENABLED=False):
            historical = StockMovement.objects.create(branch=self.branch, material_id=material,
                kind=StockMovement.Kinds.RECEIPT, previous=0, quantity=2)
            StockReceiptDetails.objects.create(movement=historical, currency="KZT", unit_cost=Decimal("80.00"))
        self.post(f"visit/{self.visit.pk}/", {"business": self.business.pk, "lines": [self.line(material, "1")]})
        self.assertIsNone(StockLotAllocation.objects.get().receipt_id)
        self.assertIsNone(StockLotAllocation.objects.get().unit_cost)

    def test_inventory_is_atomic_and_sku_unique_without_case(self):
        first = self.add()["id"]
        second = self.add(name="Masks", sku="MSK")["id"]
        self.add(sku="gl-m", expect=400)
        self.count([self.line(first, "2"), self.line(second, "1.125")], expect=400)
        self.assertEqual(Decimal(self.row(first)["quantity"]), 10)
        self.assertEqual(StockMovement.objects.count(), 2)

    @override_settings(DENTAL_FINANCIAL_EVENTS_ENABLED=True)
    def test_receipt_records_optional_details_once_and_keeps_cost_private(self):
        material = self.add()["id"]
        line = self.line(material, "5") | {"receipt_details": {
            "lot_code": "LOT-17", "expires_on": "2027-06-30", "unit_cost": "4500.1250"}}
        receipt = self.scope | {"kind": "receipt", "lines": [line]}
        saved = self.post("movements/", receipt, key="lot-receipt")
        self.assertEqual(self.post("movements/", receipt, key="lot-receipt"), saved)
        self.assertEqual(Decimal(self.row(material)["quantity"]), Decimal("15"))
        details = StockReceiptDetails.objects.get()
        self.assertEqual(details.movement_id, saved["items"][0]["id"])
        self.assertNotIn("receipt_details", saved["items"][0])
        history_url = f"/api/stock/{material}/history/"
        history = self.api.get(history_url, self.scope)
        self.assertEqual(history.data["items"][0]["receipt_details"], {
            "lot_code": "LOT-17", "expires_on": details.expires_on, "unit_cost": "4500.1250", "currency": "KZT"})
        self.assertIn("no-store", history["Cache-Control"])

        staff = get_user_model().objects.create_user(username="receiving-staff", role="business_manager")
        member = BusinessMember.objects.create(business=self.business, user=staff, role="manager",
            crm_access={"clinic_services": {"view": "business", "update": "business"}})
        BranchAccess.objects.create(member=member).branches.add(self.branch)
        next_line = self.line(material, "2")
        self.api.force_authenticate(staff)
        hidden = self.api.get(history_url, self.scope)
        self.assertEqual(hidden.status_code, 200, hidden.data)
        self.assertNotIn("unit_cost", hidden.data["items"][0]["receipt_details"])
        self.count([next_line | {"receipt_details": {"lot_code": "LOT-17"}}], expect=400)
        self.post("movements/", receipt | {"lines": [next_line | {"receipt_details": {"unit_cost": "0.00"}}]}, expect=403)
        self.post("movements/", receipt | {"lines": [next_line]})
        self.assertEqual(StockReceiptDetails.objects.count(), 1)

    @override_settings(DENTAL_FINANCIAL_EVENTS_ENABLED=True)
    def test_receipt_details_roll_back_with_quantity_and_audit(self):
        material = self.add()["id"]
        line = self.line(material, "5") | {"receipt_details": {"unit_cost": "0"}}
        payload = self.scope | {"kind": "receipt", "lines": [line]}
        with patch("apps.procurement.stock.write_actor_audit_log", side_effect=RuntimeError("Audit unavailable")) as audit:
            self.post("movements/", payload, expect=500)
        audit.assert_called_once()
        self.assertEqual(Decimal(self.row(material)["quantity"]), Decimal("10"))
        self.assertFalse(StockReceiptDetails.objects.exists())
        self.post("movements/", payload)
        self.assertEqual(StockReceiptDetails.objects.get().unit_cost, Decimal("0"))

    def test_actual_visit_consumption_and_replay(self):
        material = self.add()["id"]
        payload = {"business": self.business.pk, "lines": [self.line(material, "3")]}
        visit_path = f"visit/{self.visit.pk}/"
        self.api.force_authenticate(self.doctor)
        catalog = self.api.get(f"/api/stock/{visit_path}catalog/", {"business": self.business.pk})
        self.assertEqual(catalog.status_code, 200, catalog.data)
        self.assertEqual(catalog.data["items"][0]["id"], material)
        posted = self.post(visit_path, payload, key="same-visit")
        self.assertEqual(posted["items"][0]["actor"], self.doctor.full_name)
        self.assertEqual(self.post(visit_path, payload, key="same-visit"), posted)
        self.assertEqual(self.api.get("/api/stock/context/", {"business": self.business.pk}).status_code, 403)
        self.api.force_authenticate(self.owner)
        self.assertEqual(Decimal(self.row(material)["quantity"]), 7)
        self.post(visit_path, payload | {"lines": [self.line(material, "8")]}, expect=400)
        self.visit.status = "cancelled"
        self.visit.save(update_fields=["status"])
        self.post(visit_path, payload | {"lines": [self.line(material, "1")]}, expect=403)
        self.assertEqual(StockMovement.objects.filter(appointment=self.visit).count(), 1)

    def test_permissions_tenant_and_appointment_branch(self):
        material = self.add()["id"]
        payload = {"business": self.business.pk, "lines": [self.line(material, "1")]}
        self.api.force_authenticate(self.foreign)
        self.assertEqual(self.api.get("/api/stock/", self.scope).status_code, 404)
        self.post(f"visit/{self.visit.pk}/", payload | {"business": self.other_business.pk}, expect=404)
        self.api.force_authenticate(self.doctor)
        self.post("movements/", self.scope | {"kind": "count", "lines": payload["lines"]}, expect=403)
        self.visit.branch = self.other_branch
        self.visit.save(update_fields=["branch"])
        self.post(f"visit/{self.visit.pk}/", payload, expect=403)


@skipUnless(connection.vendor == "postgresql", "Row locking requires PostgreSQL")
class StockConcurrencyTests(TransactionTestCase):
    def test_only_one_write_from_the_same_version_can_change_stock(self):
        InternalStockTests.setUpTestData.__func__(type(self))
        material = stock.add_material(actor=self.owner, business=self.business, branch=self.branch,
            fields={"name": "Concurrent stock", "sku": "", "barcode": "", "category": "", "unit": "piece"},
            initial=Decimal(10)).resource
        opening = StockMovement.objects.get(material=material)
        barrier = Barrier(2, timeout=10)

        def post(quantity):
            close_old_connections()
            try:
                barrier.wait()
                stock.post_movements(actor=self.owner, business=self.business, branch=self.branch,
                    kind=StockMovement.Kinds.COUNT, lines=[{"material": material.pk, "quantity": Decimal(quantity), "revision": opening.pk}])
                return "saved"
            except stock.StaleStock:
                return "stale"
            finally:
                connections.close_all()

        with ThreadPoolExecutor(max_workers=2) as pool:
            self.assertCountEqual(pool.map(post, (8, 12)), ["saved", "stale"])
        self.assertEqual(StockMovement.objects.filter(material=material).count(), 2)

    @override_settings(DENTAL_FINANCIAL_EVENTS_ENABLED=True)
    def test_one_lot_cannot_be_issued_twice_by_distinct_visit_transactions(self):
        InternalStockTests.setUpTestData.__func__(type(self))
        material = stock.add_material(actor=self.owner, business=self.business, branch=self.branch,
            fields={"name": "Tracked lot", "sku": "", "barcode": "", "category": "", "unit": "piece"}).resource
        received = stock.post_movements(actor=self.owner, business=self.business, branch=self.branch,
            kind=StockMovement.Kinds.RECEIPT, lines=[{"material": material.pk, "quantity": Decimal(1),
                "revision": 0, "receipt_details": {"lot_code": "ONE", "unit_cost": Decimal("12.50")}}]).resource
        other = Appointment.objects.create(business=self.business, branch=self.branch, client=self.visit.client,
            service=self.visit.service, status="completed", start_at=self.visit.start_at - timedelta(days=1),
            end_at=self.visit.end_at - timedelta(days=1))
        barrier = Barrier(2, timeout=10)

        def issue(visit_id):
            close_old_connections()
            try:
                barrier.wait()
                stock.post_movements(actor=self.owner, business=self.business, branch=self.branch,
                    kind=StockMovement.Kinds.CONSUMPTION, appointment_id=visit_id,
                    lines=[{"material": material.pk, "quantity": Decimal(1), "revision": received.pk}])
                return "saved"
            except stock.StaleStock:
                return "stale"
            finally:
                connections.close_all()

        with ThreadPoolExecutor(max_workers=2) as pool:
            self.assertCountEqual(pool.map(issue, (self.visit.pk, other.pk)), ["saved", "stale"])
        self.assertEqual(StockLotAllocation.objects.get().receipt.movement_id, received.pk)
