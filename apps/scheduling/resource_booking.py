"""Shared physical-resource availability and appointment reservation snapshots."""
from datetime import datetime, timedelta

from django.db.models import Q
from django.utils import timezone

from apps.branches.models import ScheduleDay, ServiceResourceRequirement, SpecialistAbsence
from apps.core.domain_errors import ScheduleConflict
from .models import Appointment, AppointmentResource, Resource, ScheduleException, WorkingHours


def required_resources(business, service, branch, *, appointment=None):
    if appointment is not None and appointment.branch_id == getattr(branch, "pk", None) and appointment.service_id == getattr(service, "pk", None):
        return [row.resource for row in appointment.reserved_resources.select_related("resource")
                if row.resource_id != appointment.second_room_id]
    if branch is None or service is None:
        return []
    return [row.resource for row in ServiceResourceRequirement.objects.filter(
        branch=branch, service=service, is_alternative=False).select_related("resource").order_by("resource_id")]


def room_options(service, branch, *, appointment=None):
    if appointment is not None and appointment.branch_id == getattr(branch, "pk", None) and appointment.service_id == getattr(service, "pk", None):
        return None
    if service is None or not service.requires_room:
        return None
    if branch is None:
        return []
    return [row.resource for row in ServiceResourceRequirement.objects.filter(
        branch=branch, service=service, is_alternative=True,
        resource__resource_type__in=["room", "hall", "box"],
    ).select_related("resource").order_by("resource_id")]


def _intervals(row):
    return [] if row.is_day_off else [{"start": row.start_time.strftime("%H:%M"), "end": row.end_time.strftime("%H:%M")}]


class ResourceCalendar:
    def __init__(self, business, branch, resources, *, date=None):
        from .availability import business_zone

        self.zone = business_zone(business)
        self.explicit = branch is not None and not branch.uses_business_defaults
        ids = [resource.pk for resource in resources]
        scope = Q(resource_id__in=ids) | Q(resource__isnull=True)
        self.hours = {(row.resource_id, row.weekday): _intervals(row)
            for row in WorkingHours.objects.filter(scope, business=business)}
        exceptions = ScheduleException.objects.filter(business=business, resource_id__in=ids)
        if date is not None:
            exceptions = exceptions.filter(date=date)
        self.exceptions = {(row.resource_id, row.date): _intervals(row) for row in exceptions}
        self.day_rows = list(ScheduleDay.objects.filter(scope, branch=branch).order_by("effective_from")) if self.explicit else []
        self.days = {(row.resource_id, row.weekday, row.date): row.intervals
                     for row in self.day_rows if row.effective_from <= (date or timezone.localdate())}
        self.absences = list(SpecialistAbsence.objects.filter(business=business, resource_id__in=ids)
            .filter(Q(branch=branch) | Q(branch__isnull=True)).values_list("resource_id", "starts_on", "ends_on"))

    def intervals(self, resource, weekday, date=None):
        as_of = date or timezone.localdate()
        self.days = {(row.resource_id, row.weekday, row.date): row.intervals
                     for row in self.day_rows if row.effective_from <= as_of}
        if date and any(identifier == resource.pk and first <= date <= last for identifier, first, last in self.absences):
            return []
        missing = object()
        intervals = self.days.get((resource.pk, None, date), missing) if date else missing
        if intervals is missing:
            intervals = self.days.get((resource.pk, weekday, None), missing)
        if intervals is missing:
            intervals = self.exceptions.get((resource.pk, date), self.hours.get((resource.pk, weekday)))
            if intervals is None and not self.explicit:
                intervals = self.hours.get((None, weekday), [])
        if self.explicit:
            opening = self.days.get((None, None, date), self.days.get((None, weekday, None), [])) if date else self.days.get((None, weekday, None), [])
            intervals = opening if intervals is None else [
                {"start": max(left["start"], right["start"]), "end": min(left["end"], right["end"])}
                for left in opening for right in intervals
                if max(left["start"], right["start"]) < min(left["end"], right["end"])
            ]
        return intervals or []

    def windows(self, resource, date):
        return [(timezone.make_aware(datetime.combine(date, datetime.strptime(item["start"], "%H:%M").time()), self.zone),
                 timezone.make_aware(datetime.combine(date, datetime.strptime(item["end"], "%H:%M").time()), self.zone))
                for item in self.intervals(resource, date.weekday(), date)]


class ResourceAvailability:
    def __init__(self, business, branch, resources, start, end, *, exclude=None):
        from .availability import business_zone

        self.resources = resources
        self.valid = True
        self.windows = {}
        self.busy = []
        if not resources:
            return
        date = start.astimezone(business_zone(business)).date()
        for resource in resources:
            same_location = branch and (resource.branch_id == branch.pk or (branch.uses_business_defaults and resource.branch_id is None))
            if (resource.business_id != business.pk or resource.resource_type == Resource.ResourceTypes.STAFF
                    or not resource.is_active or resource.retired_at or not same_location):
                self.valid = False
                return
        calendar = ResourceCalendar(business, branch, resources, date=date)
        self.windows = {resource.pk: calendar.windows(resource, date) for resource in resources}
        ids = [resource.pk for resource in resources]
        busy = Appointment.objects.filter(business=business, start_at__lt=end, end_at__gt=start).exclude(
            status__in=[Appointment.Statuses.CANCELLED, Appointment.Statuses.RESCHEDULED])
        if exclude is not None:
            busy = busy.exclude(pk=exclude.pk)
        self.busy = list(busy.filter(Q(reserved_resources__resource_id__in=ids) | Q(resource_id__in=ids))
                         .values_list("start_at", "end_at").distinct())

    def permits(self, start, end):
        return self.valid and all(any(start >= lower and end <= upper for lower, upper in windows)
            for windows in self.windows.values()) and not any(start < upper and end > lower for lower, upper in self.busy)


def filter_resource_slots(business, service, branch, slots, duration, *, exclude_appointment=None):
    if not slots:
        return slots
    resources = required_resources(business, service, branch, appointment=exclude_appointment)
    options = room_options(service, branch, appointment=exclude_appointment)
    if not resources and options is None:
        return slots
    delta = timedelta(minutes=duration)
    availability = ResourceAvailability(business, branch, resources, min(slots), max(slots) + delta, exclude=exclude_appointment)
    rooms = [ResourceAvailability(business, branch, [room], min(slots), max(slots) + delta,
        exclude=exclude_appointment) for room in options or []]
    return [start for start in slots if availability.permits(start, start + delta)
        and (options is None or any(room.permits(start, start + delta) for room in rooms))]


def reschedule_resources(business, service, branch, appointment):
    """Only the primary room is replaceable. Keep reserved equipment and mandatory resources."""
    fixed = {item.pk: item for item in required_resources(business, service, branch, appointment=appointment)
             if item.resource_type != Resource.ResourceTypes.ROOM}
    fixed.update({item.pk: item for item in required_resources(business, service, branch)})
    return list(fixed.values()), room_options(service, branch)


def validate_resource_availability(business, service, branch, start, end, *, exclude_appointment=None,
                                   preserve_snapshot=True, unavailable_ids=(), room_id=None):
    resources = required_resources(business, service, branch, appointment=exclude_appointment if preserve_snapshot else None)
    options = room_options(service, branch, appointment=exclude_appointment if preserve_snapshot else None)
    if room_id is not None:
        if exclude_appointment and service is not None and business.business_type == business.BusinessTypes.DENTISTRY:
            resources, options = reschedule_resources(business, service, branch, exclude_appointment)
        room = Resource.objects.filter(pk=room_id, business=business, branch=branch, resource_type=Resource.ResourceTypes.ROOM,
            is_active=True, retired_at__isnull=True, archived_at__isnull=True).first()
        if (room is None or (options is not None and room not in options)
                or any(item.resource_type == Resource.ResourceTypes.ROOM and item != room for item in resources)):
            raise ScheduleConflict(errors={"start_at": "The selected room is unavailable for this service."})
        if room not in resources:
            resources.append(room)
        options = None
    availability = ResourceAvailability(business, branch, resources, start, end, exclude=exclude_appointment)
    if not availability.permits(start, end) or any(resource.pk in unavailable_ids for resource in resources):
        raise ScheduleConflict(errors={"start_at": "Required room or equipment is unavailable. Select another time or review the service resources."})
    if options is not None:
        room = next((room for room in options if room.pk not in unavailable_ids
            and ResourceAvailability(business, branch, [room], start, end, exclude=exclude_appointment).permits(start, end)), None)
        if room is None:
            raise ScheduleConflict(errors={"start_at": "No suitable room is available for the entire appointment."})
        if room.pk not in {resource.pk for resource in resources}:
            resources.append(room)
    return resources


def set_reserved_resources(appointment, resources):
    """Caller holds the Business scheduling lock and has validated this interval."""
    ids = [resource.pk for resource in resources]
    appointment.reserved_resources.exclude(resource_id__in=ids).delete()
    for resource in resources:
        AppointmentResource.objects.get_or_create(appointment=appointment, resource=resource,
            defaults={"resource_name": resource.name})


def reserve_appointment_resources(appointment, *, room_id=None):
    resources = validate_resource_availability(appointment.business, appointment.service, appointment.branch,
        appointment.start_at, appointment.end_at, exclude_appointment=appointment, preserve_snapshot=False, room_id=room_id,
        unavailable_ids=(appointment.second_room_id,))
    if appointment.second_room_id:
        resources.append(appointment.second_room)
    set_reserved_resources(appointment, resources)
