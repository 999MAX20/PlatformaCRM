import csv
from datetime import date, timedelta
from decimal import Decimal
from hashlib import sha256
from io import BytesIO, StringIO
from types import SimpleNamespace
from unittest.mock import patch

from django.core.files.uploadedfile import SimpleUploadedFile
from django.test import TestCase, override_settings
from openpyxl import Workbook

from apps.core.antivirus import ScanUnavailable
from apps.payments.models import FinancialEvent, Payment

from .stock_models import StockMovement, StockReceiptDetails
from .stock_receipt_preview import FIELDS, MAX_BYTES
from .stock_receipt_preview_models import StockReceiptPostingLine, StockReceiptPreviewVersion
from .tests_stock_receipt_preview import ReceiptPreviewFixtures


XLSX_TYPE = "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet"


def workbook_bytes(*rows, headers=FIELDS, second_sheet=False):
    workbook = Workbook()
    workbook.active.append(headers)
    for row in rows:
        workbook.active.append(row)
    if second_sheet:
        workbook.create_sheet("Another sheet")
    with BytesIO() as stream:
        workbook.save(stream)
        return stream.getvalue()


@override_settings(DENTAL_FINANCIAL_EVENTS_ENABLED=True)
class StockReceiptXlsxTests(ReceiptPreviewFixtures, TestCase):
    def request_xlsx(self, content, endpoint="", *, key="xlsx-command", **extra):
        upload = SimpleUploadedFile("normalized.xlsx", content, content_type=XLSX_TYPE)
        return self.api.post(self.endpoint + endpoint, self.scope | {"xlsx": upload} | extra,
                             format="multipart", HTTP_IDEMPOTENCY_KEY=key)

    def test_xlsx_telemetry_distinguishes_valid_preview_and_rejected_workbook(self):
        line = ("1", "LOCAL", "piece", 1, "LOT")
        with self.assertLogs("zani.stock_receipt_preview", level="INFO") as capture:
            with patch("apps.procurement.stock_receipt_xlsx.scan_stream", return_value=SimpleNamespace(clean=True)):
                self.assertEqual(self.request_xlsx(workbook_bytes(line)).status_code, 200)
                self.assertEqual(self.request_xlsx(workbook_bytes(line, second_sheet=True)).status_code, 400)
            with patch("apps.procurement.stock_receipt_xlsx.scan_stream", side_effect=ScanUnavailable):
                self.assertEqual(self.request_xlsx(workbook_bytes(line)).status_code, 503)
        self.assertEqual([(event.receipt_file_format, event.receipt_preview_result) for event in capture.records],
                         [("xlsx", "checked"), ("xlsx", "invalid_source"), ("xlsx", "scan_unavailable")])

    def test_xlsx_reuses_preview_partial_post_match_export_and_original_fingerprint(self):
        self.material("00017", "Text SKU")
        expires = date.fromisoformat(self.scope["issued_on"]) + timedelta(days=5)
        lines = (("001", "LOCAL", "piece", 3, "FIRST", expires, 12.5),
                 ("002", "00017", "piece", 2, "SECOND"),
                 ("003", "UNMATCHED", "piece", 1, "THIRD"))
        content = workbook_bytes(*lines)
        with patch("apps.procurement.stock_receipt_xlsx.scan_stream", return_value=SimpleNamespace(clean=True)):
            preview = self.request_xlsx(content)
            self.assertEqual(preview.status_code, 200, preview.data)
            report = preview.data
            self.assertEqual(report["fingerprint"], sha256(content).hexdigest())
            self.assertEqual([row["state"] for row in report["rows"]], ["matched", "matched", "review_required"])
            self.assertEqual([(row["row_id"], row["sku"]) for row in report["rows"][:2]],
                             [("001", "LOCAL"), ("002", "00017")])
            self.assertEqual(report["rows"][0]["expires_on"], expires.isoformat())
            self.assertFalse(StockMovement.objects.exists())
            repeated = self.request_xlsx(content).data
            self.assertEqual(repeated["document"]["state"], "exact_repeat")
            self.assertEqual(repeated["export_revision"], report["export_revision"])

            token = report["posting_token"]
            mixed = self.request_xlsx(content, "post/", key="unmatched", token=token, lines=[2, 4])
            self.assertEqual(mixed.status_code, 400)
            self.assertFalse(StockMovement.objects.exists())
            posted = self.request_xlsx(content, "post/", key="receive-two", token=token, lines=[2, 3])
            self.assertEqual(posted.status_code, 201, posted.data)
            replay = self.request_xlsx(content, "post/", key="receive-two", token=token, lines=[3, 2])
            self.assertEqual(replay.data["movements"], posted.data["movements"])
            self.assertEqual(list(StockReceiptDetails.objects.order_by("movement_id").values_list("unit_cost", flat=True)),
                             [Decimal("12.50"), None])

            mapped = self.request_xlsx(content, "match/", key="map-third", row=4, material=self.item.pk,
                                       review_revision=posted.data["export_revision"])
            self.assertEqual(mapped.status_code, 200, mapped.data)
            self.assertEqual((mapped.data["rows"][2]["sku"], mapped.data["rows"][2]["manual_match"]["selected_sku"]),
                             ("UNMATCHED", "LOCAL"))
            exported = self.request_xlsx(content, export_revision=mapped.data["export_revision"])
            csv_rows = list(csv.DictReader(StringIO(exported.content.decode("utf-8"))))
            self.assertEqual([row["posted_movement"] for row in csv_rows],
                             [*(str(pk) for pk in posted.data["movements"]), ""])
            self.assertEqual(csv_rows[2]["manual_selected_sku"], "LOCAL")

            revised = self.request_xlsx(workbook_bytes(lines[0], lines[1], ("003", "UNMATCHED", "piece", 9, "THIRD")))
            self.assertEqual(revised.data["document"]["state"], "revised_document")
            self.assertEqual(revised.data["document"]["version"], 2)
            self.assertEqual(set(revised.data["posted"]), {"001", "002"})
            self.assertEqual(self.request_xlsx(content, export_revision=mapped.data["export_revision"]).status_code, 409)
            equivalent_csv = self.file(("001", "LOCAL", "piece", "3", "FIRST", expires.isoformat(), "12.5"),
                                       ("002", "00017", "piece", "2", "SECOND", "", ""),
                                       ("003", "UNMATCHED", "piece", "1", "THIRD", "", ""))
            converted = self.preview(equivalent_csv).data
            self.assertEqual(converted["document"]["version"], 3)
            self.assertEqual(set(converted["posted"]), {"001", "002"})
            self.assertIsNone(converted["posting_token"])

        self.assertEqual(StockMovement.objects.count(), 2)
        self.assertEqual(StockReceiptPostingLine.objects.count(), 2)
        self.assertFalse(FinancialEvent.objects.exists())
        self.assertFalse(Payment.objects.exists())

    def test_xlsx_validation_and_scan_fail_closed_before_preview(self):
        line = ("1", "LOCAL", "piece", 1, "LOT")
        valid = workbook_bytes(line)
        with patch("apps.procurement.stock_receipt_xlsx.scan_stream", return_value=SimpleNamespace(clean=True)) as scan:
            for invalid in (b"not a workbook", b"a" * (MAX_BYTES + 1), workbook_bytes(line, second_sheet=True),
                            workbook_bytes(line, headers=("sku", "quantity")),
                            workbook_bytes(("1", "LOCAL", "piece", "=1+1", "LOT")),
                            workbook_bytes(("1", 17, "piece", 1, "LOT"))):
                with self.subTest(size=len(invalid)):
                    denied = self.request_xlsx(invalid)
                    self.assertEqual(denied.status_code, 400, denied.data)
            self.assertEqual(self.request_xlsx(valid, csv=self.file(line)).status_code, 400)
            with patch("apps.procurement.stock_receipt_xlsx.MAX_ROWS", 2):
                self.assertEqual(self.request_xlsx(workbook_bytes(line, line, line)).status_code, 400)
            calls = scan.call_count
            self.api.force_authenticate(self.foreign)
            self.assertEqual(self.request_xlsx(valid).status_code, 404)
            self.assertEqual(scan.call_count, calls)
            self.api.force_authenticate(self.owner)
            scan.return_value = SimpleNamespace(clean=False)
            self.assertEqual(self.request_xlsx(valid).status_code, 400)
            scan.side_effect = ScanUnavailable
            self.assertEqual(self.request_xlsx(valid).status_code, 503)
        self.assertFalse(StockReceiptPreviewVersion.objects.exists())
        self.assertFalse(StockMovement.objects.exists())
