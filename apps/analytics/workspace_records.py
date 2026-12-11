"""Paginated members of the historical appointment cohort shown by analytics."""
from rest_framework import serializers
from rest_framework.decorators import api_view, permission_classes
from rest_framework.pagination import PageNumberPagination
from rest_framework.permissions import IsAuthenticated

from apps.analytics.crm_metrics import _scoped, _visible_performance_members
from apps.analytics.views import _resolve_business
from apps.analytics.workspace import (
    _bounds, _during, can_view_service_estimate, lead_conversion_cohort, won_deals_in_period, workspace_period,
)
from apps.businesses.access import Actions, Resources, assert_can
from apps.businesses.capabilities import assert_resource_enabled
from apps.core.client_projection import ClientProjectionMixin
from apps.crm.models import Deal
from apps.leads.models import Lead
from apps.scheduling.models import Appointment
from apps.scheduling.record_workspace import PLANNED_STATUSES
from apps.scheduling.valuation import appointment_price_expression


class WorkspaceRecordQuery(serializers.Serializer):
    metric = serializers.ChoiceField(choices=("total", "completed", "cancelled", "no_show", "planned"), default="total")
    source = serializers.ChoiceField(choices=Appointment.Sources.choices, required=False)
    service = serializers.IntegerField(min_value=1, max_value=9223372036854775807, required=False)
    without_service = serializers.BooleanField(default=False)
    responsible_user = serializers.IntegerField(min_value=1, max_value=9223372036854775807, required=False)
    service_estimate = serializers.BooleanField(default=False)
    page = serializers.IntegerField(min_value=1, required=False)
    page_size = serializers.IntegerField(min_value=1, max_value=100, required=False)

    def validate(self, attrs):
        if attrs.get("without_service") and "service" in attrs:
            raise serializers.ValidationError({"without_service": "Select a service or visits without a service."})
        if attrs["service_estimate"] and attrs["metric"] != "completed":
            raise serializers.ValidationError({"service_estimate": "Select completed visits to see their service estimates."})
        return attrs


class WorkspaceRecordSerializer(ClientProjectionMixin, serializers.ModelSerializer):
    client_name = serializers.CharField(source="client.full_name", read_only=True)
    service_name = serializers.CharField(source="service.name", read_only=True)
    responsible_user_name = serializers.SerializerMethodField()

    class Meta:
        model = Appointment
        fields = ("id", "client", "client_name", "service", "service_name", "start_at", "end_at",
                  "status", "source", "responsible_user", "responsible_user_name", "is_archived")
        read_only_fields = fields

    def get_responsible_user_name(self, obj):
        user = obj.responsible_user
        return (user.full_name or user.email) if user else ""


class WorkspaceRecordPagination(PageNumberPagination):
    page_size = 25
    page_size_query_param = "page_size"
    max_page_size = 100


class WorkspaceEntityQuery(serializers.Serializer):
    kind = serializers.ChoiceField(choices=("converted_leads", "won_deals"))
    page = serializers.IntegerField(min_value=1, required=False)
    page_size = serializers.IntegerField(min_value=1, max_value=100, required=False)


def workspace_records(business, *, user, start_date, end_date, filters):
    records = _scoped(Appointment.objects.filter(business=business), user, business, Resources.APPOINTMENTS)
    records = _during(records, "start_at", _bounds(business, start_date, end_date))
    metric = filters["metric"]
    if metric == "planned":
        records = records.filter(status__in=PLANNED_STATUSES)
    elif metric != "total":
        records = records.filter(status=metric)
    if "responsible_user" in filters:
        if not _visible_performance_members(business=business, user=user).filter(user_id=filters["responsible_user"]).exists():
            raise serializers.ValidationError({"responsible_user": "Member is not available in this report."})
        records = records.filter(responsible_user_id=filters["responsible_user"])
    if "service" in filters:
        records = records.filter(service_id=filters["service"])
    elif filters.get("without_service"):
        records = records.filter(service_id__isnull=True)
    if "source" in filters:
        records = records.filter(source=filters["source"])
    return records.select_related("business", "client", "service", "responsible_user").distinct().order_by("start_at", "pk")


@api_view(["GET"])
@permission_classes([IsAuthenticated])
def report_records(request):
    business = _resolve_business(request)
    for resource in (Resources.ANALYTICS, Resources.APPOINTMENTS):
        assert_resource_enabled(business, resource)
        assert_can(request.user, business, resource, Actions.VIEW)
    start, end = workspace_period(business, request.query_params)
    query = WorkspaceRecordQuery(data=request.query_params)
    query.is_valid(raise_exception=True)
    records = workspace_records(business, user=request.user, start_date=start, end_date=end,
                                filters=query.validated_data)
    with_estimate = query.validated_data["service_estimate"] and can_view_service_estimate(request.user, business)
    if with_estimate:
        records = records.annotate(service_estimate=appointment_price_expression())
    paginator = WorkspaceRecordPagination()
    page = paginator.paginate_queryset(records, request)
    rows = WorkspaceRecordSerializer(page, many=True, context={"request": request}).data
    if with_estimate:
        for row, record in zip(rows, page):
            row["service_estimate"] = format(record.service_estimate, ".2f") if record.service_estimate is not None else None
    response = paginator.get_paginated_response(rows)
    response.data["period"] = {"start": start.isoformat(), "end": end.isoformat(), "timezone": business.timezone}
    return response


@api_view(["GET"])
@permission_classes([IsAuthenticated])
def report_crm_entities(request):
    business = _resolve_business(request)
    query = WorkspaceEntityQuery(data=request.query_params)
    query.is_valid(raise_exception=True)
    kind = query.validated_data["kind"]
    resources = [Resources.ANALYTICS, Resources.DEALS]
    if kind == "converted_leads":
        resources.append(Resources.LEADS)
    for resource in resources:
        assert_resource_enabled(business, resource)
        assert_can(request.user, business, resource, Actions.VIEW)
    bounds = _bounds(business, *workspace_period(business, request.query_params))
    deals = _scoped(Deal.objects.filter(business=business), request.user, business, Resources.DEALS)
    if kind == "converted_leads":
        leads = _scoped(Lead.objects.filter(business=business), request.user, business, Resources.LEADS)
        rows = lead_conversion_cohort(leads, deals, bounds).filter(has_deal=True).order_by("created_at", "pk")
        data = rows.values("id", "created_at")
    else:
        rows = won_deals_in_period(deals, bounds).order_by("won_at", "pk")
        data = rows.values("id", "title", "won_at")
    paginator = WorkspaceRecordPagination()
    return paginator.get_paginated_response(paginator.paginate_queryset(data, request))
