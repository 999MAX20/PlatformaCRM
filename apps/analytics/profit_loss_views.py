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
from apps.procurement.stock import catalog_allowed

from .finance_overview_views import OverviewScope
from .profit_loss import accrual_profit_loss
from .workspace import workspace_period


class ProfitLossScope(OverviewScope):
    compare = serializers.BooleanField(required=False, default=False)


class ProfitLossChanged(APIException):
    status_code = 409
    default_detail = "Refresh the profit and loss report before downloading."


def _export(request, business, payload):
    buffer = io.StringIO()
    writer = csv.writer(buffer)
    writer.writerow(["period", "start", "end", "branch", "currency", "line", "amount", "state", "count", "unknown"])
    count = 0
    for name in ("current", "previous"):
        period = payload[name]
        if period is None:
            continue
        for line, value in period["lines"].items():
            writer.writerow([name, period["start"], period["end"], payload["branch"], payload["currency"],
                             line, value["amount"], value["state"], value["count"], value["unknown"]])
            count += 1
    response = HttpResponse(buffer.getvalue(), content_type="text/csv; charset=utf-8")
    response["Content-Disposition"] = 'attachment; filename="accrual-profit-loss.csv"'
    write_audit_log(request, AuditLog.Actions.CREATE, business, business=business, metadata={
        "kind": "export", "entity_type": "analytics_report", "report": "profit_loss", "count": count,
    })
    return response


@api_view(["GET"])
@permission_classes([IsAuthenticated])
def profit_loss_report(request):
    form = ProfitLossScope(data=request.query_params)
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
    payload = accrual_profit_loss(business, start=start, end=end, branch=branch, compare=data["compare"],
                                  show_materials=catalog_allowed(request.user, business, Actions.VIEW))
    payload.update({"branch": branch, "currency": business.currency})
    payload["revision"] = canonical_request_hash([business.pk, payload])
    payload["branches"] = branches
    if "export_revision" in data:
        if payload["revision"] != data["export_revision"]:
            raise ProfitLossChanged()
        response = _export(request, business, payload)
    else:
        response = Response(payload)
    response["Cache-Control"] = "private, no-store"
    return response
