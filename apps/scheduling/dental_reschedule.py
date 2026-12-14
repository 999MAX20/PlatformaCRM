"""Dental calendar intervals. The write path repeats the checks under the business lock."""
from datetime import timedelta

from django.utils import timezone
from rest_framework.exceptions import ValidationError

from apps.branches.schedule import booking_terms, day_intervals, room_shift_matches
from apps.businesses.models import Business
from apps.core.domain_errors import InvalidTransition, ScheduleConflict
from .availability import business_zone, dental_booking_slot_options, get_available_slots
from .models import Appointment, Resource
from .resource_booking import ResourceAvailability, filter_resource_slots, reschedule_resources


def assert_visit_not_started(appointment):
    from apps.medical.models import MedicalEncounter

    if MedicalEncounter.objects.filter(business_id=appointment.business_id, appointment=appointment).exists():
        raise InvalidTransition("The clinical visit has already started.")


def _duration(appointment, branch, resource, minutes):
    if (appointment.business.business_type != Business.BusinessTypes.DENTISTRY or not branch or not resource
            or resource.business_id != appointment.business_id or branch.business_id != appointment.business_id
            or resource.archived_at or not resource.is_active or resource.retired_at):
        raise ValidationError({"resource": "Select an active dental specialist and branch."})
    if (appointment.is_archived or appointment.status not in (
            Appointment.Statuses.CREATED, Appointment.Statuses.CONFIRMED, Appointment.Statuses.RESCHEDULED)):
        raise InvalidTransition("This appointment cannot be rescheduled.")
    assert_visit_not_started(appointment)
    if not str(minutes).isascii() or not str(minutes).isdecimal() or len(str(minutes)) > 4:
        raise ValidationError({"duration_minutes": "Provide a duration in minutes."})
    minutes = int(minutes)
    if not 15 <= minutes < 1440 or minutes % 15:
        raise ValidationError({"duration_minutes": "Choose a same-day interval in 15-minute steps."})
    return minutes


def _room_optional(appointment, branch, resource, day):
    # Older service appointments can have an unassigned shift and no room reservation.
    if any(item.get("room") for item in day_intervals(branch, resource, date=day)):
        return False
    if appointment.reserved_resources.filter(resource__resource_type="room").exclude(
            resource_id=appointment.second_room_id).exists():
        return False
    return branch.uses_business_defaults or bool(appointment.service_id and not appointment.service.requires_room)


def editable_slots(*, appointment, branch, resource, day, minutes):
    minutes = _duration(appointment, branch, resource, minutes)
    business, service = appointment.business, appointment.service
    booking_terms(business, service, resource, branch, appointment=appointment)
    if resource.pk == appointment.second_resource_id:
        return []
    slots = get_available_slots(business, service, day, resource=resource, branch=branch,
                                exclude_appointment=appointment, duration_minutes=minutes, calendar_edit=True)
    now = timezone.now()
    zone = business_zone(business)
    slots = [start for start in slots if start > now and start.astimezone(zone).minute % 15 == 0]
    if not slots:
        return []
    delta = timedelta(minutes=minutes)
    if _room_optional(appointment, branch, resource, day):
        allowed = filter_resource_slots(business, service, branch, slots, minutes, exclude_appointment=appointment)
        return [{"start_at": start, "end_at": start + delta} for start in allowed]

    fixed, alternatives = reschedule_resources(business, service, branch, appointment)
    mandatory = {item.pk for item in fixed if item.resource_type == Resource.ResourceTypes.ROOM}
    compatible = None if alternatives is None else {item.pk for item in alternatives}
    availability = ResourceAvailability(business, branch, fixed, min(slots), max(slots) + delta, exclude=appointment)
    choices = dental_booking_slot_options(business, branch, resource, slots, minutes, exclude=appointment)
    return [row for row in choices if row.get("room") and row["room"] != appointment.second_room_id
            and (not mandatory or mandatory == {row["room"]})
            and (compatible is None or row["room"] in compatible)
            and availability.permits(row["start_at"], row["end_at"])]


def validate_calendar_edit(*, appointment, branch, resource, start, minutes, room_id):
    minutes = _duration(appointment, branch, resource, minutes)
    zone = business_zone(appointment.business)
    first, last = start.astimezone(zone), (start + timedelta(minutes=minutes)).astimezone(zone)
    if (start <= timezone.now() or first.date() != last.date() or first.minute % 15 or first.second or first.microsecond):
        raise ValidationError({"start_at": "Choose a future same-day interval in 15-minute steps."})
    if room_id is None:
        valid = _room_optional(appointment, branch, resource, first.date())
    else:
        valid = room_id != appointment.second_room_id and room_shift_matches(
            branch, resource, room_id, first.date(), first.strftime("%H:%M"), last.strftime("%H:%M"))
    if not valid:
        raise ScheduleConflict(errors={"start_at": "The room shift changed. Choose another interval."})
    if first.date() != appointment.start_at.astimezone(zone).date():
        from .booking_extras import ensure_patient_booking_identity

        ensure_patient_booking_identity(business=appointment.business, client=appointment.client,
                                        require_iin=False, booking_day=first.date())
