import csv
from io import StringIO
from zoneinfo import ZoneInfo

from django.http import HttpResponse
from django.utils import timezone
from rest_framework import serializers
from rest_framework.decorators import api_view, permission_classes
from rest_framework.exceptions import ValidationError
from rest_framework.permissions import IsAuthenticated
from rest_framework.response import Response

from apps.businesses.access import Actions
from apps.core.audit import write_audit_log
from apps.core.csv_safety import safe_csv_cell
from apps.core.domain_errors import InvalidTransition
from apps.core.idempotency import canonical_request_hash
from apps.core.models import AuditLog

from . import stock, stock_receipt_preview
from .stock_views import BranchScope, validated


NO_STORE = {"Cache-Control": "private, no-store"}


class ReceiptPreviewInput(BranchScope):
    supplier = serializers.CharField(max_length=80)
    document_number = serializers.CharField(max_length=80)
    issued_on = serializers.DateField()
    csv = serializers.CharField(max_length=stock_receipt_preview.MAX_BYTES, trim_whitespace=False)
    export_revision = serializers.RegexField(r"^[0-9a-f]{64}$", required=False)

    def validate(self, data):
        if not data["supplier"].isprintable() or not data["document_number"].isprintable():
            raise ValidationError({"document_number": "Use single-line supplier and document references."})
        return data


def _export(request, business, branch, report):
    out = StringIO()
    writer = csv.writer(out)
    writer.writerow(["fingerprint", "version", "currency", "branch", "row", "row_id", "sku", "material",
                     "unit", "quantity", "lot", "expires_on", "unit_cost", "state", "issues"])
    base = [report["fingerprint"], report["document"]["version"], report["currency"], branch.pk]
    for row in report["rows"]:
        material = row["material"]
        writer.writerow([*base, row["row"], safe_csv_cell(row["row_id"]), safe_csv_cell(row["sku"]),
                         safe_csv_cell(material["name"] if material else None),
                         row["unit"], row["quantity"], safe_csv_cell(row["lot"]), row["expires_on"],
                         row["unit_cost"], row["state"], "|".join(row["issues"])])
    write_audit_log(request, AuditLog.Actions.CREATE, branch, business=business,
        metadata={"kind": "export", "report": "stock_receipt_preview", "count": len(report["rows"])})
    return HttpResponse(out.getvalue(), content_type="text/csv; charset=utf-8",
                        headers=NO_STORE | {"Content-Disposition": 'attachment; filename="stock-receipt-preview.csv"'})


@api_view(["POST"])
@permission_classes([IsAuthenticated])
def stock_receipt_preview_view(request):
    data = validated(ReceiptPreviewInput, request.data)
    actor = request.user
    business = stock.stock_business(actor, data["business"])
    branch = stock.branch_for(actor, business, data["branch"])
    stock.assert_catalog(actor, business, Actions.UPDATE)
    if business.currency != "KZT":
        raise ValidationError({"business": "The normalized receipt template is available for KZT stock."})
    if not stock_receipt_preview.available():
        raise InvalidTransition("Install the stock receipt preview schema.")
    today = timezone.localdate(timezone=ZoneInfo(business.timezone))
    report = stock_receipt_preview.preview_rows(data["csv"], actor=actor, business=business, today=today)
    key = stock_receipt_preview.document_key(data["supplier"], data["document_number"], data["issued_on"], business.currency)
    exporting = "export_revision" in data
    document = None
    if report["rows"]:
        if exporting:
            document = stock_receipt_preview.for_export(business, branch, key, report["fingerprint"])
        else:
            document = stock_receipt_preview.remember_preview(
                actor=actor, business=business, branch=branch, key=key, fingerprint=report["fingerprint"],
            )
    version = {field: value for field, value in document.items() if field != "state"} if document else None
    report["export_revision"] = canonical_request_hash([business.pk, branch.pk, key, version, report])
    report["document"] = document
    if exporting:
        if document is None or data["export_revision"] != report["export_revision"]:
            raise InvalidTransition("Run this receipt preview again before exporting.")
        return _export(request, business, branch, report)
    return Response(report, headers=NO_STORE)
