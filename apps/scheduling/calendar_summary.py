from datetime import datetime, time

from django.db.models import Count
from django.db.models.functions import TruncDate
from django.utils import timezone
from rest_framework import serializers

from apps.scheduling.models import Appointment


class CalendarSummaryQuery(serializers.Serializer):
    business = serializers.IntegerField(min_value=1)
    start_from = serializers.DateField()
    start_to = serializers.DateField()
    service = serializers.IntegerField(min_value=1, required=False)
    resource = serializers.IntegerField(min_value=1, required=False)
    branch = serializers.IntegerField(min_value=1, required=False)
    status = serializers.ChoiceField(choices=Appointment.Statuses.choices, required=False)
    include_statuses = serializers.BooleanField(default=False)

    def validate(self, attrs):
        days = (attrs["start_to"] - attrs["start_from"]).days
        if not 1 <= days <= 366:
            raise serializers.ValidationError({"start_to": "Select 1 to 366 days; end is exclusive."})
        if attrs["include_statuses"] and days > 42:
            raise serializers.ValidationError({"start_to": "Select at most 42 days for daily status counts."})
        return attrs


def calendar_summary(queryset, *, filters, zone):
    """Count accessible records by their local start day, never by overlap days."""
    start = timezone.make_aware(datetime.combine(filters["start_from"], time.min), zone)
    end = timezone.make_aware(datetime.combine(filters["start_to"], time.min), zone)
    records = queryset.filter(is_archived=False, start_at__gte=start, start_at__lt=end).order_by().annotate(
        day=TruncDate("start_at", tzinfo=zone),
    )
    if filters.get("include_statuses"):
        from apps.medical.appointment_lifecycle import appointment_visit_statuses

        appointments = list(records.select_related(None).only("id", "status", "is_archived").order_by("day", "pk").distinct())
        visit_states = appointment_visit_statuses(appointments)
        by_day = {}
        for appointment in appointments:
            date = appointment.day.isoformat()
            entry = by_day.setdefault(date, {"date": date, "appointments": 0, "statuses": {}})
            status = "visit_in_progress" if visit_states.get(appointment.pk) == "in_progress" else appointment.status
            entry["appointments"] += 1
            entry["statuses"][status] = entry["statuses"].get(status, 0) + 1
        days = list(by_day.values())
    else:
        rows = records.values("day").annotate(appointments=Count("pk", distinct=True)).order_by("day")
        days = [{"date": row["day"].isoformat(), "appointments": row["appointments"]} for row in rows]
    return {
        "start_from": filters["start_from"].isoformat(),
        "start_to": filters["start_to"].isoformat(),
        "timezone": str(zone),
        "days": days,
        "total": sum(day["appointments"] for day in days),
    }
