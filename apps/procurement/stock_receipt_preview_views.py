import csv
import logging
from io import StringIO
from time import perf_counter
from zoneinfo import ZoneInfo

from django.db import transaction
from django.http import HttpResponse
from django.utils import timezone
from rest_framework import serializers
from rest_framework.decorators import api_view, permission_classes
from rest_framework.exceptions import PermissionDenied, ValidationError
from rest_framework.permissions import IsAuthenticated
from rest_framework.response import Response

from apps.businesses.access import Actions
from apps.core.audit import write_audit_log
from apps.core.csv_safety import safe_csv_cell
from apps.core.domain_errors import FileScanUnavailable, InvalidTransition
from apps.core.models import AuditLog

from . import stock, stock_receipt_posting, stock_receipt_preview, stock_receipt_xlsx
from .stock_views import BranchScope, validated


NO_STORE = {"Cache-Control": "private, no-store"}
logger = logging.getLogger("zani.stock_receipt_preview")
posting_logger = logging.getLogger("zani.stock_receipt_posting")


class ReceiptDocumentInput(BranchScope):
    supplier = serializers.CharField(max_length=80)
    document_number = serializers.CharField(max_length=80)
    issued_on = serializers.DateField()
    csv = serializers.CharField(max_length=stock_receipt_preview.MAX_BYTES, trim_whitespace=False, required=False)
    xlsx = serializers.FileField(required=False)

    def validate(self, data):
        if not data["supplier"].isprintable() or not data["document_number"].isprintable():
            raise ValidationError({"document_number": "Use single-line supplier and document references."})
        if ("csv" in data) == ("xlsx" in data):
            raise ValidationError("Select one normalized CSV or XLSX receipt.")
        return data


class ReceiptPreviewInput(ReceiptDocumentInput):
    export_revision = serializers.RegexField(r"^[0-9a-f]{64}$", required=False)


class ReceiptMatchInput(ReceiptDocumentInput):
    row = serializers.IntegerField(min_value=2, max_value=stock_receipt_preview.MAX_BYTES)
    material = serializers.IntegerField(min_value=1, max_value=9223372036854775807)
    review_revision = serializers.RegexField(r"^[0-9a-f]{64}$")


class ReceiptPostInput(ReceiptDocumentInput):
    token = serializers.CharField(max_length=1024)
    lines = serializers.ListField(child=serializers.IntegerField(min_value=2, max_value=stock_receipt_preview.MAX_BYTES),
                                  min_length=1, max_length=stock_receipt_posting.MAX_SELECTED)

    def validate_lines(self, lines):
        if len(lines) != len(set(lines)):
            raise ValidationError("Select each receipt line once.")
        return sorted(lines)


def _context(actor, data):
    business = stock.stock_business(actor, data["business"])
    branch = stock.branch_for(actor, business, data["branch"])
    stock.assert_catalog(actor, business, Actions.UPDATE)
    if business.currency != "KZT":
        raise ValidationError({"business": "The normalized receipt template is available for KZT stock."})
    if not stock_receipt_preview.available():
        raise InvalidTransition("Install the stock receipt preview schema.")
    today = timezone.localdate(timezone=ZoneInfo(business.timezone))
    key = stock_receipt_preview.document_key(data["supplier"], data["document_number"], data["issued_on"], business.currency)
    return business, branch, today, key


def _export(request, business, branch, report):
    out = StringIO()
    writer = csv.writer(out)
    erp_draft = report.get("erp_draft", False)
    writer.writerow(["fingerprint", "version", "currency", "branch", "row", "row_id", "sku", "material",
                     "unit", "quantity", "lot", "expires_on", "unit_cost", "state", "issues",
                     "matched_sku", "manual_selected_sku", "mapping_state", "mapping_revision",
                     "posted_movement", "posted_version", *(["record_status"] if erp_draft else []),
                     "received_quantity", "received_unit", "quantity_difference", "quantity_comparison"])
    base = [report["fingerprint"], report["document"]["version"], report["currency"], branch.pk]
    posted = report.get("posted", {})
    for row in report["rows"]:
        material = row["material"]
        mapping = row["manual_match"] or {}
        saved = posted.get(row["row_id"], {})
        reconciliation = row.get("receipt_reconciliation", {})
        difference = reconciliation.get("difference")
        writer.writerow([*base, row["row"], safe_csv_cell(row["row_id"]), safe_csv_cell(row["sku"]),
                         safe_csv_cell(material["name"] if material else None),
                         row["unit"], row["quantity"], safe_csv_cell(row["lot"]), row["expires_on"],
                         row["unit_cost"], row["state"], "|".join(row["issues"]),
                         safe_csv_cell(material["sku"] if material else None),
                         safe_csv_cell(mapping.get("selected_sku")), mapping.get("state"), mapping.get("revision"),
                         saved.get("movement"), saved.get("version"),
                         *(["crm_historical" if saved else "erp_draft"] if erp_draft else []),
                         reconciliation.get("received_quantity"), reconciliation.get("received_unit"), difference,
                         ("compared" if difference is not None else "review_required") if reconciliation else None])
    write_audit_log(request, AuditLog.Actions.CREATE, branch, business=business,
        metadata={"kind": "export", "report": "stock_receipt_preview", "count": len(report["rows"])})
    filename = "stock-receipt-erp-draft.csv" if erp_draft else "stock-receipt-preview.csv"
    return HttpResponse(out.getvalue(), content_type="text/csv; charset=utf-8",
                        headers=NO_STORE | {"Content-Disposition": f'attachment; filename="{filename}"'})


def _preview_result(actor, business, branch, report):
    return report | {"posting_token": stock_receipt_posting.confirmation_token(actor, business, branch, report)}


def _source(data):
    if "xlsx" in data:
        return stock_receipt_xlsx.read_source(data["xlsx"])
    return stock_receipt_preview.read_source(data["csv"])


def _log_preview(source_format, started_at, *, outcome, status, report=None):
    details = {"receipt_file_format": source_format, "status_code": status,
               "duration_ms": round((perf_counter() - started_at) * 1000, 2),
               "receipt_preview_result": outcome}
    if report is not None:
        rows = report["rows"]
        document = report["document"]
        details.update(receipt_document_state=document["state"] if document else "none",
                       receipt_rows=len(rows), receipt_review_rows=len(rows) - report["matched"],
                       receipt_duplicate_rows=sum("repeated_row" in row["issues"] for row in rows),
                       receipt_conflict_rows=sum("conflicting_row" in row["issues"] for row in rows))
    logger.info("stock.receipt_preview_completed", extra=details)


@api_view(["POST"])
@permission_classes([IsAuthenticated])
def stock_receipt_preview_view(request):
    data = validated(ReceiptPreviewInput, request.data)
    actor = request.user
    business, branch, today, key = _context(actor, data)
    exporting = "export_revision" in data
    source_format = "xlsx" if "xlsx" in data else "csv"
    started_at = perf_counter()
    try:
        source = _source(data)
    except (ValidationError, FileScanUnavailable) as error:
        if not exporting:
            outcome = "scan_unavailable" if isinstance(error, FileScanUnavailable) else "invalid_source"
            _log_preview(source_format, started_at, outcome=outcome, status=error.status_code)
        raise
    document = None
    if source.rows:
        if exporting:
            document = stock_receipt_preview.for_export(business, branch, key, source.fingerprint)
        else:
            document = stock_receipt_preview.remember_preview(
                actor=actor, business=business, branch=branch, key=key, fingerprint=source.fingerprint,
            )
    report = stock_receipt_preview.preview_report(source, actor=actor, business=business, branch=branch,
                                                   today=today, key=key, document=document)
    if exporting:
        if document is None or data["export_revision"] != report["export_revision"]:
            raise InvalidTransition("Run this receipt preview again before exporting.")
        return _export(request, business, branch, report)
    payload = _preview_result(actor, business, branch, report)
    _log_preview(source_format, started_at, outcome=report["state"], status=200, report=report)
    return Response(payload, headers=NO_STORE)


@api_view(["POST"])
@permission_classes([IsAuthenticated])
def stock_receipt_match_view(request):
    data = validated(ReceiptMatchInput, request.data)
    actor = request.user
    business, branch, today, key = _context(actor, data)
    if not stock_receipt_preview.matching_available():
        raise InvalidTransition("Install the stock receipt matching schema.")
    source = _source(data)
    command_data = {"row_number": data["row"], "material_id": data["material"], "review_revision": data["review_revision"]}
    stock.idempotent_stock_command(actor=actor, business=business, action="receipt_preview_match",
        key=request.headers.get("Idempotency-Key"),
        payload=command_data | {"branch": branch.pk, "document_key": key, "fingerprint": source.fingerprint},
        operation=lambda: stock_receipt_preview.save_match(
            actor=actor, business=business, branch=branch, key=key, today=today, source=source, **command_data,
        ))
    document = stock_receipt_preview.for_export(business, branch, key, source.fingerprint)
    report = stock_receipt_preview.preview_report(source, actor=actor, business=business, branch=branch,
                                                   today=today, key=key, document=document)
    return Response(_preview_result(actor, business, branch, report), headers=NO_STORE)


@api_view(["POST"])
@permission_classes([IsAuthenticated])
def stock_receipt_post_view(request):
    data = validated(ReceiptPostInput, request.data)
    actor = request.user
    business, branch, today, key = _context(actor, data)
    stock.assert_internal_authority(business)
    if not stock_receipt_preview.posting_available():
        raise InvalidTransition("Install the stock receipt posting schema.")
    if not stock.receipt_details_enabled(business):
        raise PermissionDenied("Stock receipt posting is not available for this business.")
    started_at = perf_counter()
    source = _source(data)
    command_data = {"selected": data["lines"], "token": data["token"]}
    result = stock.idempotent_stock_command(actor=actor, business=business, action="receipt_lines_post",
        key=request.headers.get("Idempotency-Key"),
        payload=command_data | {"branch": branch.pk, "document_key": key, "fingerprint": source.fingerprint},
        operation=lambda: stock_receipt_posting.post_lines(actor, business, branch, key=key, source=source,
                                                           supplier_name=data["supplier"], **command_data))
    details = {"receipt_file_format": "xlsx" if "xlsx" in data else "csv",
               "receipt_post_result": "replayed" if result.replayed else "posted",
               "receipt_new_lines": 0 if result.replayed else len(result.data["movements"]),
               "status_code": result.status_code}

    def log_committed_posting():
        posting_logger.info("stock.receipt_post_completed",
                            extra=details | {"duration_ms": round((perf_counter() - started_at) * 1000, 2)})

    transaction.on_commit(log_committed_posting, robust=True)
    document = stock_receipt_preview.for_export(business, branch, key, source.fingerprint)
    report = stock_receipt_preview.preview_report(source, actor=actor, business=business, branch=branch,
                                                  today=today, key=key, document=document)
    return Response(_preview_result(actor, business, branch, report) | result.data, status=result.status_code, headers=NO_STORE)
