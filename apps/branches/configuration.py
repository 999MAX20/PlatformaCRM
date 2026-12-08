"""Atomic branch configuration through existing settings/team permissions."""
from datetime import date as date_type
from django.db import transaction
from django.utils import timezone
from rest_framework.exceptions import ValidationError

from apps.businesses.access import Actions, Resources, assert_can
from apps.businesses.models import Business
from apps.core.audit import write_actor_audit_log
from apps.core.models import AuditLog
from apps.core.domain_errors import FutureAppointmentsConflict
from apps.scheduling.models import Resource
from apps.services.models import Service
from .access import assert_branch_access
from .models import Branch, BranchService, BranchTravelTime, ScheduleDay, SpecialistBranch
from .schedule import normalize_intervals, validate_room_schedule, validate_specialist_schedule


def _lock_and_authorize(branch, actor, resource=Resources.SETTINGS):
    Business.objects.select_for_update().get(pk=branch.business_id)
    assert_can(actor, branch.business, resource, Actions.UPDATE)
    assert_branch_access(actor, branch.business, branch)
    if branch.archived_at:
        raise ValidationError({"branch": "Restore the branch before editing its configuration."})
    if branch.uses_business_defaults:
        raise ValidationError({"branch": "Use the business catalog and working hours for the primary location."})


def _audit(actor, branch, instance, kind):
    write_actor_audit_log(actor=actor, business=branch.business, action=AuditLog.Actions.UPDATE,
                         instance=instance, metadata={"kind": kind, "branch_id": branch.pk})


def _staff(branch, resource_id):
    resource = Resource.objects.filter(business=branch.business, pk=resource_id, resource_type="staff", retired_at__isnull=True).first()
    if resource is None:
        raise ValidationError({"resource": "Select a current specialist of this business."})
    return resource


@transaction.atomic
def save_offer(*, branch, actor, service_id, duration_minutes, price_from, is_active=True):
    _lock_and_authorize(branch, actor, Resources.CLINIC_SERVICES)
    service = Service.objects.filter(business=branch.business, pk=service_id, is_archived=False).first()
    if service is None:
        raise ValidationError({"service": "Select a service of this business."})
    if duration_minutes < 1 or duration_minutes > 1440 or (price_from is not None and price_from < 0):
        raise ValidationError({"duration_minutes": "Use a positive duration and a non-negative price."})
    if not is_active:
        from .management_lifecycle import assert_no_future
        assert_no_future(service, branch=branch)
    offer, _ = BranchService.objects.update_or_create(branch=branch, service=service, defaults={
        "business": branch.business, "duration_minutes": duration_minutes, "price_from": price_from, "is_active": is_active})
    _audit(actor, branch, offer, "branch_service")
    return offer


@transaction.atomic
def save_assignment(*, branch, actor, resource_id, service_ids, is_active=True, permission_resource=Resources.SETTINGS):
    _lock_and_authorize(branch, actor, permission_resource)
    resource = _staff(branch, resource_id)
    service_ids = set(service_ids)
    services = Service.objects.filter(business=branch.business, pk__in=service_ids, is_archived=False,
                                      branch_offers__branch=branch, branch_offers__is_active=True).distinct()
    if services.count() != len(service_ids):
        raise ValidationError({"service_ids": "Select services offered by this branch."})
    from .staff_lifecycle import future_appointments
    affected = future_appointments(resource, branch=branch)
    if is_active:
        affected = affected.exclude(service_id__in=service_ids)
    if affected.exists():
        raise FutureAppointmentsConflict("Reassign or cancel affected future visits before removing this assignment or service.")
    link, _ = SpecialistBranch.objects.update_or_create(branch=branch, resource=resource, defaults={
        "business": branch.business, "is_active": is_active})
    link.services.set(services)
    if is_active:
        validate_specialist_schedule(resource)
    _audit(actor, branch, link, "specialist_branch")
    return link


@transaction.atomic
def save_schedule_day(*, branch, actor, resource_id=None, weekday=None, date=None, intervals=None, remove=False, effective_from=None):
    _lock_and_authorize(branch, actor, Resources.CLINIC_SCHEDULE)
    if (date is None) == (weekday is None) or (weekday is not None and weekday not in range(7)):
        raise ValidationError({"weekday": "Choose one weekday or one date."})
    resource = None
    if resource_id is not None:
        resource = Resource.objects.filter(business=branch.business, pk=resource_id, retired_at__isnull=True).first()
        if resource is None:
            raise ValidationError({"resource": "Select a resource of this business."})
        if resource.resource_type == "staff":
            if not SpecialistBranch.objects.filter(branch=branch, resource=resource, is_active=True).exists():
                raise ValidationError({"resource": "Assign this specialist to the branch first."})
        else:
            from .physical_resources import physical_resources
            if not physical_resources(branch).filter(pk=resource.pk).exists():
                raise ValidationError({"resource": "Select a room or equipment belonging to this location."})
    values = {"branch": branch, "resource": resource, "weekday": weekday, "date": date}
    if date is not None and effective_from is not None:
        raise ValidationError({"effective_from": "An effective date applies only to regular hours."})
    if date is None:
        values["effective_from"] = effective_from or date_type.min
    room_ids = set()
    if remove:
        if date is None:
            raise ValidationError({"date": "Only date overrides can be removed; use empty intervals for a day off."})
        ScheduleDay.objects.filter(**values).delete()
        row = None
    else:
        normalized = normalize_intervals(intervals)
        room_ids = {interval["room"] for interval in normalized if "room" in interval}
        if room_ids:
            if (branch.business.business_type != Business.BusinessTypes.DENTISTRY or branch.uses_business_defaults
                    or resource is None or resource.resource_type != Resource.ResourceTypes.STAFF):
                raise ValidationError({"intervals": "Rooms can be assigned to specialist shifts in a dental branch."})
            if Resource.objects.filter(business=branch.business, branch=branch, pk__in=room_ids,
                    resource_type=Resource.ResourceTypes.ROOM, is_active=True, retired_at__isnull=True).count() != len(room_ids):
                raise ValidationError({"intervals": "Select active rooms from this branch."})
        row, _ = ScheduleDay.objects.update_or_create(**values, defaults={"business": branch.business, "intervals": normalized})
    if resource and resource.resource_type == "staff":
        validate_specialist_schedule(resource)
        if branch.business.business_type == Business.BusinessTypes.DENTISTRY and (remove or room_ids):
            validate_room_schedule(branch, resource, weekday=weekday, date=date, effective_from=values.get("effective_from"))
    from .management_schedule import assert_future_hours
    assert_future_hours(branch, resource, date=date, weekday=weekday)
    _audit(actor, branch, row or branch, "branch_schedule")
    return row


@transaction.atomic
def save_schedule_weekdays(*, branch, actor, weekdays, resource_id=None, intervals=None, effective_from=None):
    _lock_and_authorize(branch, actor, Resources.CLINIC_SCHEDULE)
    if (not isinstance(weekdays, list) or not 1 <= len(weekdays) <= 7
            or any(type(day) is not int or day not in range(7) for day in weekdays)
            or len(set(weekdays)) != len(weekdays)):
        raise ValidationError({"weekdays": "Select one to seven distinct weekdays."})
    return [save_schedule_day(branch=branch, actor=actor, resource_id=resource_id,
                             weekday=weekday, intervals=intervals, effective_from=effective_from) for weekday in weekdays]


@transaction.atomic
def save_travel_time(*, branch, actor, other_id, minutes):
    _lock_and_authorize(branch, actor, Resources.CLINIC_SCHEDULE)
    other = Branch.objects.filter(business=branch.business, pk=other_id).exclude(pk=branch.pk).first()
    if other is None:
        raise ValidationError({"other_branch": "Select another branch of this business."})
    assert_branch_access(actor, branch.business, other, active=True)
    if minutes < 0 or minutes > 1440:
        raise ValidationError({"minutes": "Travel time must be between 0 and 1440 minutes."})
    row, _ = BranchTravelTime.objects.update_or_create(business=branch.business,
        from_branch_id=min(branch.pk, other.pk), to_branch_id=max(branch.pk, other.pk), defaults={"minutes": minutes})
    # Do not silently make previously valid shifts impossible.
    for resource in Resource.objects.filter(branch_assignments__branch__in=[branch, other], branch_assignments__is_active=True).distinct():
        validate_specialist_schedule(resource)
    _audit(actor, branch, row, "branch_travel")
    return row
