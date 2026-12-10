from concurrent.futures import ThreadPoolExecutor
from datetime import timedelta
from decimal import Decimal
from threading import Barrier
from unittest import skipUnless
from unittest.mock import patch
from uuid import uuid4

from django.db import close_old_connections, connection, connections
from django.test import TestCase, TransactionTestCase, override_settings
from django.utils import timezone
from rest_framework.test import APIClient

from apps.branches.models import Branch, BranchAccess
from apps.businesses.models import BusinessMember
from apps.core.models import AuditLog
from apps.payments.models import FinancialEvent, Payment
from apps.scheduling.models import Appointment

from . import stock, stock_transfers
from .stock_models import (
    StockExternalAuthority, StockLotAllocation, StockMaterialBranchLimits, StockMaterialLotRequirement, StockMovement,
    StockReceiptDetails, StockTransfer,
)
from .tests_stock_count_drafts import StockCountFixtures
from .visit_cost_report import material_visit_costs


class StockTransferFixtures(StockCountFixtures):
    root = "/api/stock-transfers/"

    def dispatch(self, *, api=None, key=None, **changes):
        data = {"business": self.business.pk, "branch": self.branch.pk, "destination": self.other_branch.pk,
                "receipt": self.receipt.pk, "revision": self.receipt.pk, "quantity": "3", "reason": "Supply branch"}
        return (api or self.api).post(self.root, data | changes, format="json", HTTP_IDEMPOTENCY_KEY=key or uuid4().hex)

    def receive(self, transfer, *, api=None, key=None, **changes):
        data = {"business": self.business.pk, "branch": self.other_branch.pk, "physically_confirmed": True}
        return (api or self.api).post(f"{self.root}{transfer}/receive/", data | changes, format="json",
                                      HTTP_IDEMPOTENCY_KEY=key or uuid4().hex)

    def history(self, branch, **filters):
        return self.api.get(self.root, {"business": self.business.pk, "branch": branch.pk} | filters)

    def balance(self, branch):
        return stock.material_rows(self.business, branch).get(pk=self.material.pk).balance


@override_settings(DENTAL_FINANCIAL_EVENTS_ENABLED=True)
class StockTransferTests(StockTransferFixtures, TestCase):
    def test_external_authority_prevents_local_dispatch_and_receipt(self):
        dispatched = self.dispatch(key="before-external-authority")
        self.assertEqual(dispatched.status_code, 201)
        StockExternalAuthority.objects.create(business=self.business)
        for response in (self.dispatch(key="before-external-authority"), self.dispatch(), self.receive(dispatched.data["id"])):
            self.assertEqual(response.status_code, 409)
            self.assertEqual(response.data["code"], "stock_erp_read_only")
        self.assertEqual(StockMovement.objects.count(), 2)
        self.assertIsNone(StockTransfer.objects.get(pk=dispatched.data["id"]).received_id)

    def test_dispatch_removes_stock_acceptance_restores_lot_and_cost_at_destination(self):
        source = self.api.get(self.root + "lots/", self.scope)
        self.assertEqual(source.status_code, 200, source.data)
        self.assertEqual((source.data["revision"], source.data["items"][0]["receipt"]), (self.receipt.pk, self.receipt.pk))
        self.assertNotIn("unit_cost", source.data["items"][0])
        sent = self.dispatch(key="dispatch-original")
        self.assertEqual(sent.status_code, 201, sent.data)
        self.assertEqual(sent.data["state"], "in_transit")
        self.assertEqual(self.dispatch(key="dispatch-original").data, sent.data)
        self.assertEqual(self.dispatch(key="dispatch-original", quantity="2").status_code, 409)
        self.assertEqual(self.dispatch().status_code, 409)
        self.assertEqual((self.balance(self.branch), self.balance(self.other_branch)), (Decimal(2), None))
        self.assertFalse(stock.available_material_rows(self.business, self.other_branch).exists())
        self.assertEqual(self.history(self.other_branch, state="in_transit").data["items"], [sent.data])
        self.assertEqual(self.receive(sent.data["id"], physically_confirmed=False).status_code, 400)
        self.assertEqual(self.receive(sent.data["id"], branch=self.branch.pk).status_code, 404)
        result = self.receive(sent.data["id"], key="receive-original")
        self.assertEqual(result.status_code, 201, result.data)
        self.assertEqual(result.data["state"], "received")
        self.assertEqual(self.receive(sent.data["id"], key="receive-original").data, result.data)
        self.assertEqual(self.receive(sent.data["id"]).status_code, 200)
        self.assertEqual(self.history(self.other_branch, state="in_transit").data["items"], [])
        self.assertEqual(self.history(self.branch, state="received").data["items"], [result.data])
        self.assertEqual((self.balance(self.branch), self.balance(self.other_branch)), (Decimal(2), Decimal(3)))
        receipt = StockReceiptDetails.objects.get(movement_id=result.data["received_movement"])
        self.assertEqual((receipt.lot_code, receipt.unit_cost, receipt.currency), ("=COUNT-LOT", Decimal("12.50"), "KZT"))

        visit = Appointment.objects.create(business=self.business, branch=self.other_branch,
            client=self.visit.client, service=self.visit.service, resource=self.visit.resource,
            start_at=self.visit.start_at + timedelta(minutes=1), end_at=self.visit.end_at + timedelta(minutes=1), status="completed")
        used = stock.post_movements(actor=self.owner, business=self.business, branch=self.other_branch,
            kind=StockMovement.Kinds.CONSUMPTION, appointment_id=visit.pk,
            lines=[{"material": self.material.pk, "quantity": Decimal(2), "revision": receipt.movement_id}]).resource
        self.assertEqual(used.lot_allocations.get().receipt, receipt)
        day = stock_transfers._day(self.business)
        report = material_visit_costs(self.business, start=day, end=day, branch=self.other_branch.pk, visit=visit.pk, status=None)
        self.assertEqual(report["rows"][0]["status"], "known")
        self.assertEqual(Decimal(report["rows"][0]["parts"][0]["cost"]), Decimal("25"))
        self.assertFalse(Payment.objects.exists())
        self.assertFalse(FinancialEvent.objects.exists())

    def test_unknown_price_and_expiration_in_transit_remain_visible_without_becoming_usable(self):
        day = stock_transfers._day(self.business)
        loose = stock.post_movements(actor=self.owner, business=self.business, branch=self.branch,
            kind=StockMovement.Kinds.RECEIPT, lines=[{"material": self.material.pk, "quantity": Decimal(2),
                "revision": self.receipt.pk, "receipt_details": {"lot_code": "SHORT", "expires_on": day - timedelta(days=1)}}]).resource
        payload = {"receipt": loose.pk, "revision": loose.pk, "quantity": "2"}
        self.assertEqual(self.dispatch(**payload).status_code, 409)
        with patch("apps.procurement.stock_transfers._day", return_value=day - timedelta(days=1)):
            sent = self.dispatch(**payload)
        self.assertEqual(sent.status_code, 201, sent.data)
        received = self.receive(sent.data["id"])
        self.assertEqual(received.status_code, 201, received.data)
        details = StockReceiptDetails.objects.get(movement_id=received.data["received_movement"])
        self.assertEqual((details.lot_code, details.expires_on, details.unit_cost), ("SHORT", day - timedelta(days=1), None))
        self.assertEqual(self.balance(self.other_branch), Decimal(2))
        self.assertFalse(stock.available_material_rows(self.business, self.other_branch).exists())
        scope = {"business": self.business.pk, "branch": self.other_branch.pk, "state": "expired"}
        report = self.api.get("/api/stock/expiry/", scope)
        self.assertEqual([(row["lot_code"], row["state"]) for row in report.data["items"]], [("SHORT", "expired")])
        self.assertEqual(report.data["items"][0]["supplier_status"], "not_applicable")
        self.assertEqual(report.data["quality"]["fields"]["supplier"], {"known": 0, "applicable": 0})
        self.assertEqual(self.api.get("/api/stock/expiry/", scope | {"supplier": "missing"}).data["items"], [])

    def test_partial_receipts_preserve_stock_price_and_progress(self):
        sent = self.dispatch()
        self.assertEqual(sent.status_code, 201, sent.data)
        transfer = sent.data["id"]
        self.assertEqual(self.receive(transfer, quantity="1").status_code, 400)
        self.assertEqual(self.receive(transfer, quantity="4", expected_received="0").status_code, 400)
        self.assertEqual(self.receive(transfer, quantity="0.5", expected_received="0").status_code, 400)
        first = {"quantity": "1", "expected_received": "0"}
        with patch("apps.procurement.stock_transfers.partial_receipts_available", return_value=False):
            self.assertFalse(self.history(self.branch).data["partial_receipts_available"])
            self.assertEqual(self.receive(transfer, **first).status_code, 409)
        partial = self.receive(transfer, key="partial-first", **first)
        self.assertEqual(partial.status_code, 201, partial.data)
        self.assertEqual((partial.data["state"], Decimal(partial.data["received_quantity"]),
                          Decimal(partial.data["in_transit_quantity"])), ("in_transit", 1, 2))
        self.assertEqual((self.balance(self.branch), self.balance(self.other_branch)), (2, 1))
        self.assertEqual(self.history(self.branch, state="in_transit").data["items"], [partial.data])
        self.assertEqual(self.history(self.other_branch, state="received").data["items"], [])
        self.assertEqual(self.receive(transfer, **first).status_code, 409)
        self.assertEqual(self.receive(transfer, key="partial-first", **(first | {"quantity": "2"})).status_code, 409)

        previous_count = StockMovement.objects.count()
        self.api.raise_request_exception = False
        with patch("apps.procurement.stock_transfers.write_actor_audit_log", side_effect=RuntimeError("Audit unavailable")):
            self.assertEqual(self.receive(transfer, key="rest").status_code, 500)
        self.assertEqual(StockMovement.objects.count(), previous_count)
        self.assertEqual(self.history(self.branch).data["items"], [partial.data])

        completed = self.receive(transfer, key="rest")
        self.assertEqual(completed.status_code, 201, completed.data)
        self.assertEqual((completed.data["state"], Decimal(completed.data["received_quantity"]),
                          Decimal(completed.data["in_transit_quantity"])), ("received", 3, 0))
        self.assertEqual(self.receive(transfer, key="partial-first", **first).data, completed.data)
        self.assertEqual(self.receive(transfer, quantity="1", expected_received="3").status_code, 409)
        self.assertEqual(self.history(self.other_branch, state="in_transit").data["items"], [])
        self.assertEqual((self.balance(self.branch), self.balance(self.other_branch)), (2, 3))
        parts = StockReceiptDetails.objects.filter(movement__kind=StockMovement.Kinds.TRANSFER_IN).order_by("movement_id")
        self.assertEqual([(row.movement.quantity - row.movement.previous, row.lot_code, row.expires_on,
                           row.unit_cost, row.currency) for row in parts], [
            (1, "=COUNT-LOT", self.receipt.receipt_details.expires_on, Decimal("12.50"), "KZT"),
            (2, "=COUNT-LOT", self.receipt.receipt_details.expires_on, Decimal("12.50"), "KZT"),
        ])
        self.assertEqual(StockTransfer.objects.get(pk=transfer).receipt_parts.get().movement_id, parts[0].movement_id)
        self.assertFalse(Payment.objects.exists())
        self.assertFalse(FinancialEvent.objects.exists())

    def test_wrong_branch_revoked_access_invalid_numbers_and_audit_rollback(self):
        foreign = Branch.objects.create(business=self.other_business, name="Other business")
        self.assertEqual(self.dispatch(destination=foreign.pk).status_code, 404)
        self.assertEqual(self.dispatch(destination=self.branch.pk).status_code, 400)
        self.assertEqual(self.dispatch(quantity="0.1").status_code, 400)
        self.assertEqual(self.dispatch(quantity="6").status_code, 409)
        self.api.raise_request_exception = False
        key = "dispatch-audit-rollback"
        with patch("apps.procurement.stock_transfers.write_actor_audit_log", side_effect=RuntimeError("Audit unavailable")):
            self.assertEqual(self.dispatch(key=key).status_code, 500)
        self.assertFalse(StockTransfer.objects.exists())
        self.assertFalse(StockLotAllocation.objects.exists())
        self.assertEqual(self.balance(self.branch), Decimal(5))
        sent = self.dispatch(key=key)
        self.assertEqual(sent.status_code, 201, sent.data)
        with patch("apps.procurement.stock_transfers.write_actor_audit_log", side_effect=RuntimeError("Audit unavailable")):
            self.assertEqual(self.receive(sent.data["id"], key="retry-receipt").status_code, 500)
        self.assertIsNone(self.balance(self.other_branch))
        self.assertIsNone(StockTransfer.objects.get().received)
        self.assertEqual(self.receive(sent.data["id"], key="retry-receipt").status_code, 201)

        member = BusinessMember.objects.create(business=self.business, user=self.foreign, role="manager",
            crm_access={"clinic_services": {"view": "business", "update": "business"}})
        grant = BranchAccess.objects.create(member=member)
        grant.branches.add(self.branch, self.other_branch)
        self.api.force_authenticate(self.foreign)
        self.assertEqual(len(self.history(self.branch).data["items"]), 1)
        grant.branches.remove(self.branch)
        self.assertEqual(self.history(self.other_branch).data["items"], [])
        self.assertEqual(self.receive(sent.data["id"], key="retry-receipt").status_code, 404)
        self.assertEqual(AuditLog.objects.filter(business=self.business, metadata__kind__startswith="stock_transfer").count(), 2)

    def test_transfer_suggestions_use_own_limits_eligible_lots_and_visible_inbound(self):
        StockMaterialLotRequirement.objects.create(material=self.material)
        day = stock_transfers._day(self.business)

        def receive_stock(branch, quantity, revision, **details):
            return stock.post_movements(actor=self.owner, business=self.business, branch=branch,
                kind=StockMovement.Kinds.RECEIPT,
                lines=[{"material": self.material.pk, "quantity": Decimal(quantity), "revision": revision,
                        "receipt_details": details}]).resource

        eligible = receive_stock(self.branch, 3, self.receipt.pk, lot_code="EARLIER", expires_on=day + timedelta(days=5))
        expired = receive_stock(self.branch, 10, eligible.pk, lot_code="EXPIRED", expires_on=day - timedelta(days=1))
        last = receive_stock(self.branch, 10, expired.pk, expires_on=day + timedelta(days=2))
        receive_stock(self.other_branch, 1, 0, lot_code="DESTINATION")
        url = self.root + "suggestions/"
        scope = self.scope | {"branch": self.other_branch.pk}
        self.assertIsNone(self.api.get(url, scope).data["shortage"])
        StockMaterialBranchLimits.objects.create(material=self.material, branch=self.other_branch, minimum=4)
        StockMaterialBranchLimits.objects.create(material=self.material, branch=self.branch, maximum=6)
        self.assertEqual(self.api.get(url, scope).status_code, 200)
        models = (StockMovement, StockTransfer, AuditLog, Payment, FinancialEvent)
        before = {model: model.objects.count() for model in models}
        response = self.api.get(url, scope)
        self.assertEqual(response["Cache-Control"], "private, no-store")
        self.assertEqual(Decimal(response.data["shortage"]), 3)
        lot, = response.data["items"]
        self.assertEqual((lot["origin"], lot["lot"], lot["lot_code"], Decimal(lot["quantity"]), lot["revision"]),
                         (self.branch.pk, eligible.pk, "EARLIER", 2, last.pk))
        self.assertTrue({"unit_cost", "currency", "supplier"}.isdisjoint(lot))
        self.assertEqual(self.api.get(url, scope).data, response.data)
        self.assertEqual({model: model.objects.count() for model in models}, before)

        sent = self.dispatch(receipt=lot["lot"], revision=lot["revision"], quantity=lot["quantity"])
        self.assertEqual(sent.status_code, 201, sent.data)
        waiting = self.api.get(url, scope).data
        self.assertEqual((Decimal(waiting["in_transit"]), Decimal(waiting["shortage"]), waiting["items"]), (2, 1, []))
        partial = self.receive(sent.data["id"], quantity="1", expected_received="0")
        self.assertEqual(partial.status_code, 201, partial.data)
        progress = self.api.get(url, scope).data
        self.assertEqual((Decimal(progress["in_transit"]), Decimal(progress["shortage"])), (1, 1))

        self.api.force_authenticate(self.foreign)
        self.assertEqual(self.api.get(url, scope).status_code, 404)
        reader = BusinessMember.objects.create(business=self.business, user=self.foreign, role="manager",
            crm_access={"clinic_services": {"view": "business", "update": "business"}})
        grant = BranchAccess.objects.create(member=reader)
        grant.branches.add(self.other_branch)
        limited = self.api.get(url, scope)
        self.assertEqual(limited.status_code, 200, limited.data)
        self.assertEqual((Decimal(limited.data["in_transit"]), limited.data["items"]), (0, []))
        self.assertEqual(self.api.get(url, self.scope).status_code, 404)
        self.assertEqual(self.api.get(self.root + "lots/", self.scope).status_code, 404)
        reader.crm_access = {"clinic_services": {"view": "business"}}
        reader.save(update_fields=["crm_access"])
        self.assertEqual(self.api.get(url, scope).status_code, 403)
        self.api.force_authenticate(self.owner)
        StockExternalAuthority.objects.create(business=self.business)
        self.assertEqual(self.api.get(url, scope).status_code, 409)
        self.assertFalse(FinancialEvent.objects.exists())
        self.assertFalse(Payment.objects.exists())

    def test_history_links_transfer_parts_and_legacy_receipts_with_current_branch_access(self):
        StockMaterialLotRequirement.objects.create(material=self.material)
        sent = self.dispatch().data
        transfer = sent["id"]
        self.assertEqual(self.receive(transfer, quantity="1", expected_received="0").status_code, 201)
        self.assertEqual(self.receive(transfer, quantity="2", expected_received="1").status_code, 201)
        record = StockTransfer.objects.get(pk=transfer)
        first, second = record.receipt_parts.get().movement_id, record.received_id
        third_branch = Branch.objects.create(business=self.business, name="Third")
        forwarded = self.dispatch(branch=self.other_branch.pk, destination=third_branch.pk,
                                  receipt=second, revision=second, quantity="1").data
        # The original complete-receipt contract uses the legacy received_movement link.
        forwarded_result = self.receive(forwarded["id"], branch=third_branch.pk)
        self.assertEqual(forwarded_result.status_code, 201, forwarded_result.data)
        forwarded_receipt = forwarded_result.data["received_movement"]
        self.assertFalse(StockTransfer.objects.get(pk=forwarded["id"]).receipt_parts.exists())
        visit = Appointment.objects.create(business=self.business, branch=self.other_branch,
            client=self.visit.client, service=self.visit.service, resource=self.visit.resource,
            start_at=self.visit.start_at, end_at=self.visit.end_at, status="completed")
        issued = stock.post_movements(actor=self.owner, business=self.business, branch=self.other_branch,
            kind=StockMovement.Kinds.CONSUMPTION, appointment_id=visit.pk,
            lines=[{"material": self.material.pk, "quantity": Decimal(1),
                    "revision": forwarded["dispatched_movement"], "confirmed_receipt": first}]).resource
        other_source = stock.post_movements(actor=self.owner, business=self.business, branch=self.branch,
            kind=StockMovement.Kinds.RECEIPT, lines=[{"material": self.material.pk, "quantity": Decimal(1),
                "revision": sent["dispatched_movement"], "receipt_details": {"lot_code": "=COUNT-LOT"}}]).resource
        path = f"/api/stock/{self.material.pk}/history/"
        history_scope = {"business": self.business.pk, "branch": self.branch.pk}

        def movements(branch, **params):
            response = self.api.get(path, history_scope | {"branch": branch.pk} | params)
            self.assertEqual(response.status_code, 200, response.data)
            self.assertEqual(response["Cache-Control"], "private, no-store")
            return response.data["items"]

        before = {model: model.objects.count() for model in (StockMovement, AuditLog, Payment, FinancialEvent)}
        expected = {"branch": self.branch.pk, "receipt": self.receipt.pk}
        used, arrival = movements(self.other_branch, receipt=first)
        self.assertEqual((used["id"], arrival["id"]), (issued.pk, first))
        self.assertEqual(used["lot_allocations"][0]["receipt_id"], first)
        self.assertNotIn("appointment", used)
        self.assertEqual(arrival["transfer_origin"], expected)
        self.assertEqual(movements(self.other_branch, movement=second)[0]["transfer_origin"], expected)
        self.assertEqual(movements(third_branch, movement=forwarded_receipt)[0]["transfer_origin"],
                         {"branch": self.other_branch.pk, "receipt": second})
        origin, = movements(self.branch, receipt=self.receipt.pk, movement=self.receipt.pk)
        self.assertEqual(origin["id"], self.receipt.pk)
        self.assertNotEqual(origin["id"], other_source.pk)
        self.assertNotIn("transfer_origin", origin)
        with patch("apps.procurement.stock_transfers.partial_receipts_available", return_value=False):
            self.assertNotIn("transfer_origin", movements(self.other_branch, movement=first)[0])
            self.assertIn("transfer_origin", movements(third_branch, movement=forwarded_receipt)[0])

        self.api.force_authenticate(self.foreign)
        self.assertEqual(self.api.get(path, history_scope | {"branch": self.other_branch.pk}).status_code, 404)
        reader = BusinessMember.objects.create(business=self.business, user=self.foreign, role="specialist",
            crm_access={"clinic_services": {"view": "business"}})
        grant = BranchAccess.objects.create(member=reader)
        grant.branches.add(self.branch, self.other_branch)
        self.assertEqual(movements(self.other_branch, movement=first)[0]["transfer_origin"], expected)
        self.assertNotIn("unit_cost", movements(self.branch, movement=self.receipt.pk)[0]["receipt_details"])
        grant.branches.remove(self.branch)
        self.assertNotIn("transfer_origin", movements(self.other_branch, movement=first)[0])
        self.assertEqual(self.api.get(path, history_scope | {"movement": self.receipt.pk}).status_code, 404)
        grant.branches.add(self.branch)
        Branch.objects.filter(pk=self.branch.pk).update(is_active=False)
        self.assertNotIn("transfer_origin", movements(self.other_branch, movement=first)[0])
        self.assertEqual({model: model.objects.count() for model in before}, before)


@skipUnless(connection.vendor == "postgresql", "Requires PostgreSQL row locking")
@override_settings(DENTAL_FINANCIAL_EVENTS_ENABLED=True)
class ConcurrentStockTransferTests(StockTransferFixtures, TransactionTestCase):
    def run_pair(self, operation):
        ready = Barrier(2, timeout=12)

        def send(key):
            close_old_connections()
            try:
                api = APIClient()
                api.force_authenticate(self.owner)
                ready.wait()
                return operation(api=api, key=key).status_code
            finally:
                connections.close_all()

        with ThreadPoolExecutor(max_workers=2) as pool:
            return sorted(pool.map(send, (uuid4().hex, uuid4().hex)))

    def test_parallel_commands_neither_overdraw_source_nor_receive_twice(self):
        self.assertEqual(self.run_pair(self.dispatch), [201, 409])
        transfer = StockTransfer.objects.get()
        self.assertEqual(self.run_pair(lambda **options: self.receive(transfer.pk, **options)), [200, 201])
        self.assertEqual((self.balance(self.branch), self.balance(self.other_branch)), (Decimal(2), Decimal(3)))
        self.assertEqual(StockMovement.objects.filter(kind=StockMovement.Kinds.TRANSFER_IN).count(), 1)

    def test_parallel_parts_from_the_same_progress_only_accept_one(self):
        transfer = self.dispatch().data["id"]
        self.assertEqual(self.run_pair(lambda **options: self.receive(
            transfer, quantity="1", expected_received="0", **options,
        )), [201, 409])
        self.assertEqual(self.balance(self.other_branch), Decimal(1))
        self.assertEqual(self.run_pair(lambda **options: self.receive(
            transfer, quantity="2", expected_received="1", **options,
        )), [201, 409])
        self.assertEqual(self.balance(self.other_branch), Decimal(3))
        self.assertEqual(StockMovement.objects.filter(kind=StockMovement.Kinds.TRANSFER_IN).count(), 2)
