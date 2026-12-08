import csv
from decimal import Decimal
import io
from zoneinfo import ZoneInfo

from django.http import HttpResponse
from django.utils import timezone
from rest_framework import serializers
from rest_framework.decorators import api_view, permission_classes
from rest_framework.exceptions import APIException, ValidationError
from rest_framework.permissions import IsAuthenticated
from rest_framework.response import Response

from apps.analytics.workspace import workspace_period
from apps.branches.access import accessible_branches
from apps.core.audit import write_audit_log
from apps.core.csv_safety import safe_csv_cell
from apps.core.idempotency import canonical_request_hash
from apps.core.models import AuditLog
from .cashflow_report import confirmed_cashflow
from .financial_periods import scoped_period_business
from .models import Payment
from .period_views import PeriodScope


FIELDS = ("id", "payment", "kind", "amount", "branch", "method", "group", "source_date", "posting_date", "client")


class CashflowScope(PeriodScope):
    start = serializers.DateField(required=False)
    end = serializers.DateField(required=False)
    branch = serializers.CharField(max_length=19, required=False)
    method = serializers.ChoiceField(Payment.Methods.values, required=False)
    group_by = serializers.ChoiceField(("day", "week", "month"), default="day")
    export_revision = serializers.RegexField(r"^[0-9a-f]{64}$", required=False)


class CashflowChanged(APIException):
    status_code = 409
    default_detail = "Refresh the cash flow report before downloading."


def _csv(payload):
    buffer = io.StringIO()
    writer = csv.writer(buffer)
    writer.writerow(["start", "end", "coverage", "currency", *FIELDS])
    for row in payload["rows"]:
        writer.writerow([payload["start"], payload["end"], payload["coverage"], payload["currency"], *(
            Decimal(row[key]) if key == "amount" else safe_csv_cell(row[key]) for key in FIELDS
        )])
    response = HttpResponse(buffer.getvalue(), content_type="text/csv; charset=utf-8")
    response["Content-Disposition"] = 'attachment; filename="finance-cashflow.csv"'
    return response


@api_view(["GET"])
@permission_classes([IsAuthenticated])
def cashflow_report(request):
    form = CashflowScope(data=request.query_params)
    form.is_valid(raise_exception=True)
    data = form.validated_data
    business = scoped_period_business(request.user, data["business"])
    start, end = workspace_period(business, data)
    if end > timezone.localdate(timezone=ZoneInfo(business.timezone)):
        raise ValidationError({"end": "Select an end date through today in the business timezone."})
    branches = list(accessible_branches(request.user, business).order_by("name", "pk").values("id", "name"))
    branch = data.get("branch")
    if branch not in (None, "unassigned"):
        branch = serializers.IntegerField(min_value=1, max_value=9223372036854775807).run_validation(branch)
        if not any(row["id"] == branch for row in branches):
            raise ValidationError({"branch": "Select an available branch."})
    method, group_by = data.get("method"), data["group_by"]
    payload = confirmed_cashflow(business, start=start, end=end, branch=branch, method=method, group_by=group_by)
    payload.update({"branches": branches, "start": start.isoformat(), "end": end.isoformat(),
                    "group_by": group_by, "currency": business.currency})
    payload["revision"] = canonical_request_hash([business.pk, branch, method, payload])
    if "export_revision" in data:
        if payload["state"] != "ready" or payload["revision"] != data["export_revision"]:
            raise CashflowChanged()
        response = _csv(payload)
        write_audit_log(request, AuditLog.Actions.CREATE, business, business=business, metadata={
            "kind": "export", "entity_type": "analytics_report", "report": "cashflow", "count": len(payload["rows"]),
        })
    else:
        response = Response(payload)
    response["Cache-Control"] = "private, no-store"
    return response
