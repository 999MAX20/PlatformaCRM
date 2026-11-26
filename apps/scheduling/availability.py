from datetime import datetime, time, timedelta
from zoneinfo import ZoneInfo

from django.db import transaction
from django.utils import timezone
from rest_framework.exceptions import ValidationError

from apps.core.domain_errors import ScheduleConflict
from apps.businesses.models import Business
from apps.scheduling.models import Appointment, Resource, ScheduleException, WorkingHours


SLOT_STEP_MINUTES = 30


def require_booking_specialist(business, resource):
    if resource is None or not Resource.objects.filter(
        pk=resource.pk, business=business, is_active=True, retired_at__isnull=True, resource_type=Resource.ResourceTypes.STAFF,
    ).exists():
        raise ValidationError({"resource": "Select an active specialist from this business."})


WORKING_HOURS_PRESETS = {
    "weekdays_9_18": {
        "label": "Пн-Пт 09:00-18:00, Сб-Вс выходной",
        "start": time(9, 0),
        "end": time(18, 0),
        "working_days": {0, 1, 2, 3, 4},
    },
    "daily_9_20": {
        "label": "Ежедневно 09:00-20:00",
        "start": time(9, 0),
        "end": time(20, 0),
        "working_days": {0, 1, 2, 3, 4, 5, 6},
    },
    "mon_sat_9_18": {
        "label": "Пн-Сб 09:00-18:00, Вс выходной",
        "start": time(9, 0),
        "end": time(18, 0),
        "working_days": {0, 1, 2, 3, 4, 5},
    },
}


def business_zone(business):
    try:
        return ZoneInfo(business.timezone)
    except Exception:
        return ZoneInfo("UTC")


def _working_hours_for(business, weekday, resource=None, date=None):
    if resource:
        if date is not None:
            exception = ScheduleException.objects.filter(business=business, resource=resource, date=date).first()
            if exception:
                return exception
        resource_hours = WorkingHours.objects.filter(
            business=business,
            resource=resource,
            weekday=weekday,
        ).first()
        if resource_hours:
            return resource_hours

    return WorkingHours.objects.filter(
        business=business,
        resource__isnull=True,
        weekday=weekday,
    ).first()


def _overlaps(start, end, busy_start, busy_end):
    return start < busy_end and end > busy_start


def _working_window(business, date, resource, branch):
    hours = _working_hours_for(business, date.weekday(), resource=resource, date=date)
    if not hours or hours.is_day_off:
        return None
    start, end = hours.start_time, hours.end_time
    if branch is not None and branch.uses_business_defaults:
        opening = _working_hours_for(business, date.weekday())
        if not opening or opening.is_day_off:
            return None
        start, end = max(start, opening.start_time), min(end, opening.end_time)
    return (start, end) if start < end else None


def apply_working_hours_preset(business, preset_key, resource=None):
    if preset_key not in WORKING_HOURS_PRESETS:
        raise ValueError("Unknown working hours preset.")
    if resource and resource.business_id != business.id:
        raise ValueError("Resource must belong to the selected business.")

    preset = WORKING_HOURS_PRESETS[preset_key]
    updated = []
    with transaction.atomic():
        Business.objects.select_for_update().get(pk=business.pk)
        for weekday in range(7):
            hours, _ = WorkingHours.objects.update_or_create(
                business=business,
                resource=resource,
                weekday=weekday,
                defaults={
                    "start_time": preset["start"],
                    "end_time": preset["end"],
                    "is_day_off": weekday not in preset["working_days"],
                },
            )
            updated.append(hours)
    return updated


def get_available_slots(business, service, date, resource=None, after_time=None, exclude_appointment=None, branch=None):
    if service.business_id != business.id:
        raise ValueError("Service must belong to the selected business.")
    if resource and resource.business_id != business.id:
        raise ValueError("Resource must belong to the selected business.")
    if resource is None:
        return []
    require_booking_specialist(business, resource)

    from apps.branches.schedule import resolve_branch, branch_available_slots
    branch = resolve_branch(business, branch)
    if branch is not None and not branch.uses_business_defaults:
        slots = branch_available_slots(business, service, date, resource=resource, branch=branch,
                                       after_time=after_time, exclude_appointment=exclude_appointment)
        from apps.branches.schedule import booking_terms
        from .resource_booking import filter_resource_slots
        _, minutes, _ = booking_terms(business, service, resource, branch, appointment=exclude_appointment)
        from apps.integrations.google_calendar_availability import filter_slots
        slots = filter_slots(business, resource, slots, minutes)
        return filter_resource_slots(business, service, branch, slots, minutes, exclude_appointment=exclude_appointment)

    from apps.branches.schedule import resource_absent
    if resource_absent(resource, date, branch):
        return []
    window = _working_window(business, date, resource, branch)
    if window is None:
        return []

    tz = business_zone(business)
    day_start = timezone.make_aware(datetime.combine(date, window[0]), tz)
    day_end = timezone.make_aware(datetime.combine(date, window[1]), tz)

    if after_time:
        if isinstance(after_time, datetime):
            threshold = after_time if timezone.is_aware(after_time) else timezone.make_aware(after_time, tz)
        elif isinstance(after_time, time):
            threshold = timezone.make_aware(datetime.combine(date, after_time), tz)
        else:
            raise ValueError("after_time must be a time or datetime instance.")
        day_start = max(day_start, threshold)

    from apps.branches.schedule import booking_terms
    _, minutes, _ = booking_terms(business, service, resource, branch, appointment=exclude_appointment)
    duration = timedelta(minutes=minutes)
    step = timedelta(minutes=SLOT_STEP_MINUTES)
    busy_query = Appointment.objects.filter(
        business=business,
        start_at__lt=day_end,
        end_at__gt=day_start,
    ).exclude(status__in=[Appointment.Statuses.CANCELLED, Appointment.Statuses.RESCHEDULED])
    if resource:
        busy_query = busy_query.filter(resource=resource)
    if exclude_appointment:
        busy_query = busy_query.exclude(pk=exclude_appointment.pk)

    busy_intervals = list(busy_query.values_list("start_at", "end_at"))
    slots = []
    current = day_start
    while current + duration <= day_end:
        slot_end = current + duration
        if not any(_overlaps(current, slot_end, busy_start, busy_end) for busy_start, busy_end in busy_intervals):
            slots.append(current)
        current += step

    from .resource_booking import filter_resource_slots
    from apps.integrations.google_calendar_availability import filter_slots
    slots = filter_slots(business, resource, slots, minutes)
    return filter_resource_slots(business, service, branch, slots, minutes, exclude_appointment=exclude_appointment)


def validate_appointment_availability(business, service, start_at, resource=None, exclude_appointment=None, branch=None):
    if service.business_id != business.id:
        raise ValueError("Service must belong to the selected business.")
    if resource and resource.business_id != business.id:
        raise ValueError("Resource must belong to the selected business.")
    require_booking_specialist(business, resource)

    from apps.branches.schedule import resolve_branch, validate_branch_slot
    branch = resolve_branch(business, branch)
    if branch is not None and not branch.uses_business_defaults:
        if timezone.is_naive(start_at):
            start_at = timezone.make_aware(start_at, business_zone(business))
        end_at = validate_branch_slot(business, service, start_at, resource=resource, branch=branch,
                                     exclude_appointment=exclude_appointment)
        from .resource_booking import validate_resource_availability
        validate_resource_availability(business, service, branch, start_at, end_at, exclude_appointment=exclude_appointment)
        from apps.integrations.google_calendar_availability import validate_slot
        validate_slot(business, resource, start_at, end_at)
        return end_at

    tz = business_zone(business)
    if timezone.is_naive(start_at):
        start_at = timezone.make_aware(start_at, tz)

    local_start = start_at.astimezone(tz)
    from apps.branches.schedule import resource_absent
    if resource_absent(resource, local_start.date(), branch):
        raise ScheduleConflict(errors={"start_at": "The specialist is unavailable on this date."})
    from apps.branches.schedule import booking_terms
    _, minutes, _ = booking_terms(business, service, resource, branch, appointment=exclude_appointment)
    duration = timedelta(minutes=minutes)
    end_at = start_at + duration

    window = _working_window(business, local_start.date(), resource, branch)
    if window is None:
        raise ScheduleConflict(
            "The requested appointment time is outside working hours.",
            errors={"start_at": "Select a time inside configured working hours."},
        )

    day_start = timezone.make_aware(datetime.combine(local_start.date(), window[0]), tz)
    day_end = timezone.make_aware(datetime.combine(local_start.date(), window[1]), tz)
    local_end = end_at.astimezone(tz)
    if local_start < day_start or local_end > day_end:
        raise ScheduleConflict(
            "The requested appointment time is outside working hours.",
            errors={"start_at": "Select a time inside configured working hours."},
        )

    busy_query = Appointment.objects.filter(
        business=business,
        start_at__lt=end_at,
        end_at__gt=start_at,
    ).exclude(status__in=[Appointment.Statuses.CANCELLED, Appointment.Statuses.RESCHEDULED])
    if resource:
        busy_query = busy_query.filter(resource=resource)
    if exclude_appointment:
        busy_query = busy_query.exclude(pk=exclude_appointment.pk)
    if busy_query.exists():
        raise ScheduleConflict(
            errors={"start_at": "Select another available time."}
        )

    from .resource_booking import validate_resource_availability
    validate_resource_availability(business, service, branch, start_at, end_at, exclude_appointment=exclude_appointment)
    from apps.integrations.google_calendar_availability import validate_slot
    validate_slot(business, resource, start_at, end_at)
    return end_at
