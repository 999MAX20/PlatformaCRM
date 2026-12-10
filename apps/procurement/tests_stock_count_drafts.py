import csv
from concurrent.futures import ThreadPoolExecutor
from decimal import Decimal
from io import StringIO
from threading import Barrier
from unittest import skipUnless
from unittest.mock import patch

from django.db import close_old_connections, connection, connections
from django.test import TestCase, TransactionTestCase, override_settings
from rest_framework.test import APIClient

from apps.businesses.models import BusinessMember
from apps.core.models import AuditLog
from apps.payments.models import FinancialEvent, Payment

from . import stock, tests_stock
from .stock_count_models import StockCountDraft, StockCountObservation
from .stock_models import StockMovement


class StockCountFixtures:
    root = "/api/stock-count-drafts/"

    def setUp(self):
        tests_stock.InternalStockTests.setUpTestData.__func__(type(self))
        self.owner.full_name = "Inventory Owner"
        self.owner.save(update_fields=["full_name"])
        self.api = APIClient()
        self.api.force_authenticate(self.owner)
        self.material = stock.add_material(actor=self.owner, business=self.business, branch=self.branch,
            fields={"name": "Inventory material", "sku": "", "barcode": "", "category": "", "unit": "piece"}).resource
        self.receipt = stock.post_movements(actor=self.owner, business=self.business, branch=self.branch,
            kind=StockMovement.Kinds.RECEIPT, lines=[{"material": self.material.pk, "quantity": Decimal(5),
                "revision": 0, "receipt_details": {"lot_code": "=COUNT-LOT", "unit_cost": Decimal("12.50")}}]).resource
        self.scope = {"business": self.business.pk, "branch": self.branch.pk, "material": self.material.pk}

    def create(self, key, **kwargs):
        return self.api.post(self.root, self.scope | {"lot": self.receipt.receipt_details.pk} | kwargs,
                             format="json", HTTP_IDEMPOTENCY_KEY=key)

    def observe(self, draft_id, key, **kwargs):
        return self.api.post(f"{self.root}{draft_id}/observations/",
            self.scope | {"expected_revision": 0, "quantity": "4", "note": "=Physical count"} | kwargs,
            format="json", HTTP_IDEMPOTENCY_KEY=key)


@override_settings(DENTAL_FINANCIAL_EVENTS_ENABLED=True)
class StockCountDraftTests(StockCountFixtures, TestCase):
    def test_review_shows_latest_discrepancies_before_paging_and_requires_stock_view(self):
        sku = self.material.pk
        deficit = self.create("deficit").data["id"]
        self.assertEqual(self.observe(deficit, "seen-deficit", quantity="4").status_code, 201)
        corrected = self.create("count-again").data["id"]
        self.assertEqual(self.observe(corrected, "seen-first", quantity="2").status_code, 201)
        self.assertEqual(self.observe(corrected, "seen-second", expected_revision=1, quantity="5").status_code, 201)

        material = stock.add_material(actor=self.owner, business=self.business, branch=self.branch,
            fields={"name": "Another material", "sku": "SECOND", "barcode": "", "category": "", "unit": "piece"}).resource
        receipt = stock.post_movements(actor=self.owner, business=self.business, branch=self.branch,
            kind=StockMovement.Kinds.RECEIPT, lines=[{"material": material.pk, "quantity": Decimal(2), "revision": 0,
                "receipt_details": {"lot_code": "SECOND"}}]).resource
        surplus = self.create("surplus", material=material.pk, lot=receipt.receipt_details.pk).data["id"]
        self.assertEqual(self.observe(surplus, "seen-surplus", material=material.pk, quantity="3").status_code, 201)
        newer = stock.post_movements(actor=self.owner, business=self.business, branch=self.branch,
            kind=StockMovement.Kinds.RECEIPT, lines=[{"material": sku, "quantity": Decimal(1), "revision": self.receipt.pk}]).resource
        other_branch = stock.post_movements(actor=self.owner, business=self.business, branch=self.other_branch,
            kind=StockMovement.Kinds.RECEIPT, lines=[{"material": sku, "quantity": Decimal(2), "revision": 0,
                "receipt_details": {"lot_code": "OTHER-BRANCH"}}]).resource
        other = self.create("other-branch", branch=self.other_branch.pk, lot=other_branch.receipt_details.pk).data["id"]
        self.assertEqual(self.observe(other, "other-observed", branch=self.other_branch.pk, quantity="1").status_code, 201)
        StockCountDraft.objects.bulk_create([
            StockCountDraft(receipt=self.receipt.receipt_details, snapshot_movement=newer,
                            snapshot_quantity=Decimal(5), created_by=self.owner)
            for _ in range(51)
        ])

        path = self.root + "review/"
        review_scope = {"business": self.business.pk, "branch": self.branch.pk}
        models = (StockMovement, AuditLog, Payment, FinancialEvent, StockCountObservation)
        before = {model: model.objects.count() for model in models}
        review = self.api.get(path, review_scope)
        self.assertEqual(review.status_code, 200, review.data)
        self.assertEqual(review["Cache-Control"], "private, no-store")
        items = review.data["items"]
        self.assertEqual([(row["id"], row["material"]["id"], Decimal(row["difference"]), row["movement_changed"])
                          for row in items], [(surplus, material.pk, 1, False), (deficit, sku, -1, True)])
        self.assertEqual(self.api.get(path, review_scope | {"before": surplus}).data["items"], items[1:])
        self.assertEqual([row["id"] for row in self.api.get(path, review_scope | {
            "branch": self.other_branch.pk,
        }).data["items"]], [other])
        details = self.api.get(f"{self.root}{deficit}/", self.scope).data
        self.assertEqual(Decimal(details["observations"][0]["difference"]), Decimal(items[1]["difference"]))
        self.assertTrue({"actor", "note", "created_by", "current_quantity", "snapshot_quantity",
                         "observed_quantity", "unit_cost"}.isdisjoint(items[1]))
        self.assertEqual({model: model.objects.count() for model in models}, before)

        self.api.force_authenticate(self.foreign)
        self.assertEqual(self.api.get(path, review_scope).status_code, 404)
        reader = BusinessMember.objects.get(business=self.business, user=self.doctor)
        reader.crm_access = {"clinic_services": {"view": "none", "update": "business"}}
        reader.save(update_fields=["crm_access"])
        self.api.force_authenticate(self.doctor)
        self.assertEqual(self.api.get(path, review_scope).status_code, 403)
        self.assertEqual(self.api.get(f"{self.root}{deficit}/", self.scope).status_code, 403)
        reader.crm_access = {"clinic_services": {"view": "business", "update": "none"}}
        reader.save(update_fields=["crm_access"])
        self.assertEqual(self.api.get(path, review_scope).data["items"], items)
        self.assertEqual(self.api.get(path, review_scope | {"branch": self.other_branch.pk}).status_code, 404)

    def test_a_later_issue_marks_the_snapshot_stale_and_retains_observation_and_author(self):
        available = self.api.get(self.root + "lots/", self.scope)
        self.assertEqual(available.status_code, 200, available.data)
        self.assertEqual(available.data["items"][0]["receipt"], self.receipt.pk)
        self.assertNotIn("unit_cost", available.data["items"][0])
        draft = self.create("unique-snapshot")
        self.assertEqual(draft.status_code, 201, draft.data)
        self.assertEqual(self.create("unique-snapshot").data, draft.data)
        self.assertEqual(StockCountDraft.objects.count(), 1)
        observed = self.observe(draft.data["id"], "unique-observation")
        self.assertEqual(observed.status_code, 201, observed.data)
        self.assertEqual(self.observe(draft.data["id"], "unique-observation").data, observed.data)
        self.assertEqual(StockMovement.objects.filter(material=self.material).count(), 1)
        path = f"{self.root}{draft.data['id']}/"
        before = self.api.get(path, self.scope).data
        self.assertFalse(before["movement_changed"])
        self.assertFalse(before["lot_changed"])
        self.assertEqual(Decimal(before["snapshot_quantity"]), Decimal(5))
        self.assertEqual(Decimal(before["observations"][0]["quantity"]), Decimal(4))
        self.assertEqual(Decimal(before["observations"][0]["difference"]), Decimal(-1))
        self.assertEqual(before["observations"][0]["created_by"], "Inventory Owner")

        issue = stock.post_movements(actor=self.owner, business=self.business, branch=self.branch,
            kind=StockMovement.Kinds.CONSUMPTION, appointment_id=self.visit.pk,
            lines=[{"material": self.material.pk, "quantity": Decimal(2), "revision": self.receipt.pk}]).resource
        later = self.api.get(path, self.scope).data
        self.assertEqual(later["current_movement"], issue.pk)
        self.assertTrue(later["movement_changed"])
        self.assertTrue(later["lot_changed"])
        self.assertEqual(Decimal(later["current_quantity"]), Decimal(3))
        self.assertEqual(before["observations"], later["observations"])
        self.assertEqual(before["snapshot_quantity"], later["snapshot_quantity"])
        self.assertEqual(self.api.get(path + "export/", self.scope | {
            "export_revision": before["export_revision"],
        }).status_code, 409)
        export = self.api.get(path + "export/", self.scope | {"export_revision": later["export_revision"]})
        self.assertEqual(export.status_code, 200)
        rows = list(csv.DictReader(StringIO(export.content.decode("utf-8"))))
        self.assertEqual([row["type"] for row in rows], ["snapshot", "current", "observation"])
        self.assertEqual([Decimal(row["quantity"]) for row in rows], [Decimal(5), Decimal(3), Decimal(4)])
        self.assertEqual(rows[0]["lot"], "'=COUNT-LOT")
        self.assertEqual(rows[2]["note"], "'=Physical count")
        self.assertEqual(StockCountObservation.objects.filter(draft_id=draft.data["id"]).count(), 1)
        self.assertEqual(AuditLog.objects.filter(business=self.business, metadata__kind="stock_count_observation").count(), 1)
        self.assertFalse(FinancialEvent.objects.filter(business=self.business).exists())
        self.assertFalse(Payment.objects.filter(business=self.business).exists())

    def test_branch_material_scope_and_current_stock_permissions_apply_to_every_entry_point(self):
        self.assertEqual(self.create("forged-branch", branch=self.other_branch.pk).status_code, 404)
        created = self.create("valid-snapshot")
        self.assertEqual(created.status_code, 201, created.data)
        draft = created.data["id"]
        path = f"{self.root}{draft}/"
        self.assertEqual(self.api.get(path, self.scope | {"branch": self.other_branch.pk}).status_code, 404)
        self.assertEqual(self.observe(draft, "fractional", quantity="0.01").status_code, 400)
        self.assertEqual(self.observe(draft, "excess", expected_revision=1).status_code, 409)
        self.api.force_authenticate(self.foreign)
        self.assertEqual(self.api.get(path, self.scope).status_code, 404)
        self.api.force_authenticate(self.doctor)
        self.assertEqual(self.api.get(path, self.scope).status_code, 403)
        member = BusinessMember.objects.get(business=self.business, user=self.doctor)
        member.crm_access = member.crm_access | {"clinic_services": {"view": "business"}}
        member.save(update_fields=["crm_access"])
        self.assertEqual(self.api.get(path, self.scope).status_code, 200)
        self.assertEqual(self.api.get(path, self.scope | {"branch": self.other_branch.pk}).status_code, 404)
        self.assertEqual(self.observe(draft, "read-only-observer").status_code, 403)
        self.assertEqual(self.api.get(self.root + "lots/", self.scope).status_code, 403)

    def test_audit_rollback_and_missing_schema_do_not_change_stock(self):
        with patch("apps.procurement.stock_counts.available", return_value=False):
            self.assertEqual(self.api.get(self.root, self.scope).data["state"], "setup_required")
            self.assertEqual(self.create("setup-needed").status_code, 409)
        with patch("apps.procurement.stock_counts.write_actor_audit_log", side_effect=RuntimeError("Audit unavailable")):
            self.assertEqual(self.create("retry-snapshot").status_code, 500)
        self.assertFalse(StockCountDraft.objects.exists())
        draft = self.create("retry-snapshot")
        self.assertEqual(draft.status_code, 201, draft.data)
        with patch("apps.procurement.stock_counts.write_actor_audit_log", side_effect=RuntimeError("Audit unavailable")):
            self.assertEqual(self.observe(draft.data["id"], "retry-observation").status_code, 500)
        self.assertFalse(StockCountObservation.objects.exists())
        self.assertEqual(self.observe(draft.data["id"], "retry-observation").status_code, 201)
        self.assertEqual(StockMovement.objects.get(material=self.material).quantity, Decimal(5))


@skipUnless(connection.vendor == "postgresql", "Row locking requires PostgreSQL")
@override_settings(DENTAL_FINANCIAL_EVENTS_ENABLED=True)
class StockCountDraftConcurrencyTests(StockCountFixtures, TransactionTestCase):
    def test_competing_observations_from_one_version_do_not_overwrite_history(self):
        created = self.create("concurrent-snapshot")
        self.assertEqual(created.status_code, 201, created.data)
        draft = created.data["id"]
        barrier = Barrier(2, timeout=10)

        def submit(key):
            close_old_connections()
            try:
                api = APIClient()
                api.force_authenticate(self.owner)
                barrier.wait()
                return api.post(f"{self.root}{draft}/observations/",
                    self.scope | {"expected_revision": 0, "quantity": "4", "note": ""},
                    format="json", HTTP_IDEMPOTENCY_KEY=key).status_code
            finally:
                connections.close_all()

        with ThreadPoolExecutor(max_workers=2) as pool:
            self.assertCountEqual(pool.map(submit, ("candidate-one", "candidate-two")), [201, 409])
        self.assertEqual(StockCountObservation.objects.filter(draft_id=draft).count(), 1)
        self.assertEqual(StockMovement.objects.get(material=self.material).quantity, Decimal(5))
