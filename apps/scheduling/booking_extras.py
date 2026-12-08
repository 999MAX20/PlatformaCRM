"""Validation and persistence for optional details of a dental booking."""
from datetime import date

from django.db.models import F, Q
from django.utils import timezone
from rest_framework.exceptions import ValidationError

from apps.activities.models import Tag, TaggedObject
from apps.businesses.access import Actions, Resources, assert_can, can
from apps.businesses.models import Business, BusinessMember
from apps.clients.identity import normalize_phone
from apps.clients.models import Client
from apps.core.audit import write_actor_audit_log
from apps.core.domain_errors import InvalidTransition, ScheduleConflict
from apps.core.models import AuditLog
from apps.integrations.google_calendar_availability import validate_slot
from .availability import business_zone, require_booking_specialist
from .models import Appointment, Resource
from .resource_booking import ResourceAvailability


def booking_assistants(branch):
    if (branch.business.business_type != Business.BusinessTypes.DENTISTRY or
            not branch.is_active or branch.archived_at):
        return BusinessMember.objects.none()
    return BusinessMember.objects.filter(business=branch.business, is_active=True, user__is_active=True,
        medical_role_assignment__kind="assistant", medical_role_assignment__revoked_at__isnull=True,
        medical_role_assignment__business_role_id=F("business_role_id"), business_role__is_active=True,
    ).filter(
        Q(medical_role_assignment__all_branches=True) | Q(medical_role_assignment__branches=branch),
    ).distinct()


def booking_assistant_options(actor, branch):
    from apps.branches.access import accessible_branches

    if not can(actor, branch.business, Resources.APPOINTMENTS, Actions.CREATE).allowed or not accessible_branches(
        actor, branch.business, active_only=True,
    ).filter(pk=branch.pk).exists():
        return []
    return [{"id": member.pk, "name": member.user.full_name or member.user.username}
            for member in booking_assistants(branch).select_related("user").order_by("user__full_name", "pk")]


def validate_booking_assistant(*, business, branch, assistant_id, primary, secondary, start, end, exclude=None):
    if branch is None or branch.business_id != business.pk:
        raise ValidationError({"booking_assistant": "Select a branch before choosing an assistant."})
    assistant = booking_assistants(branch).filter(pk=assistant_id).first()
    if assistant is None or assistant.user_id in (getattr(primary, "linked_user_id", None), getattr(secondary, "linked_user_id", None)):
        raise ValidationError({"booking_assistant": "Select an active assistant assigned to this branch."})
    overlaps = Appointment.objects.filter(
        Q(booking_assistant=assistant) | Q(resource__linked_user_id=assistant.user_id) |
        Q(second_resource__linked_user_id=assistant.user_id),
        business=business, start_at__lt=end, end_at__gt=start,
    ).exclude(status__in=(Appointment.Statuses.CANCELLED, Appointment.Statuses.NO_SHOW))
    if exclude is not None:
        overlaps = overlaps.exclude(pk=exclude.pk)
    if overlaps.exists():
        raise ScheduleConflict(errors={"booking_assistant": "This assistant is already scheduled at that time."})
    return assistant


def ensure_patient_booking_identity(*, business, client, require_iin, booking_day):
    from apps.medical.models import PatientProfile
    from apps.medical.patient_selectors import patient_demographics

    if not client.full_name.strip():
        raise ValidationError({"patient_name": "Provide the patient's full name before booking."})
    profile = PatientProfile.objects.filter(business=business, client=client).first()
    if profile and profile.iin_digest:
        return
    if not require_iin and profile and profile.demographics_encrypted:
        birth = patient_demographics(profile).get("date_of_birth")
        if birth:
            born = date.fromisoformat(birth)
            age = booking_day.year - born.year - ((booking_day.month, booking_day.day) < (born.month, born.day))
            require_iin = age < 18
    if require_iin:
        raise ValidationError({"patient_identity": "Provide the patient's IIN before booking."})


def apply_booking_tags(*, actor, business, client, tag_ids):
    if not tag_ids:
        return
    assert_can(actor, business, Resources.CLIENTS, Actions.CREATE)
    assert_can(actor, business, Resources.CLIENTS, Actions.UPDATE, obj=client)
    tags = list(Tag.objects.filter(business=business, pk__in=tag_ids).values_list("pk", flat=True))
    if set(tag_ids) != set(tags):
        raise ValidationError({"booking_tags": "Choose tags from the selected clinic."})
    added = []
    for tag_id in tags:
        _, created = TaggedObject.objects.get_or_create(business=business, tag_id=tag_id, entity_type="client",
                                                        entity_id=str(client.pk))
        if created:
            added.append(tag_id)
    if added:
        write_actor_audit_log(actor=actor, action=AuditLog.Actions.UPDATE, instance=client,
                              metadata={"fields": ["tags"], "source": "appointment_booking", "tag_ids": added})


def booking_contacts(*, actor, business, client, details):
    if details is None:
        return client.booking_contacts
    assert_can(actor, business, Resources.CLIENTS, Actions.UPDATE, obj=client)
    client = Client.objects.select_for_update().get(pk=client.pk, business=business)
    if client.is_archived:
        raise ValidationError({"client": "Select an active patient."})
    if "expected_updated_at" in details and details["expected_updated_at"] != client.updated_at:
        raise InvalidTransition("Patient contacts changed. Reopen the booking and check the latest numbers.",
                                errors={"booking_contacts": "Patient contacts changed."})
    if client.booking_contacts and "expected_updated_at" not in details:
        raise InvalidTransition("Read the current contacts before changing them.")
    phones = {normalize_phone(client.phone)} - {""}
    contacts = []
    for row in details["phones"]:
        phone = normalize_phone(row["phone"])
        if phone in phones or not 7 <= len(phone) <= 15:
            raise ValidationError({"booking_contacts": "Enter distinct, valid contact numbers."})
        phones.add(phone)
        contacts.append({"phone": row["phone"].strip(), "role": row["role"]})
    preferred = normalize_phone(details["preferred_phone"])
    if preferred and preferred not in phones:
        raise ValidationError({"booking_contacts": "Choose a number from the patient's contacts."})
    stored = {"phones": contacts, "preferred_phone": preferred}
    if client.booking_contacts != stored:
        client.booking_contacts = stored
        client.save(update_fields=["booking_contacts", "updated_at"])
        write_actor_audit_log(actor=actor, action=AuditLog.Actions.UPDATE, instance=client,
                              metadata={"fields": ["booking_contacts"], "source": "appointment_booking"})
    return stored


def booking_reminder(*, client, contacts, details, start_at):
    if details is None:
        return {}
    numbers = [client.phone, *(row["phone"] for row in contacts.get("phones", []))]
    normalized = normalize_phone(details["phone"])
    if not 7 <= len(normalized) <= 15 or normalized not in {normalize_phone(phone) for phone in numbers}:
        raise ValidationError({"booking_reminder": "Choose a number from the patient's contacts."})
    send_at = details["send_at"]
    if not timezone.now() < send_at < start_at:
        raise ValidationError({"booking_reminder": "Choose a future time before the appointment."})
    return {**details, "phone": normalized, "send_at": send_at.isoformat()}


def validate_second_assignment(*, business, branch, primary, doctor_id, room_id, start, end, exclude=None):
    from apps.branches.models import SpecialistBranch
    from apps.branches.schedule import _conflicts, room_shift_matches, staff_shift_windows

    if branch is None or doctor_id == primary.pk:
        raise ValidationError({"second_assignment": "Choose another specialist at the selected branch."})
    doctor = Resource.objects.filter(pk=doctor_id, business=business, resource_type=Resource.ResourceTypes.STAFF,
                                      is_active=True, archived_at__isnull=True, retired_at__isnull=True).first()
    room = Resource.objects.filter(pk=room_id, business=business, branch=branch, resource_type=Resource.ResourceTypes.ROOM,
                                    is_active=True, archived_at__isnull=True, retired_at__isnull=True).first()
    if doctor is None or room is None:
        raise ValidationError({"second_assignment": "Select an active specialist and room in this clinic branch."})
    require_booking_specialist(business, doctor)
    if not branch.uses_business_defaults and not SpecialistBranch.objects.filter(
        business=business, branch=branch, resource=doctor, is_active=True,
    ).exists():
        raise ValidationError({"second_assignment": "The second specialist does not work at this branch."})
    local_start, local_end = (value.astimezone(business_zone(business)) for value in (start, end))
    date = local_start.date()
    in_shift = any(lower <= start and end <= upper for lower, upper in staff_shift_windows(branch, doctor, date))
    if (not in_shift or _conflicts(business, branch, doctor, start, end, exclude=exclude)
            or (not branch.uses_business_defaults and not room_shift_matches(
                branch, doctor, room_id, date, local_start.strftime("%H:%M"), local_end.strftime("%H:%M")))
            or not ResourceAvailability(business, branch, [room], start, end, exclude=exclude).permits(start, end)):
        raise ScheduleConflict(errors={"second_assignment": "The second specialist or room is unavailable at this time."})
    validate_slot(business, doctor, start, end)
    return doctor, room
