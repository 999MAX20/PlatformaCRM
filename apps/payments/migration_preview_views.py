import csv
from io import StringIO
from zoneinfo import ZoneInfo

from django.http import HttpResponse
from django.utils import timezone
from rest_framework import serializers
from rest_framework.decorators import api_view, permission_classes
from rest_framework.exceptions import APIException
from rest_framework.permissions import IsAuthenticated
from rest_framework.response import Response

from apps.branches.access import accessible_branches
from apps.core.audit import write_audit_log
from apps.core.idempotency import canonical_request_hash
from apps.core.models import AuditLog

from .financial_periods import scoped_period_business
from .migration_preview import MAX_BYTES, preview_history
from .period_views import PeriodScope


class HistoryPreviewInput(PeriodScope):
    csv = serializers.CharField(max_length=MAX_BYTES, trim_whitespace=False)
    controls_csv = serializers.CharField(max_length=MAX_BYTES, trim_whitespace=False, required=False)
    export_revision = serializers.RegexField(r"^[0-9a-f]{64}$", required=False)


class HistoryPreviewChanged(APIException):
    status_code = 409
    default_detail = "Run the migration check again before downloading."


def _export(request, business, report):
    buffer = StringIO()
    writer = csv.writer(buffer)
    extra_columns = ()
    if "comparison" in report:
        extra_columns = ("control_fingerprint", "comparison_state", "expected_rows", "expected_received", "expected_refunded")
    writer.writerow(["type", "fingerprint", "currency", "status", "branch_id", "account_key", "input_row",
                     "issue", "rows", "received", "refunded", "net", *extra_columns])
    base = [report["fingerprint"], report["currency"], report["state"]]
    writer.writerow(["valid_rows", *base, None, None, None, None, report["valid_rows"]])
    writer.writerow(["input_rows", *base, None, None, None, None, report["rows"]])
    for control in report["controls"]:
        writer.writerow(["control", *base, control["branch"], control["account_key"], None, None,
                         control["rows"], control["received"], control["refunded"], control["net"]])
    for issue in report["issues"]:
        writer.writerow(["issue", *base, None, None, issue["row"], issue["code"]])
    if "comparison" in report:
        writer.writerow(["comparison_groups", *base, None, None, None, None, len(report["comparison"]),
                         None, None, None, report["control_fingerprint"]])
    for group in report.get("comparison", ()):
        actual, expected = group["calculated"] or {}, group["expected"] or {}
        writer.writerow(["comparison", *base, group["branch"], group["account_key"], None, None,
                         actual.get("rows"), actual.get("received"), actual.get("refunded"), actual.get("net"),
                         report["control_fingerprint"], group["state"],
                         expected.get("rows"), expected.get("received"), expected.get("refunded")])
    response = HttpResponse(buffer.getvalue(), content_type="text/csv; charset=utf-8")
    response["Content-Disposition"] = 'attachment; filename="financial-history-check.csv"'
    write_audit_log(request, AuditLog.Actions.CREATE, business, business=business, metadata={
        "kind": "export", "entity_type": "analytics_report", "report": "finance_history_preview",
        "count": report["rows"], "valid": report["valid_rows"],
    })
    return response


@api_view(["POST"])
@permission_classes([IsAuthenticated])
def migration_preview(request):
    form = HistoryPreviewInput(data=request.data)
    form.is_valid(raise_exception=True)
    data = form.validated_data
    business = scoped_period_business(request.user, data["business"], manage=True)
    branch_ids = set(accessible_branches(request.user, business).values_list("pk", flat=True))
    today = timezone.localdate(timezone=ZoneInfo(business.timezone))
    report = preview_history(data["csv"], branch_ids=branch_ids, today=today, controls_csv=data.get("controls_csv"))
    report["revision"] = canonical_request_hash([business.pk, report])
    if "export_revision" in data:
        if data["export_revision"] != report["revision"]:
            raise HistoryPreviewChanged()
        response = _export(request, business, report)
    else:
        response = Response(report)
    response["Cache-Control"] = "private, no-store"
    return response
