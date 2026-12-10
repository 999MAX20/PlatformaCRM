import csv
import json
from concurrent.futures import ThreadPoolExecutor
from decimal import Decimal
from io import StringIO
from threading import Barrier
from unittest import skipUnless
from unittest.mock import patch
from uuid import uuid4

from django.db import close_old_connections, connection, connections
from django.test import TestCase, TransactionTestCase, override_settings
from rest_framework.test import APIClient

from apps.branches.models import BranchAccess
from apps.businesses.models import BusinessMember
from apps.core.domain_errors import InvalidTransition
from apps.core.logging import JsonLogFormatter
from apps.payments.models import FinancialEvent, Payment

from . import stock
from .stock_models import StockExternalAuthority, StockMovement, StockReceiptDetails, StockReceiptSupplier
from .stock_receipt_preview_models import StockReceiptPostingLine
from .tests_stock_receipt_preview import ReceiptPreviewFixtures


class ReceiptPostingFixtures(ReceiptPreviewFixtures):
    def confirm(self, document, report, lines, *, api=None, key=None, **details):
        return (api or self.api).post(self.endpoint + "post/", self.scope | {
            "csv": document, "lines": lines, "token": report["posting_token"],
        } | details, format="json", HTTP_IDEMPOTENCY_KEY=key or uuid4().hex)


@override_settings(DENTAL_FINANCIAL_EVENTS_ENABLED=True)
class StockReceiptPostingTests(ReceiptPostingFixtures, TestCase):
    def test_posting_telemetry_counts_only_committed_new_lines(self):
        document = self.file(("1", "LOCAL", "piece", "3", "PRIVATE-POST-LOT", "", "12.3456"),
                             ("2", "LOCAL", "piece", "2", "SECOND", "", ""))
        report = self.preview(document).data
        with (self.assertLogs("zani.stock_receipt_posting", level="INFO") as capture,
              self.captureOnCommitCallbacks(execute=True)):
            posted = self.confirm(document, report, [2, 3], key="PRIVATE-POST-IDEMPOTENCY")
            self.assertEqual(posted.status_code, 201, posted.data)
            replay = self.confirm(document, report, [3, 2], key="PRIVATE-POST-IDEMPOTENCY")
            self.assertEqual(replay.status_code, 201)
            self.assertEqual(replay.data["movements"], posted.data["movements"])
            self.assertEqual(self.confirm(document, report, [2]).status_code, 409)

        formatted = [JsonLogFormatter().format(record) for record in capture.records]
        events = [json.loads(record) for record in formatted]
        self.assertEqual([(event["receipt_post_result"], event["receipt_new_lines"]) for event in events],
                         [("posted", 2), ("replayed", 0)])
        self.assertTrue(all(event["receipt_file_format"] == "csv" and event["status_code"] == 201 and event["duration_ms"] >= 0
                            for event in events))
        for private in (self.scope["supplier"], self.scope["document_number"], "PRIVATE-POST-LOT", "12.3456",
                        "PRIVATE-POST-IDEMPOTENCY", report["posting_token"]):
            self.assertNotIn(private, "\n".join(formatted))
        self.assertEqual(StockMovement.objects.count(), 2)
        self.assertFalse(FinancialEvent.objects.exists())
        self.assertFalse(Payment.objects.exists())

    def test_external_authority_keeps_receipt_lines_as_versioned_export_only(self):
        document = self.file(("1", "LOCAL", "piece", "3", "HISTORICAL", "", ""),
                             ("2", "LOCAL", "piece", "2", "ERP-DRAFT", "", ""))
        original = self.preview(document).data
        accepted = self.confirm(document, original, [2], key="posted-before-erp")
        self.assertEqual(accepted.status_code, 201)
        StockExternalAuthority.objects.create(business=self.business)
        replay = self.confirm(document, original, [2], key="posted-before-erp")
        pending = self.confirm(document, original, [3])
        self.assertEqual([replay.status_code, pending.status_code], [409, 409])
        self.assertEqual(pending.data["code"], "stock_erp_read_only")

        draft = self.preview(document).data
        self.assertTrue(draft["erp_draft"])
        self.assertIsNone(draft["posting_token"])
        self.assertNotEqual(draft["export_revision"], original["export_revision"])
        self.assertEqual(self.preview(document, export_revision=original["export_revision"]).status_code, 409)
        report = self.preview(document, export_revision=draft["export_revision"])
        self.assertEqual(report.status_code, 200)
        rows = list(csv.DictReader(StringIO(report.content.decode("utf-8"))))
        self.assertEqual([(row["quantity"], row["record_status"], row["posted_movement"]) for row in rows], [
            ("3", "crm_historical", str(accepted.data["movements"][0])),
            ("2", "erp_draft", ""),
        ])
        location = {"business": self.business.pk, "branch": self.branch.pk}
        catalog = self.api.get("/api/stock/", location).data
        self.assertEqual(catalog, {"items": [], "next": None, "state": "erp_authoritative"})
        identities = self.api.get("/api/stock/", location | {"purpose": "receipt_match"}).data["items"]
        self.assertTrue(any(row["sku"] == "LOCAL" for row in identities))
        self.assertTrue(all("quantity" not in row for row in identities))
        self.assertEqual(StockMovement.objects.get().quantity, Decimal(3))
        self.assertEqual(StockReceiptPostingLine.objects.count(), 1)
        self.assertFalse(Payment.objects.exists())
        self.assertFalse(FinancialEvent.objects.exists())
        self.api.force_authenticate(self.foreign)
        self.assertEqual(self.preview(document).status_code, 404)

    def test_selected_rows_post_atomically_and_keep_identity_after_new_file_reviews(self):
        lines = (("1", "LOCAL", "piece", "3", "FIRST", "", "12.50"),
                 ("2", "LOCAL", "piece", "2", "SECOND", "", ""),
                 ("3", "UNMATCHED", "piece", "1", "THIRD", "", ""))
        document = self.file(*lines)
        before = self.preview(document).data
        self.assertFalse(StockMovement.objects.exists())
        self.assertFalse(StockReceiptSupplier.objects.exists())
        self.assertEqual(self.confirm(document, before, [2, 4]).status_code, 400)
        self.assertEqual(self.confirm(document, before, [2, 2]).status_code, 400)
        self.assertFalse(StockMovement.objects.exists())
        result = self.confirm(document, before, [3, 2], key="partial-receipt")
        self.assertEqual(result.status_code, 201, result.data)
        self.assertEqual(self.confirm(document, before, [2, 3], key="partial-receipt").data["movements"], result.data["movements"])
        self.assertEqual(self.confirm(document, before, [2]).status_code, 409)
        self.assertEqual(result.data["rows"][2]["state"], "review_required")
        self.assertIsNone(result.data["posting_token"])
        self.assertEqual(StockMovement.objects.filter(branch=self.branch).latest("pk").quantity, Decimal(5))
        receipts = StockReceiptDetails.objects.order_by("movement_id").values_list("lot_code", "unit_cost", "currency")
        self.assertEqual(list(receipts), [("FIRST", Decimal("12.50"), "KZT"), ("SECOND", None, None)])
        self.assertEqual(list(StockReceiptSupplier.objects.order_by("movement_id").values_list("name", flat=True)),
                         [self.scope["supplier"], self.scope["supplier"]])
        self.assertEqual(self.preview(document, export_revision=before["export_revision"]).status_code, 409)
        report = self.preview(document, export_revision=result.data["export_revision"])
        self.assertEqual(report.status_code, 200)
        rows = list(csv.DictReader(StringIO(report.content.decode("utf-8"))))
        self.assertEqual([row["posted_movement"] for row in rows], [*(str(pk) for pk in result.data["movements"]), ""])

        updated = self.file(("1", "LOCAL", "piece", "9", "FIRST", "", "12.50"), lines[1],
                            ("3", "LOCAL", "piece", "1", "THIRD", "", ""))
        current = self.preview(updated).data
        self.assertEqual(current["document"]["version"], 2)
        self.assertEqual(set(current["posted"]), {"1", "2"})
        self.assertEqual([row.get("receipt_reconciliation") for row in current["rows"]], [
            {"received_quantity": "3.000", "received_unit": "piece", "difference": "6.000"},
            {"received_quantity": "2.000", "received_unit": "piece", "difference": "0.000"},
            None,
        ])
        self.assertEqual(self.preview(updated, export_revision=result.data["export_revision"]).status_code, 409)
        exported = self.preview(updated, export_revision=current["export_revision"])
        rows = list(csv.DictReader(StringIO(exported.content.decode("utf-8"))))
        self.assertEqual([(row["quantity"], row["received_quantity"], row["quantity_difference"]) for row in rows],
                         [("9", "3.000", "6.000"), ("2", "2.000", "0.000"), ("1", "", "")])
        prior = self.preview(document).data
        self.assertEqual(prior["rows"][0]["receipt_reconciliation"]["difference"], "0.000")
        self.assertEqual(StockMovement.objects.count(), 2)
        self.assertEqual(self.confirm(updated, current, [2]).status_code, 400)
        confirmed = self.confirm(updated, current, [4])
        self.assertEqual(confirmed.status_code, 201, confirmed.data)
        self.assertEqual(confirmed.data["posted"]["3"]["version"], 2)
        self.assertEqual(StockMovement.objects.filter(branch=self.branch).latest("pk").quantity, Decimal(6))
        self.assertEqual(StockReceiptPostingLine.objects.count(), 3)
        self.assertFalse(FinancialEvent.objects.exists())
        self.assertFalse(Payment.objects.exists())

    def test_receipt_reconciliation_requires_unique_rows_and_matching_material_and_unit(self):
        first = ("1", "LOCAL", "piece", "3", "FIRST", "", "12.50")
        other_material = ("1", "ANOTHER", "piece", "4", "", "", "")
        other_unit = ("1", "LOCAL", "gram", "4", "", "", "")
        self.material("ANOTHER", "Another item")
        document = self.file(first)
        initial = self.preview(document).data
        accepted = self.confirm(document, initial, [2])
        self.assertEqual(accepted.status_code, 201)
        received = {"received_quantity": "3.000", "received_unit": "piece", "difference": None}
        for line in (other_material, other_unit):
            with self.subTest(line=line):
                self.assertEqual(self.preview(self.file(line)).data["rows"][0]["receipt_reconciliation"], received)

        smaller = self.file(("1", "LOCAL", "piece", "2", "", "", ""))
        self.assertEqual(self.preview(smaller).data["rows"][0]["receipt_reconciliation"]["difference"], "-1.000")
        repeated = self.preview(self.file(first, first)).data["rows"]
        self.assertEqual(repeated[0]["receipt_reconciliation"]["received_quantity"], "3.000")
        self.assertIsNone(repeated[1]["receipt_reconciliation"]["received_quantity"])
        conflicts = self.preview(self.file(first, other_material)).data["rows"]
        self.assertTrue(all(row["receipt_reconciliation"]["received_quantity"] is None for row in conflicts))
        self.assertNotIn("receipt_reconciliation", self.preview(document, branch=self.other_branch.pk).data["rows"][0])

        member = BusinessMember.objects.create(business=self.business, user=self.foreign, role="manager",
            crm_access={"clinic_services": {"view": "business", "update": "business"}})
        access = BranchAccess.objects.create(member=member)
        access.branches.add(self.branch)
        self.api.force_authenticate(self.foreign)
        restricted = self.preview(document).data["rows"][0]
        self.assertIsNone(restricted["unit_cost"])
        self.assertEqual(restricted["receipt_reconciliation"]["received_quantity"], "3.000")
        access.branches.clear()
        self.assertEqual(self.preview(document).status_code, 404)
        self.assertEqual(StockMovement.objects.count(), 1)
        self.assertFalse(FinancialEvent.objects.exists())
        self.assertFalse(Payment.objects.exists())

    def test_token_is_bound_to_actor_document_and_branch_and_respects_price_permission(self):
        document = self.file(("1", "LOCAL", "piece", "3", "FIRST", "", "12.50"),
                             ("2", "LOCAL", "piece", "2", "SECOND", "", ""))
        before = self.preview(document).data
        other = self.preview(document, branch=self.other_branch.pk).data
        self.assertEqual(self.confirm(document, before, [3], branch=self.other_branch.pk).status_code, 409)
        self.assertEqual(self.confirm(document, other, [3]).status_code, 409)
        changed = document.replace(",3,", ",4,")
        changed_report = self.preview(changed).data
        self.assertEqual(self.confirm(document, before, [3]).status_code, 409)
        member = BusinessMember.objects.create(business=self.business, user=self.foreign, role="manager",
            crm_access={"clinic_services": {"view": "business", "update": "business"}})
        branches = BranchAccess.objects.create(member=member)
        branches.branches.add(self.branch)
        self.api.force_authenticate(self.foreign)
        self.assertEqual(self.confirm(changed, changed_report, [3]).status_code, 409)
        checked = self.preview(changed).data
        self.assertIn("price_access", checked["rows"][0]["issues"])
        self.assertIsNone(checked["rows"][0]["unit_cost"])
        self.assertEqual(self.confirm(changed, checked, [2]).status_code, 400)
        key = "warehouse-posting"
        self.assertEqual(self.confirm(changed, checked, [3], key=key).status_code, 201)
        branches.branches.clear()
        self.assertEqual(self.confirm(changed, checked, [3], key=key).status_code, 404)
        self.assertEqual(StockMovement.objects.count(), 1)

    def test_error_on_second_line_rolls_back_first_line_and_allows_retry(self):
        document = self.file(("1", "LOCAL", "piece", "3", "FIRST", "", ""),
                             ("2", "LOCAL", "piece", "2", "SECOND", "", ""))
        report = self.preview(document).data
        actual = stock.post_movements
        processed = []

        def save(**kwargs):
            if processed:
                raise InvalidTransition("Synthetic second-row failure.")
            receipt = actual(**kwargs)
            processed.append(receipt.resource.pk)
            return receipt

        with (patch("apps.procurement.stock_receipt_posting.stock.post_movements", side_effect=save),
              self.assertNoLogs("zani.stock_receipt_posting", level="INFO"), self.captureOnCommitCallbacks(execute=True)):
            self.assertEqual(self.confirm(document, report, [2, 3], key="atomic-csv").status_code, 409)
        self.assertEqual(len(processed), 1)
        self.assertFalse(StockReceiptPostingLine.objects.exists())
        self.assertFalse(StockMovement.objects.exists())
        self.assertEqual(self.confirm(document, report, [2, 3], key="atomic-csv").status_code, 201)
        self.assertEqual(StockMovement.objects.count(), 2)


@skipUnless(connection.vendor == "postgresql", "Requires PostgreSQL row locking")
@override_settings(DENTAL_FINANCIAL_EVENTS_ENABLED=True)
class ConcurrentStockReceiptPostingTests(ReceiptPostingFixtures, TransactionTestCase):
    def test_conflicting_selected_line_only_posts_once(self):
        document = self.file(("1", "LOCAL", "piece", "3", "FIRST", "", ""))
        report = self.preview(document).data
        ready = Barrier(2, timeout=12)

        def send(key):
            close_old_connections()
            try:
                api = APIClient()
                api.force_authenticate(self.owner)
                ready.wait()
                return self.confirm(document, report, [2], api=api, key=key).status_code
            finally:
                connections.close_all()

        keys = (uuid4().hex, uuid4().hex)
        with ThreadPoolExecutor(max_workers=2) as pool:
            statuses = list(pool.map(send, keys))
        self.assertEqual(sorted(statuses), [201, 409])
        self.assertEqual(self.confirm(document, report, [2], key=keys[statuses.index(201)]).status_code, 201)
        self.assertEqual(StockReceiptPostingLine.objects.count(), 1)
        self.assertEqual(StockMovement.objects.get().quantity, Decimal(3))
