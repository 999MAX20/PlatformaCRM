import csv
import io

from django.http import HttpResponse
from rest_framework import serializers
from rest_framework.decorators import api_view, permission_classes
from rest_framework.exceptions import APIException, ValidationError
from rest_framework.permissions import IsAuthenticated
from rest_framework.response import Response

from apps.analytics.workspace import workspace_period
from apps.branches.access import accessible_branches
from apps.businesses.access import Actions
from apps.core.audit import write_audit_log
from apps.core.csv_safety import safe_csv_cell
from apps.core.idempotency import canonical_request_hash
from apps.core.models import AuditLog
from apps.payments.financial_periods import scoped_period_business
from apps.payments.period_views import PeriodScope
from apps.scheduling.models import Appointment
from .stock import assert_catalog
from .visit_cost_report import material_visit_costs


PART_FIELDS = ("movement", "date", "material", "unit", "quantity", "lot", "receipt", "unit_cost", "cost")
NUMERIC = {"quantity", "unit_cost", "cost"}


class CostScope(PeriodScope):
    start = serializers.DateField(required=False)
    end = serializers.DateField(required=False)
    branch = serializers.IntegerField(min_value=1, max_value=9223372036854775807, required=False)
    visit = serializers.IntegerField(min_value=1, max_value=9223372036854775807, required=False)
    status = serializers.ChoiceField(("known", "partial", "unknown"), required=False)
    export_revision = serializers.RegexField(r"^[0-9a-f]{64}$", required=False)


class CostsChanged(APIException):
    status_code = 409
    default_detail = "Refresh the cost report before downloading."


def _csv(payload):
    buffer = io.StringIO()
    writer = csv.writer(buffer)
    writer.writerow(["start", "end", "coverage", "currency", "visit", "branch", "status", *PART_FIELDS])
    count = 0
    for row in payload["rows"]:
        for part in row["parts"]:
            writer.writerow([payload["start"], payload["end"], payload["coverage"], payload["currency"],
                row["visit"], row["branch"], row["status"], *(
                    part[key] if key in NUMERIC else safe_csv_cell(part[key])
                    for key in PART_FIELDS
                )])
            count += 1
    response = HttpResponse(buffer.getvalue(), content_type="text/csv; charset=utf-8")
    response["Content-Disposition"] = 'attachment; filename="finance-material-costs.csv"'
    return response, count


@api_view(["GET"])
@permission_classes([IsAuthenticated])
def visit_cost_report(request):
    form = CostScope(data=request.query_params)
    form.is_valid(raise_exception=True)
    data = form.validated_data
    business = scoped_period_business(request.user, data["business"])
    assert_catalog(request.user, business, Actions.VIEW)
    start, end = workspace_period(business, data)
    branches = list(accessible_branches(request.user, business).order_by("name", "pk").values("id", "name"))
    branch, visit, status = data.get("branch"), data.get("visit"), data.get("status")
    if branch is not None and not any(row["id"] == branch for row in branches):
        raise ValidationError({"branch": "Select an available branch."})
    if visit is not None and not Appointment.objects.filter(pk=visit, business=business).exists():
        raise ValidationError({"visit": "Select an available visit."})
    payload = material_visit_costs(business, start=start, end=end, branch=branch, visit=visit, status=status)
    payload.update({"branches": branches, "start": start.isoformat(), "end": end.isoformat(), "currency": "KZT"})
    payload["revision"] = canonical_request_hash([business.pk, branch, visit, status, payload])
    if "export_revision" in data:
        if payload["state"] != "ready" or payload["revision"] != data["export_revision"]:
            raise CostsChanged()
        response, count = _csv(payload)
        write_audit_log(request, AuditLog.Actions.CREATE, business, business=business, metadata={
            "kind": "export", "entity_type": "analytics_report", "report": "material_costs", "count": count,
        })
    else:
        response = Response(payload)
    response["Cache-Control"] = "private, no-store"
    return response
