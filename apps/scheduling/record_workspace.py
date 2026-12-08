from datetime import datetime

from django.db.models import Count, F
from django.utils import timezone
from rest_framework import serializers
from rest_framework.pagination import PageNumberPagination

from apps.core.client_projection import client_search_q, client_relation_q


PLANNED_STATUSES = ("created", "confirmed", "rescheduled")


class RecordWorkspaceQuery(serializers.Serializer):
    business = serializers.IntegerField(min_value=1)
    branch = serializers.IntegerField(min_value=1, required=False)
    resource = serializers.IntegerField(min_value=1, required=False)
    physical_resource = serializers.IntegerField(min_value=1, max_value=2 ** 63 - 1, required=False)
    service = serializers.IntegerField(min_value=1, required=False)
    client = serializers.IntegerField(min_value=1, required=False)
    responsible_user = serializers.IntegerField(min_value=1, required=False)
    my_practice = serializers.BooleanField(required=False)
    q = serializers.CharField(max_length=200, required=False, allow_blank=True)
    attention = serializers.ChoiceField(choices=("pending_result",), required=False)
    workflow = serializers.ChoiceField(choices=("planned", "completed", "cancelled", "no_show", "not_cancelled"), required=False)
    confirmed = serializers.BooleanField(required=False)
    ordering = serializers.ChoiceField(choices=("start_at", "-start_at"), default="start_at")
    start_from = serializers.DateField(required=False)
    start_to = serializers.DateField(required=False)
    from_time = serializers.TimeField(input_formats=["%H:%M"], required=False)
    to_time = serializers.TimeField(input_formats=["%H:%M"], required=False)
    page = serializers.IntegerField(min_value=1, required=False)
    page_size = serializers.IntegerField(min_value=1, max_value=100, required=False)

    def validate(self, attrs):
        if attrs.get("start_from") and attrs.get("start_to") and attrs["start_from"] >= attrs["start_to"]:
            raise serializers.ValidationError({"start_to": "End must be after start (exclusive)."})
        if "from_time" in attrs or "to_time" in attrs:
            first, last = attrs.get("start_from"), attrs.get("start_to")
            start, stop = attrs.get("from_time"), attrs.get("to_time")
            if first is None or last is None or (last - first).days != 1 or start is None or stop is None or start >= stop:
                raise serializers.ValidationError({"to_time": "Select an ordered time window for one day."})
        return attrs


class RecordWorkspacePagination(PageNumberPagination):
    page_size = 25
    page_size_query_param = "page_size"
    max_page_size = 100


def overlap_interval(queryset, starts, ends):
    return queryset.filter(end_at__gt=starts, start_at__lt=ends)


def record_workspace(queryset, *, actor, filters, zone=None):
    """Apply workspace filters to an already tenant/object/branch-scoped queryset."""
    if "from_time" in filters:
        day = filters["start_from"]
        queryset = overlap_interval(queryset, datetime.combine(day, filters["from_time"], tzinfo=zone),
                                    datetime.combine(day, filters["to_time"], tzinfo=zone))
    if filters.get("physical_resource"):
        queryset = queryset.filter(
            reserved_resources__resource_id=filters["physical_resource"],
            reserved_resources__resource__business_id=F("business_id"),
            reserved_resources__resource__resource_type__in=("room", "equipment"),
        ).distinct()
    if filters.get("q"):
        queryset = queryset.filter(client_search_q(actor, filters["q"]))
    if filters.get("client"):
        queryset = queryset.filter(client_relation_q(actor), client_id=filters["client"])
    if filters.get("attention") == "pending_result":
        queryset = queryset.filter(status__in=PLANNED_STATUSES, end_at__lte=timezone.now())
    if filters.get("responsible_user"):
        queryset = queryset.filter(responsible_user_id=filters["responsible_user"])
    if filters.get("my_practice"):
        queryset = queryset.filter(resource__linked_user_id=actor.pk, resource__business_id=F("business_id"))
    if "confirmed" in filters:
        queryset = (queryset.filter(status="confirmed") if filters["confirmed"]
                    else queryset.exclude(status="confirmed"))
    counts = {row["status"]: row["count"] for row in queryset.order_by().values("status").annotate(count=Count("pk", distinct=True))}
    summary = {"planned": sum(counts.get(status, 0) for status in PLANNED_STATUSES),
               **{status: counts.get(status, 0) for status in ("completed", "cancelled", "no_show")}}
    workflow = filters.get("workflow")
    if workflow == "not_cancelled":
        queryset = queryset.exclude(status="cancelled")
    elif workflow:
        queryset = queryset.filter(status__in=PLANNED_STATUSES) if workflow == "planned" else queryset.filter(status=workflow)
    ordering = filters["ordering"]
    return queryset.order_by(ordering, "-pk" if ordering.startswith("-") else "pk"), summary
