import csv
import io

from django.http import HttpResponse
from rest_framework import serializers
from rest_framework.decorators import api_view, permission_classes
from rest_framework.exceptions import APIException, PermissionDenied
from rest_framework.permissions import IsAuthenticated
from rest_framework.response import Response

from apps.branches.access import assert_all_branch_access
from apps.businesses.access import Actions, Resources, can
from apps.businesses.capabilities import resource_is_enabled
from apps.businesses.models import RolePermission
from apps.core.audit import write_audit_log
from apps.core.csv_safety import safe_csv_cell
from apps.core.idempotency import canonical_request_hash
from apps.core.models import AuditLog
from apps.integrations.models import BusinessConnector
from apps.payments.period_views import PeriodScope
from apps.payments.selectors import payment_business
from .finance_sources_report import OPERATIONAL_FILTERS, finance_sources
from .workspace import workspace_period


class FinanceSourceScope(PeriodScope):
    start = serializers.DateField(required=False)
    end = serializers.DateField(required=False)
    provider = serializers.ChoiceField(BusinessConnector.Providers.values, required=False)
    status = serializers.ChoiceField(BusinessConnector.Statuses.values, required=False)
    operation = serializers.ChoiceField(tuple(OPERATIONAL_FILTERS), required=False)
    export_revision = serializers.RegexField(r"^[0-9a-f]{64}$", required=False)


class FinanceSourcesChanged(APIException):
    status_code = 409
    default_detail = "Refresh the sources report before downloading."


def _finance_sources_business(actor, business_id):
    business = payment_business(actor, business_id)
    for resource in (Resources.ANALYTICS, Resources.INTEGRATIONS):
        permission = can(actor, business, resource, Actions.VIEW)
        if not (resource_is_enabled(business, resource) and permission.allowed
                and permission.scope == RolePermission.Scopes.BUSINESS):
            raise PermissionDenied("Network analytics and integration access is required.")
    assert_all_branch_access(actor, business)
    return business


def _csv(payload):
    details = ("id", "name", "provider", "status", "health_status", "health_at", "sync_status", "sync_at", "pending")
    buffer = io.StringIO()
    writer = csv.writer(buffer)
    operation_column = ["operation"] if "operation" in payload else []
    writer.writerow(["start", "end", "source_mode", "selected_connector", "accounting_state",
                     "accounting_reason", "verified_at", *operation_column, *details])
    base = [payload["start"], payload["end"], payload["source_mode"], payload["selected_connector"],
            payload["accounting"]["state"], payload["accounting"]["reason"], payload["accounting"]["verified_at"]]
    if operation_column:
        base.append(payload["operation"])
    writer.writerow(base + [None] * len(details))
    for row in payload["rows"]:
        writer.writerow(base + [safe_csv_cell(row[key]) for key in details])
    response = HttpResponse(buffer.getvalue(), content_type="text/csv; charset=utf-8")
    response["Content-Disposition"] = 'attachment; filename="finance-sources.csv"'
    return response


@api_view(["GET"])
@permission_classes([IsAuthenticated])
def finance_sources_view(request):
    form = FinanceSourceScope(data=request.query_params)
    form.is_valid(raise_exception=True)
    data = form.validated_data
    business = _finance_sources_business(request.user, data["business"])
    start, end = workspace_period(business, data)
    provider, status = data.get("provider"), data.get("status")
    operation = data.get("operation")
    payload = finance_sources(business, request.user, start=start, end=end, provider=provider, status=status,
                              operation=operation)
    payload.update({"start": start.isoformat(), "end": end.isoformat()})
    if operation is not None:
        payload["operation"] = operation
    payload["revision"] = canonical_request_hash([business.pk, provider, status, payload])
    if "export_revision" in data:
        if payload["revision"] != data["export_revision"]:
            raise FinanceSourcesChanged()
        response = _csv(payload)
        write_audit_log(request, AuditLog.Actions.CREATE, business, business=business, metadata={
            "kind": "export", "entity_type": "analytics_report", "report": "finance_sources", "count": len(payload["rows"]),
        })
    else:
        response = Response(payload)
    response["Cache-Control"] = "private, no-store"
    return response
