import csv
import io
from zoneinfo import ZoneInfo

from django.http import HttpResponse
from django.utils import timezone
from rest_framework import serializers
from rest_framework.decorators import api_view, permission_classes
from rest_framework.exceptions import APIException, ValidationError
from rest_framework.permissions import IsAuthenticated
from rest_framework.response import Response

from apps.branches.access import accessible_branches
from apps.businesses.access import Actions
from apps.core.audit import write_audit_log
from apps.core.idempotency import canonical_request_hash
from apps.core.models import AuditLog
from apps.payments.financial_periods import scoped_period_business
from apps.payments.period_views import PeriodScope
from apps.procurement.stock import catalog_allowed
from .finance_overview import financial_overview
from .workspace import workspace_period


class OverviewScope(PeriodScope):
    start = serializers.DateField(required=False)
    end = serializers.DateField(required=False)
    branch = serializers.IntegerField(min_value=1, max_value=9223372036854775807, required=False)
    export_revision = serializers.RegexField(r"^[0-9a-f]{64}$", required=False)


class OverviewChanged(APIException):
    status_code = 409
    default_detail = "Refresh the finance overview before downloading."


def _csv(payload):
    buffer = io.StringIO()
    writer = csv.writer(buffer)
    writer.writerow(["start", "end", "branch", "currency", "month", "metric", "amount", "state", "count", "unknown"])
    scope = (payload["start"], payload["end"], payload["branch"], payload["currency"])
    for name, value in payload["metrics"].items():
        writer.writerow([*scope, None, name, value["amount"], value["state"], value["count"], value["unknown"]])
    for group in payload["cash_groups"]:
        for name in ("receipts", "refunds", "net"):
            writer.writerow([*scope, group["date"], name, group[name], "partial", None, None])
    response = HttpResponse(buffer.getvalue(), content_type="text/csv; charset=utf-8")
    response["Content-Disposition"] = 'attachment; filename="finance-overview.csv"'
    return response


@api_view(["GET"])
@permission_classes([IsAuthenticated])
def finance_overview(request):
    form = OverviewScope(data=request.query_params)
    form.is_valid(raise_exception=True)
    data = form.validated_data
    business = scoped_period_business(request.user, data["business"])
    start, end = workspace_period(business, data)
    if end > timezone.localdate(timezone=ZoneInfo(business.timezone)):
        raise ValidationError({"end": "Select an end date through today in the business timezone."})
    branch = data.get("branch")
    branches = list(accessible_branches(request.user, business).order_by("name", "pk").values("id", "name"))
    if branch is not None and not any(row["id"] == branch for row in branches):
        raise ValidationError({"branch": "Select an available branch."})
    payload = financial_overview(business, start=start, end=end, branch=branch,
                                 show_material_cost=catalog_allowed(request.user, business, Actions.VIEW))
    payload.update({"branch": branch, "start": start.isoformat(), "end": end.isoformat(), "currency": business.currency})
    payload["revision"] = canonical_request_hash([business.pk, payload])
    payload["branches"] = branches
    if "export_revision" in data:
        if payload["revision"] != data["export_revision"]:
            raise OverviewChanged()
        response = _csv(payload)
        write_audit_log(request, AuditLog.Actions.CREATE, business, business=business, metadata={
            "kind": "export", "entity_type": "analytics_report", "report": "finance_overview",
            "count": len(payload["metrics"]) + 3 * len(payload["cash_groups"]),
        })
    else:
        response = Response(payload)
    response["Cache-Control"] = "private, no-store"
    return response
