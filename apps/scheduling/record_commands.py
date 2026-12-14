"""Manual single-visit command; legacy Lead/AI booking remains separate."""
from django.db import transaction
from django.utils import timezone
from rest_framework.exceptions import PermissionDenied, ValidationError

from apps.activities.services import create_activity_event
from apps.activities.taxonomy import ActivityEvents
from apps.businesses.access import Actions, Resources, assert_can, can, team_user_ids_for
from apps.businesses.assignment_policy import resolve_assignment_member
from apps.businesses.capabilities import assert_resource_enabled
from apps.businesses.models import Business, RolePermission
from apps.core.audit import write_actor_audit_log
from apps.core.domain_errors import ScheduleConflict
from apps.core.models import AuditLog
from apps.scheduling.models import Appointment, Resource

UNSPECIFIED_PRICE = object()

def validate_responsible(*, business, actor, user):
    if not user or not user.is_active or not (business.owner_id == user.pk or business.members.filter(user=user, is_active=True).exists()):
        raise ValidationError({"responsible_user": "Select an active member of this business."})
    resolve_assignment_member(business=business, user=user, resource=Resources.APPOINTMENTS)
    permission = can(actor, business, Resources.APPOINTMENTS, Actions.CREATE)
    if not permission.allowed:
        raise PermissionDenied("Appointment creation is not allowed.")
    if permission.scope == RolePermission.Scopes.OWN and user.pk != actor.pk:
        raise PermissionDenied("Select yourself as responsible.")
    if permission.scope == RolePermission.Scopes.TEAM and user.pk not in team_user_ids_for(actor, business):
        raise PermissionDenied("Select a member of your team.")


@transaction.atomic
def create_record(*, business, actor, client, resource, start_at, service=None, branch=None,
                  responsible_user=None, source_conversation=None, notes="",
                  expected_price=UNSPECIFIED_PRICE, expected_duration_minutes=None, lead=None,
                  creation_mode="scheduled", creation_reason="", calendar_booking=None,
                  booking_contacts=None, booking_reminder=None, second_assignment=None,
                  booking_assistant=None, require_patient_identity=None, booking_tags=None, booking_preparation=None,
                  booking_reason="", booking_source="", booking_first_visit=False, booking_profile=None,
                  booking_allergy_probe=None):
    from apps.branches.access import assert_branch_access
    from apps.branches.schedule import appointment_snapshot
    from apps.scheduling.services import handle_appointment_created, validate_appointment_availability

    business = Business.objects.select_for_update().get(pk=business.pk)
    assert_resource_enabled(business, Resources.APPOINTMENTS)
    assert_resource_enabled(business, Resources.CLIENTS)
    booking_details = (booking_contacts, booking_reminder, second_assignment, booking_assistant, booking_tags,
                       booking_preparation, booking_profile, booking_allergy_probe)
    dental_booking = business.business_type == Business.BusinessTypes.DENTISTRY and creation_mode == "scheduled"
    if not dental_booking and (booking_reason or booking_source or booking_first_visit):
        raise ValidationError("Booking details require a scheduled dental appointment.")
    if service is None:
        if not dental_booking:
            raise ValidationError({"service": "Select a service."})
        if not booking_reason:
            raise ValidationError({"booking_reason": "Choose the reason for the visit."})
    if (require_patient_identity or any(value is not None for value in booking_details)) and (
        not dental_booking
    ):
        raise ValidationError("Booking details require a scheduled dental appointment.")
    if creation_mode == "scheduled" and start_at <= timezone.now():
        raise ValidationError({"start_at": "Select a future appointment time."})
    # Reload all submitted references after obtaining the scheduling lock.
    client.refresh_from_db()
    if service is not None:
        service.refresh_from_db()
    if resource is None:
        raise ValidationError({"resource": "Select an active specialist."})
    resource.refresh_from_db()
    if any(item.business_id != business.pk for item in (client, service, resource) if item is not None):
        raise ValidationError("All links must belong to this business.")
    if client.is_archived or (service is not None and (not service.is_active or service.is_archived)):
        raise ValidationError("Select an active client and service.")
    if resource.resource_type != Resource.ResourceTypes.STAFF or not resource.is_active or resource.retired_at:
        raise ValidationError({"resource": "Select an active specialist."})
    assert_can(actor, business, Resources.CLIENTS, Actions.VIEW, obj=client)
    responsible_user = responsible_user or actor
    responsible_user.refresh_from_db()
    validate_responsible(business=business, actor=actor, user=responsible_user)
    source = Appointment.Sources.MANUAL
    if lead:
        lead.refresh_from_db()
        if lead.business_id != business.pk or lead.client_id != client.pk:
            raise ValidationError({"lead": "Lead must match the client and business."})
        assert_can(actor, business, Resources.LEADS, Actions.VIEW, obj=lead)
    if source_conversation:
        assert_resource_enabled(business, Resources.CONVERSATIONS)
        source_conversation = type(source_conversation).objects.select_for_update().get(pk=source_conversation.pk)
        if source_conversation.business_id != business.pk or source_conversation.client_id != client.pk:
            raise ValidationError({"source_conversation": "Conversation and client must match this business."})
        assert_can(actor, business, Resources.CONVERSATIONS, Actions.VIEW, obj=source_conversation)
        assert_can(actor, business, Resources.CONVERSATIONS, Actions.UPDATE, obj=source_conversation)
        lead = source_conversation.lead
        if lead and (lead.business_id != business.pk or lead.client_id != client.pk):
            raise ValidationError("Conversation lead must match the client and business.")
        from apps.conversations.booking import _appointment_source
        source = _appointment_source(source_conversation.channel)
    snapshot = appointment_snapshot(business, service, resource, branch)
    if creation_mode != "scheduled":
        from .lifecycle_extensions import validate_recording_mode
        validate_recording_mode(mode=creation_mode, business=business, actor=actor, client=client,
            resource=resource, branch=snapshot["branch"], start_at=start_at, reason=creation_reason)
    if snapshot["branch"]:
        assert_branch_access(actor, business, snapshot["branch"], active=True)
    candidate = Appointment(business=business, client=client, service=service, resource=resource, **snapshot)
    assert_can(actor, business, Resources.APPOINTMENTS, Actions.CREATE, obj=candidate)
    from . import booking_extras

    if dental_booking and (require_patient_identity is not None or service is None):
        from .availability import business_zone
        booking_extras.ensure_patient_booking_identity(business=business, client=client,
            require_iin=require_patient_identity, booking_day=start_at.astimezone(business_zone(business)).date())
    if ((expected_price is not UNSPECIFIED_PRICE and snapshot["booked_price"] != expected_price)
            or (expected_duration_minutes is not None and snapshot["booked_duration_minutes"] != expected_duration_minutes)):
        from apps.core.domain_errors import InvalidTransition
        raise InvalidTransition("Booking terms changed. Review the current price, duration and slot.",
                                errors={"service": "Refresh the booking terms before submitting again."})
    room_id = None
    duration = None
    if calendar_booking is not None:
        from .availability import business_zone
        from apps.branches.schedule import room_shift_matches
        if business.business_type != Business.BusinessTypes.DENTISTRY or creation_mode != "scheduled" or not snapshot["branch"]:
            raise ValidationError({"calendar_booking": "A dental branch is required for calendar booking."})
        zone = business_zone(business)
        start = start_at.astimezone(zone)
        end = calendar_booking["end_at"].astimezone(zone)
        seconds = (end - start).total_seconds()
        if (start.date() != end.date() or seconds < 900 or seconds % 900
                or start.minute % 15 or start.second or start.microsecond):
            raise ValidationError({"calendar_booking": "Choose a same-day interval in 15-minute steps."})
        room_id = calendar_booking["room"]
        if not room_shift_matches(snapshot["branch"], resource, room_id, start.date(), start.strftime("%H:%M"), end.strftime("%H:%M")):
            raise ScheduleConflict(errors={"start_at": "The room shift changed. Choose another interval."})
        duration = int(seconds // 60)
        snapshot["booked_duration_minutes"] = duration
    elif service is None:
        from datetime import timedelta
        from apps.branches.schedule import dental_slot_room

        duration = snapshot["booked_duration_minutes"]
        room_id = dental_slot_room(snapshot["branch"], resource, start_at, start_at + timedelta(minutes=duration))
    try:
        end_at = validate_appointment_availability(business, service, start_at, resource=resource,
            branch=snapshot["branch"], duration_minutes=duration, room_id=room_id)
    except ValueError as exc:
        raise ScheduleConflict(errors={"start_at": "Choose another available time."}) from exc
    second_doctor, second_room = None, None
    if second_assignment is not None:
        if room_id == second_assignment["room"]:
            raise ValidationError({"second_assignment": "Choose a different room for the second specialist."})
        second_doctor, second_room = booking_extras.validate_second_assignment(
            business=business, branch=snapshot["branch"], primary=resource,
            doctor_id=second_assignment["doctor"], room_id=second_assignment["room"], start=start_at, end=end_at,
        )
    assistant = None
    if booking_assistant is not None:
        assistant = booking_extras.validate_booking_assistant(business=business, branch=snapshot["branch"],
            assistant_id=booking_assistant, primary=resource, secondary=second_doctor, start=start_at, end=end_at)
    contacts = booking_extras.booking_contacts(actor=actor, business=business, client=client, details=booking_contacts)
    reminder = booking_extras.booking_reminder(client=client, contacts=contacts, details=booking_reminder, start_at=start_at)
    booking_extras.apply_booking_tags(actor=actor, business=business, client=client, tag_ids=booking_tags)
    profile_changes = {}
    if booking_profile:
        from .booking_profile import booking_profile_changes, update_booking_patient_status

        profile_changes = booking_profile_changes(actor=actor, business=business, client=client,
            branch=snapshot["branch"], values=booking_profile)
        update_booking_patient_status(actor=actor, business=business, client=client, values=booking_profile)
    appointment = Appointment.objects.create(
        business=business, client=client, service=service, resource=resource,
        second_resource=second_doctor, second_room=second_room, booking_reminder=reminder,
        booking_assistant=assistant, booking_reason=booking_reason, booking_source=booking_source,
        booking_first_visit=booking_first_visit,
        responsible_user=responsible_user, source_conversation=source_conversation, lead=lead,
        start_at=start_at, end_at=end_at, source=source, notes=notes, **snapshot, **profile_changes,
    )
    if booking_allergy_probe is not None:
        from apps.medical.allergy_probes import append_booking_probe

        append_booking_probe(actor=actor, appointment=appointment, probe=booking_allergy_probe)
    if booking_preparation:
        from .booking_preparation import store_booking_preparation

        store_booking_preparation(actor=actor, appointment=appointment, preparation=booking_preparation)
    metadata = {"conversation_id": source_conversation.pk if source_conversation else None,
                "responsible_user_id": responsible_user.pk}
    if creation_mode != "scheduled":
        metadata["creation_mode"] = creation_mode
    if second_doctor is not None:
        metadata.update(second_resource_id=second_doctor.pk, second_room_id=second_room.pk)
    if reminder:
        metadata["booking_reminder_saved"] = True
    if assistant:
        metadata["booking_assistant_id"] = assistant.pk
    write_actor_audit_log(actor=actor, action=AuditLog.Actions.CREATE, instance=appointment, metadata=metadata)
    create_activity_event(business=business, client=client, actor=actor, instance=appointment,
                          event_type=ActivityEvents.APPOINTMENT_CREATED, category="appointment",
                          source="inbox" if source_conversation else "api", text="Appointment created", metadata=metadata)
    if room_id is None:
        handle_appointment_created(appointment)
    else:
        handle_appointment_created(appointment, room_id=room_id)
    return appointment
