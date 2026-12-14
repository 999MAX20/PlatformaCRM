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
from apps.clients.models import Client
from apps.core.audit import write_audit_log
from apps.core.csv_safety import safe_csv_cell
from apps.core.idempotency import canonical_request_hash
from apps.core.models import AuditLog
from apps.payments.financial_periods import scoped_period_business
from apps.payments.period_views import PeriodScope
from apps.scheduling.models import Appointment, Resource
from apps.services.models import Service
from .stock import assert_catalog
from .visit_cost_report import add_period_usage, add_visit_revenue, material_visit_costs


PART_FIELDS = ("movement", "date", "material", "unit", "quantity", "lot", "receipt", "unit_cost", "cost", "kind", "source_movement")
NUMERIC = {"quantity", "unit_cost", "cost"}
FILTER_FIELDS = ("branch", "visit", "client", "specialist", "service", "room", "status")
ROOM_TYPES = (Resource.ResourceTypes.ROOM, Resource.ResourceTypes.HALL, Resource.ResourceTypes.BOX)


class CostScope(PeriodScope):
    start = serializers.DateField(required=False)
    end = serializers.DateField(required=False)
    branch = serializers.IntegerField(min_value=1, max_value=9223372036854775807, required=False)
    visit = serializers.IntegerField(min_value=1, max_value=9223372036854775807, required=False)
    client = serializers.IntegerField(min_value=1, max_value=9223372036854775807, required=False)
    specialist = serializers.IntegerField(min_value=1, max_value=9223372036854775807, required=False)
    service = serializers.IntegerField(min_value=1, max_value=9223372036854775807, required=False)
    room = serializers.IntegerField(min_value=1, max_value=9223372036854775807, required=False)
    status = serializers.ChoiceField(("known", "partial", "unknown"), required=False)
    export_revision = serializers.RegexField(r"^[0-9a-f]{64}$", required=False)


class CostsChanged(APIException):
    status_code = 409
    default_detail = "Refresh the cost report before downloading."


def _csv(payload):
    buffer = io.StringIO()
    writer = csv.writer(buffer)
    writer.writerow(["start", "end", "coverage", "currency", "visit", "branch", "status", *PART_FIELDS,
                     *(f"filter_{key}" for key in FILTER_FIELDS), "visit_recognized_revenue", "visit_revenue_fact_count",
                     "material_id", "material_period_quantity", "visit_known_cost", "report_cost_status",
                     "report_known_cost", "report_total_cost"])
    count = 0
    for row in payload["rows"]:
        # Write a material's net quantity just once, even across multiple lots.
        usage = {(item["material_id"], item["unit"]): item["quantity"] for item in row["period_usage"]}
        for index, part in enumerate(row["parts"]):
            writer.writerow([payload["start"], payload["end"], payload["coverage"], payload["currency"],
                row["visit"], row["branch"], row["status"], *(
                    part[key] if key in NUMERIC else safe_csv_cell(part[key])
                    for key in PART_FIELDS
                ), *(payload["filters"][key] for key in FILTER_FIELDS),
                row["recognized_revenue"] if index == 0 else None, row["revenue_fact_count"] if index == 0 else None,
                part["material_id"], usage.pop((part["material_id"], part["unit"]), None),
                row["known_cost"] if index == 0 else None, payload["cost_status"],
                payload["known_cost"] if count == 0 else None, payload["total_cost"] if count == 0 else None])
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
    filters = {key: data.get(key) for key in FILTER_FIELDS}
    if filters["branch"] is not None and not any(row["id"] == filters["branch"] for row in branches):
        raise ValidationError({"branch": "Select an available branch."})
    resources = Resource.objects.filter(business=business)
    specialists = resources.filter(resource_type=Resource.ResourceTypes.STAFF)
    rooms = resources.filter(resource_type__in=ROOM_TYPES)
    services = Service.objects.filter(business=business)
    for field, choices in (("visit", Appointment.objects.filter(business=business)),
        ("client", Client.objects.filter(business=business)), ("specialist", specialists),
        ("room", rooms), ("service", services)):
        if filters[field] is not None and not choices.filter(pk=filters[field]).exists():
            raise ValidationError({field: "Select a record available to this business."})
    payload = material_visit_costs(business, start=start, end=end, **filters)
    if payload["state"] == "ready":
        add_period_usage(payload)
        add_visit_revenue(business, payload["rows"], start=start, end=end, branch=filters["branch"])
    payload.update({"start": start.isoformat(), "end": end.isoformat(), "currency": "KZT", "filters": filters})
    payload["revision"] = canonical_request_hash([business.pk, payload])
    if "export_revision" in data:
        if payload["state"] != "ready" or payload["revision"] != data["export_revision"]:
            raise CostsChanged()
        response, count = _csv(payload)
        write_audit_log(request, AuditLog.Actions.CREATE, business, business=business, metadata={
            "kind": "export", "entity_type": "analytics_report", "report": "material_costs", "count": count,
        })
    else:
        payload.update({"branches": branches, "specialists": list(specialists.order_by("name", "pk").values("id", "name")),
                        "services": list(services.order_by("name", "pk").values("id", "name")),
                        "rooms": list(rooms.order_by("name", "pk").values("id", "name"))})
        response = Response(payload)
    response["Cache-Control"] = "private, no-store"
    return response
