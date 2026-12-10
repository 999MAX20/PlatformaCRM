import csv
import json
from concurrent.futures import ThreadPoolExecutor
from datetime import timedelta
from io import StringIO
from threading import Barrier
from unittest import skipUnless
from unittest.mock import patch
from zoneinfo import ZoneInfo

from django.db import close_old_connections, connection, connections
from django.test import TestCase, TransactionTestCase, override_settings
from django.utils import timezone
from rest_framework.test import APIClient

from apps.businesses.models import BusinessMember
from apps.core.logging import JsonLogFormatter
from apps.core.models import AuditLog
from apps.payments.models import FinancialEvent, Payment

from . import tests_stock
from .stock_models import StockMaterial, StockMovement
from .stock_receipt_preview import FIELDS
from .stock_receipt_preview_models import StockReceiptPreviewMatch, StockReceiptPreviewVersion


class ReceiptPreviewFixtures:
    endpoint = "/api/stock/receipt-preview/"

    def setUp(self):
        tests_stock.InternalStockTests.setUpTestData.__func__(type(self))
        self.api = APIClient()
        self.api.force_authenticate(self.owner)
        self.item = self.material("LOCAL", "Local item")
        today = timezone.localdate(timezone=ZoneInfo(self.business.timezone))
        self.scope = {"business": self.business.pk, "branch": self.branch.pk,
                      "supplier": "SUPPLIER-1", "document_number": "RCPT-2026-08", "issued_on": today.isoformat()}

    def material(self, sku, name, **options):
        return StockMaterial.objects.create(**({"business": self.business, "name": name, "sku": sku,
                                                "sku_key": sku.casefold(), "unit": "piece"} | options))

    def file(self, *lines):
        buffer = StringIO()
        output = csv.writer(buffer)
        output.writerow(FIELDS)
        output.writerows(lines)
        return buffer.getvalue()

    def preview(self, document, **details):
        return self.api.post(self.endpoint, self.scope | {"csv": document} | details, format="json")

    def match(self, document, report, target, *, key="manual-match", **details):
        return self.api.post(self.endpoint + "match/", self.scope | {
            "csv": document, "material": target.pk, "row": 2, "review_revision": report["export_revision"],
        } | details, format="json", HTTP_IDEMPOTENCY_KEY=key)


@override_settings(DENTAL_FINANCIAL_EVENTS_ENABLED=True)
class StockReceiptPreviewTests(ReceiptPreviewFixtures, TestCase):
    def test_preview_telemetry_counts_duplicates_and_parse_failures_without_document_data(self):
        repeated = ("REPEAT", "LOCAL", "piece", "3", "PRIVATE-LOT", "", "11.2345")
        document = self.file(repeated, repeated, ("CONFLICT", "LOCAL", "piece", "1", "", "", ""),
            ("CONFLICT", "LOCAL", "piece", "2", "", "", ""), ("UNKNOWN", "PRIVATE-UNKNOWN-SKU", "piece", "1", "", "", ""))
        scope = {"supplier": "PRIVATE-SUPPLIER", "document_number": "PRIVATE-DOCUMENT"}
        with self.assertLogs("zani.stock_receipt_preview", level="INFO") as capture:
            first = self.preview(document, **scope)
            self.assertEqual(first.status_code, 200, first.data)
            self.assertEqual(self.preview(document, **scope).status_code, 200)
            self.assertEqual(self.preview(document, **scope, export_revision=first.data["export_revision"]).status_code, 200)
            revised = self.preview(self.file(repeated), **scope)
            self.assertEqual(revised.status_code, 200, revised.data)
            self.assertEqual(self.preview("invalid,header", **scope).status_code, 400)
            self.api.force_authenticate(self.foreign)
            self.assertEqual(self.preview(document, **scope).status_code, 404)

        formatter = JsonLogFormatter()
        rendered = [formatter.format(record) for record in capture.records]
        rows = [json.loads(event) for event in rendered]
        self.assertEqual(len(rows), 4)
        self.assertEqual([event["receipt_preview_result"] for event in rows],
                         ["review_required", "review_required", "checked", "invalid_source"])
        self.assertEqual([event.get("receipt_document_state") for event in rows],
                         ["new_document", "exact_repeat", "revised_document", None])
        self.assertEqual([event["status_code"] for event in rows], [200, 200, 200, 400])
        self.assertTrue(all(event["receipt_file_format"] == "csv" and event["duration_ms"] >= 0 for event in rows))
        self.assertEqual(tuple(rows[0][field] for field in ("receipt_rows", "receipt_review_rows", "receipt_duplicate_rows",
                                                          "receipt_conflict_rows")), (5, 4, 1, 2))
        self.assertNotIn("receipt_rows", rows[-1])
        for sensitive in (scope["supplier"], scope["document_number"], "PRIVATE-UNKNOWN-SKU", "PRIVATE-LOT", "11.2345", "invalid,header"):
            self.assertNotIn(sensitive, "\n".join(rendered))
        self.assertFalse(StockMovement.objects.exists())
        self.assertFalse(FinancialEvent.objects.exists())
        self.assertFalse(Payment.objects.exists())

    def test_exact_repeat_and_changed_bytes_have_distinct_scoped_versions(self):
        first = self.file(("1", "LOCAL", "piece", "3", "=BATCH-A", "", "0.00"))
        new = self.preview(first)
        self.assertEqual(new.status_code, 200, new.data)
        self.assertEqual(new.data["document"]["state"], "new_document")
        self.assertEqual(new.data["document"]["version"], 1)
        self.assertEqual(new.data["rows"][0]["unit_cost"], "0.00")
        same = self.preview(first, supplier="supplier-1", document_number="rcpt-2026-08")
        self.assertEqual(same.data["document"]["state"], "exact_repeat")
        self.assertEqual(same.data["document"]["id"], new.data["document"]["id"])
        self.assertEqual(same.data["export_revision"], new.data["export_revision"])
        self.assertEqual(StockReceiptPreviewVersion.objects.count(), 1)
        csv_report = self.preview(first, export_revision=same.data["export_revision"])
        self.assertEqual(csv_report.status_code, 200)
        row = next(csv.DictReader(StringIO(csv_report.content.decode("utf-8"))))
        self.assertEqual((row["lot"], row["state"], row["unit_cost"]), ("'=BATCH-A", "matched", "0.00"))

        updated = self.preview(first.replace(",3,", ",4,"))
        self.assertEqual(updated.data["document"]["state"], "revised_document")
        self.assertEqual(updated.data["document"]["version"], 2)
        self.assertTrue(updated.data["document"]["requires_review"])
        previous = self.preview(first)
        self.assertEqual(previous.data["document"]["state"], "exact_repeat")
        self.assertEqual(previous.data["document"]["latest_version"], 2)
        self.assertTrue(previous.data["document"]["requires_review"])
        self.assertEqual(self.preview(first, export_revision=same.data["export_revision"]).status_code, 409)
        self.assertEqual(self.preview(first, branch=self.other_branch.pk).data["document"]["state"], "new_document")
        refs = StockReceiptPreviewVersion.objects.filter(business=self.business, branch=self.branch).order_by("version")
        self.assertEqual(list(refs.values_list("version", flat=True)), [1, 2])
        self.assertEqual(len({record.document_key for record in refs}), 1)
        self.assertEqual(AuditLog.objects.filter(business=self.business, metadata__kind="stock_receipt_preview").count(), 3)
        self.assertFalse(StockMovement.objects.exists())
        self.assertFalse(FinancialEvent.objects.exists())
        self.assertFalse(Payment.objects.exists())

    def test_every_line_has_a_result_without_showing_foreign_matches(self):
        self.material("FOREIGN-ITEM", "Foreign private material", business=self.other_business)
        self.material("DUP", "Canonical duplicate")
        self.material("dup", "Legacy duplicate", sku_key="")
        self.material("STRASSE", "Canonical Unicode duplicate")
        self.material("Straße", "Legacy Unicode duplicate", sku_key="")
        expired = timezone.localdate(timezone=ZoneInfo(self.business.timezone)) - timedelta(days=1)
        document = self.file(
            ("L-1", "local", "piece", "2", "", "", ""),
            ("L-2", "FOREIGN-ITEM", "piece", "2", "", "", ""),
            ("L-3", "DUP", "piece", "1", "", "", ""),
            ("L-4", "LOCAL", "gram", "1", "", expired.isoformat(), ""),
            ("L-5", "LOCAL", "piece", "1", "", "", ""),
            ("L-5", "LOCAL", "piece", "1", "", "", ""),
            ("L-6", "LOCAL", "piece", "0.5", "", "", ""),
            ("bad", "LOCAL"),
            ("L-7", "STRASSE", "piece", "1", "", "", ""),
        )
        report = self.preview(document)
        self.assertEqual(report.status_code, 200, report.data)
        self.assertEqual(report.data["state"], "review_required")
        self.assertEqual(report.data["matched"], 2)
        rows = report.data["rows"]
        self.assertEqual([row["row"] for row in rows], list(range(2, 11)))
        self.assertEqual(rows[0]["material"]["id"], self.item.pk)
        self.assertIsNone(rows[0]["unit_cost"])
        self.assertEqual(rows[1]["issues"], ["unknown_sku"])
        self.assertEqual(rows[2]["issues"], ["ambiguous_sku"])
        self.assertIsNone(rows[1]["material"])
        self.assertIsNone(rows[2]["material"])
        self.assertNotIn("Foreign private material", str(report.data))
        self.assertEqual(rows[3]["issues"], ["unit_mismatch", "expired_lot"])
        self.assertEqual(rows[5]["issues"], ["repeated_row"])
        self.assertEqual(rows[6]["issues"], ["quantity"])
        self.assertEqual(rows[7]["issues"], ["column_count"])
        self.assertEqual(rows[8]["issues"], ["ambiguous_sku"])
        self.assertFalse(StockMovement.objects.exists())

    def test_prices_permissions_format_and_audit_hold_the_boundary(self):
        content = self.file(("1", "LOCAL", "piece", "1", "", "", "100.45"))
        self.api.force_authenticate(self.foreign)
        self.assertEqual(self.preview(content).status_code, 404)
        self.api.force_authenticate(self.doctor)
        self.assertEqual(self.preview(content).status_code, 403)
        member = BusinessMember.objects.get(business=self.business, user=self.doctor)
        member.crm_access = member.crm_access | {"clinic_services": {"view": "business", "update": "business"}}
        member.save(update_fields=["crm_access"])
        self.assertEqual(self.preview(content, branch=self.other_branch.pk).status_code, 404)
        report = self.preview(content)
        self.assertEqual(report.status_code, 200, report.data)
        self.assertEqual(report.data["rows"][0]["issues"], ["price_access"])
        self.assertIsNone(report.data["rows"][0]["unit_cost"])
        self.assertNotIn("100.45", str(report.data))
        self.assertEqual(self.preview("wrong,header").status_code, 400)
        self.assertIsNone(self.preview(self.file()).data["document"])
        self.api.force_authenticate(self.owner)
        with patch("apps.procurement.stock_receipt_preview.available", return_value=False):
            self.assertEqual(self.preview(content).status_code, 409)
        with patch("apps.procurement.stock_receipt_preview.write_actor_audit_log", side_effect=RuntimeError("Audit unavailable")):
            self.assertEqual(self.preview(content, document_number="retry").status_code, 500)
        self.assertEqual(StockReceiptPreviewVersion.objects.count(), 1)
        self.assertEqual(self.preview(content, document_number="retry").data["document"]["state"], "new_document")
        self.assertFalse(StockMovement.objects.exists())


@override_settings(DENTAL_FINANCIAL_EVENTS_ENABLED=True)
class StockReceiptManualMatchTests(ReceiptPreviewFixtures, TestCase):
    def test_unknown_sku_saves_original_and_selected_with_version_and_exports_current_result(self):
        payload = self.file(("1", "SUPPLIER-SKU", "piece", "3", "", "", "7.50"))
        before = self.preview(payload).data
        self.assertEqual(before["rows"][0]["issues"], ["unknown_sku"])
        self.assertTrue(before["rows"][0]["can_match"])
        mapped = self.match(payload, before, self.item)
        self.assertEqual(mapped.status_code, 200, mapped.data)
        row = mapped.data["rows"][0]
        self.assertEqual(row["state"], "matched")
        self.assertEqual(row["sku"], "SUPPLIER-SKU")
        self.assertEqual(row["material"]["sku"], "LOCAL")
        self.assertEqual(row["manual_match"], {"revision": 1, "selected_sku": "LOCAL", "state": "applied"})
        self.assertEqual(mapped.data["document"]["version"], 1)
        saved = StockReceiptPreviewMatch.objects.get()
        self.assertEqual((saved.source_sku, saved.selected_sku, saved.document.version), ("SUPPLIER-SKU", "LOCAL", 1))
        self.assertEqual(self.match(payload, before, self.item).data, mapped.data)
        self.assertEqual(StockReceiptPreviewMatch.objects.count(), 1)
        self.assertEqual(self.preview(payload).data["rows"][0], row)
        self.assertEqual(self.preview(payload, export_revision=before["export_revision"]).status_code, 409)
        csv_report = self.preview(payload, export_revision=mapped.data["export_revision"])
        self.assertEqual(csv_report.status_code, 200)
        exported = next(csv.DictReader(StringIO(csv_report.content.decode())))
        self.assertEqual((exported["sku"], exported["matched_sku"], exported["manual_selected_sku"], exported["mapping_revision"]),
                         ("SUPPLIER-SKU", "LOCAL", "LOCAL", "1"))
        self.assertEqual(AuditLog.objects.filter(business=self.business, metadata__kind="stock_receipt_manual_match").count(), 1)
        self.assertFalse(StockMovement.objects.exists())
        self.assertFalse(Payment.objects.exists())
        self.assertFalse(FinancialEvent.objects.exists())

    def test_ambiguous_sku_is_resolved_but_other_checks_still_block_the_line(self):
        selected = self.material("DUP", "Weighed material", unit="gram")
        self.material("dup", "Older duplicate", sku_key="")
        expired = timezone.localdate(timezone=ZoneInfo(self.business.timezone)) - timedelta(days=1)
        payload = self.file(("1", "DUP", "piece", "0.5", "", expired.isoformat(), ""))
        before = self.preview(payload).data
        self.assertIn("ambiguous_sku", before["rows"][0]["issues"])
        mapped = self.match(payload, before, selected)
        self.assertEqual(mapped.status_code, 200, mapped.data)
        row = mapped.data["rows"][0]
        self.assertEqual(row["manual_match"]["state"], "applied")
        self.assertEqual(row["issues"], ["unit_mismatch", "quantity", "expired_lot"])
        self.assertEqual(row["state"], "review_required")
        self.assertEqual(mapped.data["matched"], 0)
        self.assertFalse(StockMovement.objects.exists())

    def test_foreign_and_unavailable_catalog_items_are_rejected(self):
        foreign = self.material("FOREIGN", "Foreign SKU", business=self.other_business)
        unavailable = self.material("", "Material without a SKU")
        payload = self.file(("1", "UNKNOWN", "piece", "2", "", "", ""))
        before = self.preview(payload).data
        self.assertEqual(self.match(payload, before, foreign, key="foreign-target").status_code, 404)
        self.assertEqual(self.match(payload, before, unavailable, key="empty-target").status_code, 400)
        self.assertEqual(self.match(payload, before, self.item, branch=self.other_branch.pk).status_code, 409)
        self.api.force_authenticate(self.doctor)
        self.assertEqual(self.match(payload, before, self.item).status_code, 403)
        self.assertFalse(StockReceiptPreviewMatch.objects.exists())

    def test_schema_fallback_and_failed_audit_preserve_the_preview_and_allow_retry(self):
        payload = self.file(("1", "UNKNOWN", "piece", "2", "", "", ""))
        before = self.preview(payload).data
        with patch("apps.procurement.stock_receipt_preview.matching_available", return_value=False):
            self.assertFalse(self.preview(payload).data["rows"][0]["can_match"])
            self.assertEqual(self.match(payload, before, self.item).status_code, 409)
        with patch("apps.procurement.stock_receipt_preview.write_actor_audit_log", side_effect=RuntimeError("Audit unavailable")):
            self.assertEqual(self.match(payload, before, self.item).status_code, 500)
        self.assertFalse(StockReceiptPreviewMatch.objects.exists())
        self.assertEqual(self.match(payload, before, self.item).status_code, 200)
        self.assertEqual(StockReceiptPreviewMatch.objects.count(), 1)

    def test_catalog_or_document_change_requires_a_new_choice(self):
        payload = self.file(("1", "EXTERNAL", "piece", "2", "", "", ""))
        before = self.preview(payload).data
        mapped = self.match(payload, before, self.item).data
        StockMaterial.objects.filter(pk=self.item.pk).update(sku="CURRENT", sku_key="current")
        after = self.preview(payload).data
        self.assertEqual(after["rows"][0]["manual_match"], {"revision": 1, "selected_sku": "LOCAL", "state": "recheck"})
        self.assertIsNone(after["rows"][0]["material"])
        self.assertEqual(after["rows"][0]["issues"], ["mapping_stale"])
        self.assertEqual(self.preview(payload, export_revision=mapped["export_revision"]).status_code, 409)
        self.assertEqual(self.match(payload, mapped, self.item, key="stale-choice").status_code, 409)
        reviewed = self.match(payload, after, self.item, key="reviewed-catalog")
        self.assertEqual(reviewed.status_code, 200, reviewed.data)
        self.assertEqual(reviewed.data["rows"][0]["manual_match"], {"revision": 2, "selected_sku": "CURRENT", "state": "applied"})
        StockMaterial.objects.filter(pk=self.item.pk).update(business=self.other_business, name="No longer visible")
        transferred = self.preview(payload).data["rows"][0]
        self.assertEqual(transferred["manual_match"]["state"], "recheck")
        self.assertIsNone(transferred["material"])
        self.assertNotIn("No longer visible", str(transferred))
        new_payload = payload.replace(",2,", ",4,")
        new_file = self.preview(new_payload).data
        self.assertEqual(new_file["document"]["version"], 2)
        self.assertEqual(new_file["rows"][0]["issues"], ["unknown_sku"])
        self.assertIsNone(new_file["rows"][0]["manual_match"])
        old_file = self.preview(payload).data
        self.assertFalse(old_file["rows"][0]["can_match"])
        self.assertEqual(self.match(payload, old_file, self.item, key="old-version").status_code, 409)
        self.assertEqual(StockReceiptPreviewMatch.objects.count(), 2)


@skipUnless(connection.vendor == "postgresql", "Concurrent document versions require PostgreSQL")
@override_settings(DENTAL_FINANCIAL_EVENTS_ENABLED=True)
class StockReceiptPreviewConcurrencyTests(ReceiptPreviewFixtures, TransactionTestCase):
    def test_concurrent_identical_previews_store_one_version(self):
        document = self.file(("1", "LOCAL", "piece", "1", "", "", ""))
        barrier = Barrier(2, timeout=10)

        def check(_):
            close_old_connections()
            try:
                api = APIClient()
                api.force_authenticate(self.owner)
                barrier.wait()
                response = api.post(self.endpoint, self.scope | {"csv": document}, format="json")
                return response.status_code, response.data["document"]["state"]
            finally:
                connections.close_all()

        with ThreadPoolExecutor(max_workers=2) as pool:
            self.assertCountEqual(pool.map(check, range(2)), [(200, "new_document"), (200, "exact_repeat")])
        self.assertEqual(StockReceiptPreviewVersion.objects.count(), 1)
        self.assertFalse(StockMovement.objects.exists())

    def test_concurrent_choices_from_one_snapshot_cannot_overwrite_each_other(self):
        payload = self.file(("1", "UNKNOWN", "piece", "1", "", "", ""))
        before = self.preview(payload).data
        other = self.material("OTHER", "Different choice")
        barrier = Barrier(2, timeout=10)

        def choose(item):
            close_old_connections()
            try:
                api = APIClient()
                api.force_authenticate(self.owner)
                barrier.wait()
                return api.post(self.endpoint + "match/", self.scope | {
                    "csv": payload, "row": 2, "review_revision": before["export_revision"], "material": item.pk,
                }, format="json", HTTP_IDEMPOTENCY_KEY=f"match-{item.pk}").status_code
            finally:
                connections.close_all()

        with ThreadPoolExecutor(max_workers=2) as pool:
            self.assertCountEqual(pool.map(choose, (self.item, other)), [200, 409])
        self.assertEqual(StockReceiptPreviewMatch.objects.count(), 1)
        self.assertEqual(StockReceiptPreviewMatch.objects.get().revision, 1)
        self.assertFalse(StockMovement.objects.exists())
