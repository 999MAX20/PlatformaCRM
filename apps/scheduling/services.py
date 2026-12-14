from datetime import timedelta

from django.db import transaction
from django.utils import timezone
from django.utils.dateparse import parse_datetime
from rest_framework.exceptions import ValidationError

from apps.analytics.models import AnalyticsEvent
from apps.activities.models import ActivityEvent
from apps.activities.services import create_activity_event, create_note_for_entity
from apps.activities.taxonomy import ActivityEvents
from apps.automations.engine import run_automations_for_event
from apps.automations.models import AutomationRule
from apps.businesses.models import Business
from apps.businesses.access import Actions, Resources, assert_can
from apps.core.audit import (
    infer_audit_category,
    infer_audit_risk,
    sanitize_audit_metadata,
    write_actor_audit_log,
    write_audit_log,
)
from apps.core.domain_errors import InvalidTransition, ScheduleConflict
from apps.core.models import AuditLog
from apps.notifications.models import Notification
from apps.scheduling.availability import (
    apply_working_hours_preset,
    appointment_duration_minutes,
    business_zone as _business_zone,
    get_available_slots,
    validate_appointment_availability,
)
from apps.scheduling.models import Appointment, AppointmentMessageSetting
from apps.tasks.models import Task
from apps.tasks.services import create_task_notification


APPOINTMENT_CONFIRMATION_LABEL = "Подтвердить запись"
APPOINTMENT_REMINDER_LABEL = "Напомнить о записи"
APPOINTMENT_THANK_YOU_LABEL = "Поблагодарить после визита"

APPOINTMENT_MESSAGE_DEFAULTS = {
    AppointmentMessageSetting.Scenarios.CONFIRMATION: {
        "label": APPOINTMENT_CONFIRMATION_LABEL,
        "offset_minutes": -24 * 60,
        "template_text": (
            "Здравствуйте, {client_name}! Подтвердите, пожалуйста, запись на {service_name}{resource_text} "
            "{date} в {time}.{address_text} Ответьте «Да», если всё в силе, или «Отменить», если нужно перенести."
        ),
    },
    AppointmentMessageSetting.Scenarios.REMINDER: {
        "label": APPOINTMENT_REMINDER_LABEL,
        "offset_minutes": -2 * 60,
        "template_text": "Напоминаем о записи на {service_name}{resource_text} сегодня в {time}.{address_text} Ждём вас!",
    },
    AppointmentMessageSetting.Scenarios.THANK_YOU: {
        "label": APPOINTMENT_THANK_YOU_LABEL,
        "offset_minutes": 30,
        "template_text": (
            "Спасибо, что выбрали нас! Надеемся, услуга «{service_name}» прошла отлично. "
            "Если остались вопросы или хотите записаться снова, просто ответьте на это сообщение."
        ),
    },
}
TERMINAL_APPOINTMENT_STATUSES = {
    Appointment.Statuses.CANCELLED,
    Appointment.Statuses.COMPLETED,
    Appointment.Statuses.NO_SHOW,
}
APPOINTMENT_LIFECYCLE_ACTIONS = {
    ActivityEvents.APPOINTMENT_CONFIRMED: "appointment_confirmed",
    ActivityEvents.APPOINTMENT_CANCELLED: "appointment_cancelled",
    ActivityEvents.APPOINTMENT_COMPLETED: "appointment_completed",
    ActivityEvents.APPOINTMENT_NO_SHOW: "appointment_no_show",
    ActivityEvents.APPOINTMENT_RESCHEDULED: "appointment_rescheduled",
}

@transaction.atomic
def create_appointment_from_lead(
    lead,
    service,
    start_at,
    resource=None,
    branch=None,
    actor=None,
    request=None,
    source=Appointment.Sources.MANUAL,
    lead_activity_source="scheduling",
):
    Business.objects.select_for_update().get(pk=lead.business_id)
    if service.business_id != lead.business_id:
        raise ValueError("Service must belong to lead business.")
    if resource and resource.business_id != lead.business_id:
        raise ValueError("Resource must belong to lead business.")

    if timezone.is_naive(start_at):
        start_at = timezone.make_aware(start_at, _business_zone(lead.business))

    from apps.branches.schedule import appointment_snapshot
    from apps.branches.access import assert_branch_access
    snapshot = appointment_snapshot(lead.business, service, resource, branch)
    if snapshot["branch"] and actor:
        assert_branch_access(actor, lead.business, snapshot["branch"], active=True)
    end_at = validate_appointment_availability(lead.business, service, start_at, resource=resource, branch=snapshot["branch"])
    from apps.scheduling.record_commands import validate_responsible
    responsible = lead.responsible_user or actor or lead.business.owner
    validate_responsible(business=lead.business, actor=actor or lead.business.owner, user=responsible)
    if snapshot["branch"]:
        assert_branch_access(responsible, lead.business, snapshot["branch"], active=True)

    appointment = Appointment.objects.create(
        business=lead.business,
        client=lead.client,
        lead=lead,
        responsible_user=responsible,
        service=service,
        resource=resource,
        start_at=start_at,
        end_at=end_at,
        status=Appointment.Statuses.CREATED,
        **snapshot,
        source=source,
    )

    from apps.leads.services import mark_lead_appointment_created

    mark_lead_appointment_created(
        lead=lead,
        actor=actor,
        request=request,
        service=service,
        appointment=appointment,
        resource=resource,
        source=lead_activity_source,
    )

    AnalyticsEvent.objects.create(
        business=lead.business,
        client=lead.client,
        event_type=AnalyticsEvent.EventTypes.APPOINTMENT_CREATED,
        source=appointment.source,
        metadata={"appointment_id": appointment.id, "lead_id": lead.id},
    )
    handle_appointment_created(appointment)

    return appointment


@transaction.atomic
def handle_appointment_created(appointment, *, room_id=None):
    from apps.integrations.models import BusinessEvent

    Business.objects.select_for_update().get(pk=appointment.business_id)
    event, created = BusinessEvent.objects.get_or_create(
        business=appointment.business, source="crm",
        deduplication_key=f"appointment:{appointment.pk}:created",
        defaults={"event_type": "appointment.created", "external_id": str(appointment.pk),
                  "occurred_at": appointment.created_at, "processed_at": timezone.now(),
                  "status": BusinessEvent.Statuses.PROCESSED,
                  "payload_json": {"appointment_id": appointment.pk, "client_id": appointment.client_id,
                                   "source_conversation_id": appointment.source_conversation_id,
                                   "responsible_user_id": appointment.responsible_user_id}},
    )
    if not created:
        return event
    from apps.payments.financial_events import capture_booking_price
    capture_booking_price(appointment)
    from .resource_booking import reserve_appointment_resources
    reserve_appointment_resources(appointment, room_id=room_id)
    schedule_appointment_followups(appointment)
    notify_appointment_responsible(appointment, "New appointment created", event_code="visit-created")
    run_automations_for_event(
        business=appointment.business,
        trigger_type=AutomationRule.TriggerTypes.APPOINTMENT_CREATED,
        entity=appointment,
        payload={"trigger_type": AutomationRule.TriggerTypes.APPOINTMENT_CREATED, "appointment_id": appointment.id},
    )
    return event


def sync_appointment_after_update(
    *,
    appointment,
    actor,
    previous_status,
    previous_start_at,
    previous_service_id,
    previous_resource_id,
):
    if previous_status != Appointment.Statuses.CANCELLED and appointment.status == Appointment.Statuses.CANCELLED:
        cancel_appointment_followups(appointment)
        create_appointment_activity(
            appointment=appointment,
            actor=actor,
            event_type=ActivityEvents.APPOINTMENT_CANCELLED,
            text=f"Запись отменена: {appointment_activity_time(appointment)}",
            previous_status=previous_status,
        )
        run_appointment_cancelled_automations(appointment)
    elif previous_status != Appointment.Statuses.COMPLETED and appointment.status == Appointment.Statuses.COMPLETED:
        cancel_appointment_followups(appointment)
        schedule_post_service_followup(appointment)
        create_appointment_activity(
            appointment=appointment,
            actor=actor,
            event_type=ActivityEvents.APPOINTMENT_COMPLETED,
            text=f"Визит завершён: {appointment_activity_time(appointment)}",
            previous_status=previous_status,
        )
        run_appointment_completed_automations(appointment)
    elif appointment.status not in {Appointment.Statuses.CANCELLED, Appointment.Statuses.COMPLETED, Appointment.Statuses.NO_SHOW} and (
        previous_start_at != appointment.start_at
        or previous_service_id != appointment.service_id
        or previous_resource_id != appointment.resource_id
        or previous_status != appointment.status
    ):
        schedule_appointment_followups(appointment)


def confirm_appointment(*, appointment, actor, activity_metadata=None, activity_source="api", expected_updated_at=None):
    return apply_appointment_status(
        appointment=appointment,
        actor=actor,
        status_value=Appointment.Statuses.CONFIRMED,
        event_type=ActivityEvents.APPOINTMENT_CONFIRMED,
        text="Запись подтверждена",
        activity_metadata=activity_metadata,
        activity_source=activity_source,
        expected_updated_at=expected_updated_at,
    )


def cancel_appointment(*, appointment, actor, reason, request=None, activity_metadata=None, activity_source="api", expected_updated_at=None):
    reason = (reason or "").strip()
    if not reason:
        raise ValueError("Cancellation reason is required.")
    audit_metadata = {"reason": reason}
    if activity_metadata:
        audit_metadata.update(activity_metadata)
    return apply_appointment_status(
        appointment=appointment,
        actor=actor,
        status_value=Appointment.Statuses.CANCELLED,
        event_type=ActivityEvents.APPOINTMENT_CANCELLED,
        text="Запись отменена",
        request=request,
        audit_metadata=audit_metadata,
        reason=reason,
        activity_metadata=activity_metadata,
        activity_source=activity_source,
        expected_updated_at=expected_updated_at,
    )


def complete_appointment(*, appointment, actor, request=None, expected_updated_at=None, reason=""):
    return apply_appointment_status(
        appointment=appointment,
        actor=actor,
        status_value=Appointment.Statuses.COMPLETED,
        event_type=ActivityEvents.APPOINTMENT_COMPLETED,
        text="Визит завершён",
        request=request,
        audit_metadata={},
        reason=reason,
        expected_updated_at=expected_updated_at,
    )


def mark_appointment_no_show(*, appointment, actor, reason, request=None, expected_updated_at=None):
    reason = (reason or "").strip()
    if not reason:
        raise ValueError("No-show reason is required.")
    return apply_appointment_status(
        appointment=appointment,
        actor=actor,
        status_value=Appointment.Statuses.NO_SHOW,
        event_type=ActivityEvents.APPOINTMENT_NO_SHOW,
        text="Клиент не пришёл",
        request=request,
        audit_metadata={"reason": reason},
        reason=reason,
        expected_updated_at=expected_updated_at,
    )


def appointment_activity_time(appointment, value=None):
    return timezone.localtime(value or appointment.start_at, _business_zone(appointment.business)).strftime("%d.%m.%Y %H:%M")


@transaction.atomic
def add_appointment_note(*, appointment, actor, text, request=None):
    note = create_note_for_entity(
        business=appointment.business,
        entity=appointment,
        text=text,
        author=actor,
        source="api",
    )
    audit_metadata = {
        "kind": "appointment_note",
        "event_type": ActivityEvents.NOTE_CREATED,
        "appointment_id": appointment.id,
    }
    if request is not None:
        write_audit_log(
            request,
            AuditLog.Actions.CREATE,
            note,
            metadata=audit_metadata,
        )
    else:
        write_actor_audit_log(
            actor=actor,
            action=AuditLog.Actions.CREATE,
            instance=note,
            metadata=audit_metadata,
        )
    return note


@transaction.atomic
def reschedule_appointment(*, appointment, actor, start_at, resource=None, branch=None, reason="", request=None,
                           expected_updated_at=None, expected_end_at=None, use_service_duration=False, room_id=None,
                           duration_minutes=None):
    Business.objects.select_for_update().get(pk=appointment.business_id)
    from apps.scheduling.plan_lifecycle import lock_appointment_plan, touch_appointment_plan
    plan = lock_appointment_plan(appointment)
    appointment = Appointment.objects.select_related("business", "client", "lead", "service", "resource").get(pk=appointment.pk)
    if actor is not None:
        assert_can(actor, appointment.business, Resources.APPOINTMENTS, Actions.RESCHEDULE, obj=appointment)
    _assert_appointment_version(appointment, expected_updated_at)
    if appointment.is_archived:
        raise InvalidTransition(
            "Archived appointments cannot be rescheduled.",
            errors={"status": "Restore the appointment before rescheduling it."},
        )
    if appointment.status in {Appointment.Statuses.CANCELLED, Appointment.Statuses.COMPLETED, Appointment.Statuses.NO_SHOW}:
        raise InvalidTransition(
            "Completed, cancelled, or missed appointments cannot be rescheduled.",
            errors={"status": "Create a new appointment instead."},
        )
    if resource and resource.business_id != appointment.business_id:
        raise ValueError("Resource must belong to the selected business.")

    previous_status = appointment.status
    previous_start_at = appointment.start_at
    previous_end_at = appointment.end_at
    previous_resource_id = appointment.resource_id
    from apps.branches.schedule import appointment_snapshot, booking_terms
    from apps.branches.access import assert_branch_access
    previous_branch_id = appointment.branch_id
    snapshot = appointment_snapshot(appointment.business, appointment.service, resource, branch or appointment.branch, appointment=appointment)
    if snapshot["branch"] and actor:
        assert_branch_access(actor, appointment.business, snapshot["branch"], active=True)

    if duration_minutes is None and appointment.business.business_type == Business.BusinessTypes.DENTISTRY:
        # A visit may have started while the service-duration form was open.
        from .dental_reschedule import assert_visit_not_started

        assert_visit_not_started(appointment)
    if duration_minutes is not None:
        from .dental_reschedule import validate_calendar_edit

        validate_calendar_edit(appointment=appointment, branch=snapshot["branch"], resource=resource,
                               start=start_at, minutes=duration_minutes, room_id=room_id)
    elif use_service_duration and appointment.service_id:
        _, duration_minutes, _ = booking_terms(appointment.business, appointment.service, resource, snapshot["branch"])
    else:
        duration_minutes = appointment_duration_minutes(appointment)

    if not appointment.service_id and room_id is None:
        from apps.branches.schedule import dental_slot_room

        room_id = dental_slot_room(snapshot["branch"], resource, start_at,
                                  start_at + timedelta(minutes=duration_minutes))

    end_at = validate_appointment_availability(
        appointment.business,
        appointment.service,
        start_at,
        resource=resource,
        exclude_appointment=appointment,
        branch=snapshot["branch"],
        duration_minutes=duration_minutes,
        room_id=room_id,
    )
    if expected_end_at is not None and end_at != expected_end_at:
        raise ScheduleConflict(errors={"start_at": "The slot duration changed. Select a new slot."})
    if duration_minutes == int(duration_minutes):
        snapshot["booked_duration_minutes"] = int(duration_minutes)
    from .resource_booking import validate_resource_availability, set_reserved_resources
    previous_physical_resources = list(appointment.reserved_resources.values_list("resource_id", flat=True))
    physical_resources = validate_resource_availability(appointment.business, appointment.service, snapshot["branch"],
        start_at, end_at, exclude_appointment=appointment, room_id=room_id, unavailable_ids=(appointment.second_room_id,),
        preserve_snapshot=appointment.service_id is not None)
    if appointment.second_resource_id:
        from .booking_extras import validate_second_assignment
        _, second_room = validate_second_assignment(
            business=appointment.business, branch=snapshot["branch"], primary=resource,
            doctor_id=appointment.second_resource_id, room_id=appointment.second_room_id,
            start=start_at, end=end_at, exclude=appointment,
        )
        physical_resources.append(second_room)
    if appointment.booking_assistant_id:
        from .booking_extras import validate_booking_assistant
        validate_booking_assistant(business=appointment.business, branch=snapshot["branch"],
            assistant_id=appointment.booking_assistant_id, primary=resource, secondary=appointment.second_resource,
            start=start_at, end=end_at, exclude=appointment)

    fields = ["start_at", "end_at", "resource", "status", "updated_at", *snapshot]
    if appointment.booking_reminder:
        planned = parse_datetime(appointment.booking_reminder["send_at"])
        appointment.booking_reminder = {
            **appointment.booking_reminder,
            "send_at": (planned + (start_at - appointment.start_at)).isoformat(),
        }
        fields.append("booking_reminder")
    appointment.start_at = start_at
    appointment.end_at = end_at
    appointment.resource = resource
    appointment.status = previous_status
    for key, value in snapshot.items():
        setattr(appointment, key, value)
    appointment.save(update_fields=fields)
    set_reserved_resources(appointment, physical_resources)
    touch_appointment_plan(plan)

    schedule_appointment_followups(appointment)
    create_activity_event(
        business=appointment.business,
        client=appointment.client,
        actor=actor,
        event_type=ActivityEvents.APPOINTMENT_RESCHEDULED,
        instance=appointment,
        category="appointment",
        text=f"Запись перенесена: {appointment_activity_time(appointment, previous_start_at)} -> {appointment_activity_time(appointment)}",
        metadata={
            "event_type": ActivityEvents.APPOINTMENT_RESCHEDULED,
            "lifecycle_action": APPOINTMENT_LIFECYCLE_ACTIONS[ActivityEvents.APPOINTMENT_RESCHEDULED],
            "from": previous_status,
            "to": appointment.status,
            "previous_start_at": previous_start_at.isoformat(),
            "previous_end_at": previous_end_at.isoformat(),
            "start_at": appointment.start_at.isoformat(),
            "end_at": appointment.end_at.isoformat(),
            "previous_resource_id": previous_resource_id,
            "previous_branch_id": previous_branch_id,
            "previous_physical_resource_ids": previous_physical_resources,
            "physical_resource_ids": [item.pk for item in physical_resources],
            "branch_id": appointment.branch_id,
            "resource_id": appointment.resource_id,
            "reason": reason,
        },
    )
    if request is not None:
        write_audit_log(
            request,
            AuditLog.Actions.UPDATE,
            appointment,
            metadata={
                "kind": "lifecycle",
                "event_type": ActivityEvents.APPOINTMENT_RESCHEDULED,
                "lifecycle_action": APPOINTMENT_LIFECYCLE_ACTIONS[ActivityEvents.APPOINTMENT_RESCHEDULED],
                "from": previous_status,
                "to": appointment.status,
                "previous_start_at": previous_start_at.isoformat(),
                "previous_end_at": previous_end_at.isoformat(),
                "end_at": appointment.end_at.isoformat(),
                "previous_physical_resource_ids": previous_physical_resources,
                "physical_resource_ids": [item.pk for item in physical_resources],
                "start_at": appointment.start_at.isoformat(),
                "previous_resource_id": previous_resource_id,
                "previous_branch_id": previous_branch_id,
                "branch_id": appointment.branch_id,
                "resource_id": appointment.resource_id,
                "reason": reason,
            },
        )
    return appointment


def _assert_appointment_version(appointment, expected_updated_at):
    if expected_updated_at is not None and appointment.updated_at != expected_updated_at:
        raise InvalidTransition("The appointment changed. Reload it before applying this action.",
                                errors={"expected_updated_at": "Reload the current appointment."})


@transaction.atomic
def apply_appointment_status(
    *,
    appointment,
    actor,
    status_value,
    event_type,
    text,
    request=None,
    audit_metadata=None,
    reason="",
    activity_metadata=None,
    activity_source="api",
    expected_updated_at=None,
):
    Business.objects.select_for_update().get(pk=appointment.business_id)
    from apps.scheduling.plan_lifecycle import lock_appointment_plan, touch_appointment_plan
    plan = lock_appointment_plan(appointment)
    appointment = (
        Appointment.objects.select_for_update(of=("self",))
        .select_related("business", "client", "lead", "lead__responsible_user", "service", "resource", "resource__linked_user")
        .get(pk=appointment.pk)
    )
    if actor is not None:
        action = Actions.CANCEL if status_value == Appointment.Statuses.CANCELLED else Actions.UPDATE
        assert_can(actor, appointment.business, Resources.APPOINTMENTS, action, obj=appointment)
    _assert_appointment_version(appointment, expected_updated_at)
    previous_status = appointment.status
    if appointment.is_archived:
        raise InvalidTransition(
            "Archived appointments cannot change status.",
            errors={"status": "Restore the appointment before changing its status."},
        )
    if previous_status == status_value:
        raise InvalidTransition(errors={"status": "The appointment already has the requested status."})
    if previous_status in TERMINAL_APPOINTMENT_STATUSES:
        raise InvalidTransition(
            "Completed, cancelled, or missed appointments cannot change status.",
            errors={"status": "Create or restore the appropriate follow-up record instead."},
        )

    if status_value == Appointment.Statuses.COMPLETED:
        completed_at = timezone.now()
        early = completed_at < appointment.end_at
        reason = (reason or "").strip()
        if early and (not reason or actor is None):
            raise ValidationError({"reason": "An authorized actor and reason are required for early completion."})
        if len(reason) > 500:
            raise ValidationError({"reason": "Use at most 500 characters."})
        completion_metadata = {"early_completion": early, "completed_at": completed_at.isoformat()}
        if reason:
            completion_metadata["reason"] = reason
        activity_metadata = {**(activity_metadata or {}), **completion_metadata}
        audit_metadata = {**(audit_metadata or {}), **completion_metadata}

    from .lifecycle_extensions import validate_appointment_transition
    validate_appointment_transition(appointment=appointment, actor=actor, target=status_value)
    appointment.status = status_value
    appointment.save(update_fields=["status", "updated_at"])
    if plan is not None and status_value == Appointment.Statuses.COMPLETED:
        from apps.payments.plan_services import allocate_completed
        allocate_completed(plan, actor, appointment=appointment, completed_at=completed_at)
    touch_appointment_plan(plan)

    if status_value in TERMINAL_APPOINTMENT_STATUSES:
        cancel_appointment_followups(appointment)
    if status_value == Appointment.Statuses.COMPLETED:
        schedule_post_service_followup(appointment)
    elif status_value not in {Appointment.Statuses.CANCELLED, Appointment.Statuses.NO_SHOW}:
        schedule_appointment_followups(appointment)

    transition_metadata = {"reason": reason} if reason else {}
    if activity_metadata:
        transition_metadata.update(activity_metadata)
    create_appointment_activity(
        appointment=appointment,
        actor=actor,
        event_type=event_type,
        text=f"{text}: {appointment_activity_time(appointment)}",
        previous_status=previous_status,
        metadata=transition_metadata or None,
        source=activity_source,
    )
    if status_value in TERMINAL_APPOINTMENT_STATUSES:
        create_appointment_follow_up_task(appointment=appointment, actor=actor, request=request, reason=reason)
    if status_value == Appointment.Statuses.CANCELLED:
        run_appointment_cancelled_automations(appointment)
    if status_value == Appointment.Statuses.COMPLETED:
        run_appointment_completed_automations(appointment)
    notify_appointment_responsible(appointment, f"Appointment status changed to {status_value}", actor=actor,
        event_code={"confirmed": "visit-confirmed", "rescheduled": "visit-rescheduled", "cancelled": "visit-cancelled",
                    "completed": "visit-completed", "no_show": "visit-no-show"}.get(status_value, ""))
    if audit_metadata is not None:
        lifecycle_metadata = {
            "kind": "lifecycle",
            "event_type": event_type,
            "lifecycle_action": APPOINTMENT_LIFECYCLE_ACTIONS.get(event_type, event_type),
            "from": previous_status,
            "to": appointment.status,
        }
        lifecycle_metadata.update(audit_metadata)
        if request is not None:
            write_audit_log(
                request,
                AuditLog.Actions.UPDATE,
                appointment,
                metadata=lifecycle_metadata,
            )
        else:
            _write_system_appointment_audit(appointment=appointment, actor=actor, metadata=lifecycle_metadata)
    return appointment


def create_appointment_activity(*, appointment, actor, event_type, text, previous_status, metadata=None, source="api"):
    payload = {
        "event_type": event_type,
        "lifecycle_action": APPOINTMENT_LIFECYCLE_ACTIONS.get(event_type, event_type),
        "from": previous_status,
        "to": appointment.status,
    }
    if metadata:
        payload.update(metadata)
    return create_activity_event(
        business=appointment.business,
        client=appointment.client,
        actor=actor,
        event_type=event_type,
        instance=appointment,
        category="appointment",
        source=source,
        text=text,
        metadata=payload,
    )


def _write_system_appointment_audit(*, appointment, actor, metadata):
    metadata = sanitize_audit_metadata(metadata)
    AuditLog.objects.create(
        business=appointment.business,
        actor=actor if _is_active_business_member(appointment.business, actor) else None,
        action=AuditLog.Actions.UPDATE,
        category=infer_audit_category(AuditLog.Actions.UPDATE, appointment, metadata),
        risk_level=infer_audit_risk(AuditLog.Actions.UPDATE, appointment, metadata),
        entity_type=appointment.__class__.__name__,
        entity_id=str(appointment.pk),
        metadata=metadata,
    )


@transaction.atomic
def create_appointment_follow_up_task(*, appointment, actor, request=None, reason=""):
    Business.objects.select_for_update().get(pk=appointment.business_id)
    appointment = Appointment.objects.select_for_update().get(
        pk=appointment.pk, business_id=appointment.business_id)
    task_spec = _appointment_follow_up_task_spec(appointment, reason=reason)
    if task_spec is None:
        return None

    # Existing creation events identify built-in tasks, including older records.
    # Do not match editable titles or absorb explicit user/automation tasks.
    task_ids = ActivityEvent.objects.filter(
        business_id=appointment.business_id, event_type=ActivityEvents.TASK_CREATED,
        entity_type="Task", metadata__appointment_id=appointment.pk,
        metadata__appointment_status=appointment.status,
    ).values_list("entity_id", flat=True)
    existing = Task.objects.filter(
        business_id=appointment.business_id, appointment=appointment,
        pk__in=[int(value) for value in task_ids if value.isdecimal()],
    ).order_by("pk").first()
    if existing is not None:
        return existing
    if appointment.is_archived:
        raise InvalidTransition(errors={"appointment": "Restore the archived appointment before creating follow-up."})

    assignee = appointment_responsible_user(appointment, actor=actor)
    created_by = actor if _is_active_business_member(appointment.business, actor) else None
    task = Task.objects.create(
        business=appointment.business,
        title=task_spec["title"],
        description=task_spec["description"],
        client=appointment.client,
        lead=appointment.lead,
        appointment=appointment,
        assignee=assignee,
        created_by=created_by,
        due_at=task_spec["due_at"],
        priority=task_spec["priority"],
    )
    create_activity_event(
        business=appointment.business,
        client=appointment.client,
        actor=actor,
        event_type=ActivityEvents.TASK_CREATED,
        instance=task,
        category="task",
        text=f"Task created from appointment #{appointment.id}",
        metadata={
            "appointment_id": appointment.id,
            "appointment_status": appointment.status,
            "reason": reason,
        },
    )
    if request is not None:
        write_audit_log(
            request,
            AuditLog.Actions.CREATE,
            task,
            metadata={
                "kind": "appointment_follow_up",
                "appointment_id": appointment.id,
                "appointment_status": appointment.status,
                "reason": reason,
            },
        )
    if task.assignee_id:
        create_task_notification(task, f"New appointment follow-up task: {task.title}", event_code="task-created")
    return task


def _appointment_follow_up_task_spec(appointment, *, reason=""):
    reason_text = f"\nReason: {reason}" if reason else ""
    due_at = timezone.now() + timedelta(hours=2)
    if appointment.status == Appointment.Statuses.CANCELLED:
        return {
            "title": f"Follow up cancelled appointment #{appointment.id}",
            "description": f"Contact the client after cancellation and agree the next step.{reason_text}",
            "priority": Task.Priorities.HIGH,
            "due_at": due_at,
        }
    if appointment.status == Appointment.Statuses.NO_SHOW:
        return {
            "title": f"Follow up no-show appointment #{appointment.id}",
            "description": f"Contact the client after the missed appointment and decide whether to rebook.{reason_text}",
            "priority": Task.Priorities.HIGH,
            "due_at": due_at,
        }
    if appointment.status == Appointment.Statuses.COMPLETED:
        return {
            "title": f"Follow up completed appointment #{appointment.id}",
            "description": "Check satisfaction, add notes and offer the next booking when relevant.",
            "priority": Task.Priorities.NORMAL,
            "due_at": timezone.now() + timedelta(days=1),
        }
    return None


def notify_appointment_responsible(appointment, text, *, actor=None, priority=None, event_code=""):
    from apps.notifications.routing import filter_notification_recipients

    recipient = appointment_responsible_user(appointment, actor=actor)
    if recipient is None:
        return None
    priority = priority or Notification.Priorities.NORMAL
    if not filter_notification_recipients(business=appointment.business, users=[recipient],
                                         category=Notification.Categories.APPOINTMENTS, priority=priority):
        return None
    return Notification.objects.create(
        business=appointment.business,
        recipient=recipient,
        client=appointment.client,
        appointment=appointment,
        channel=Notification.Channels.SYSTEM,
        category=Notification.Categories.APPOINTMENTS,
        priority=priority,
        text=text,
        event_code=event_code,
        send_at=timezone.now(),
        status=Notification.Statuses.PENDING,
        action_url=f"/app/appointments/{appointment.id}",
        action_label="Open appointment",
    )


def appointment_responsible_user(appointment, *, actor=None):
    if appointment.responsible_user_id:
        user = appointment.responsible_user
        return user if user.is_active and _is_active_business_member(appointment.business, user) else None
    candidates = [
        getattr(getattr(appointment, "lead", None), "responsible_user", None),
        getattr(getattr(appointment, "resource", None), "linked_user", None),
        actor,
        appointment.business.owner,
    ]
    for candidate in candidates:
        if _is_active_business_member(appointment.business, candidate):
            return candidate
    return None


def _is_active_business_member(business, user):
    if not user:
        return False
    if business.owner_id == user.id:
        return True
    return business.members.filter(user=user, is_active=True).exists()


def run_appointment_cancelled_automations(appointment):
    run_automations_for_event(
        business=appointment.business,
        trigger_type=AutomationRule.TriggerTypes.APPOINTMENT_CANCELLED,
        entity=appointment,
        payload={"trigger_type": AutomationRule.TriggerTypes.APPOINTMENT_CANCELLED, "appointment_id": appointment.id},
    )


def run_appointment_completed_automations(appointment):
    run_automations_for_event(
        business=appointment.business,
        trigger_type=AutomationRule.TriggerTypes.APPOINTMENT_COMPLETED,
        entity=appointment,
        payload={"trigger_type": AutomationRule.TriggerTypes.APPOINTMENT_COMPLETED, "appointment_id": appointment.id},
    )


@transaction.atomic
def schedule_appointment_followups(appointment, *, responsible_user=None):
    Business.objects.select_for_update().get(pk=appointment.business_id)
    appointment = Appointment.objects.select_related("business", "client", "service", "resource", "lead", "lead__responsible_user").get(pk=appointment.pk)
    if appointment.status in {Appointment.Statuses.CANCELLED, Appointment.Statuses.COMPLETED, Appointment.Statuses.NO_SHOW}:
        return []

    cancel_appointment_followups(appointment)
    notifications = []
    for scenario in [AppointmentMessageSetting.Scenarios.CONFIRMATION, AppointmentMessageSetting.Scenarios.REMINDER]:
        notification = queue_appointment_message(appointment, get_appointment_message_setting(appointment.business, scenario), responsible_user=responsible_user)
        if notification is not None:
            notifications.append(notification)
    return notifications


@transaction.atomic
def schedule_post_service_followup(appointment, *, responsible_user=None):
    Business.objects.select_for_update().get(pk=appointment.business_id)
    appointment = Appointment.objects.select_related("business", "client", "service", "resource", "lead", "lead__responsible_user").get(pk=appointment.pk)
    if appointment.status != Appointment.Statuses.COMPLETED:
        return None
    setting = get_appointment_message_setting(appointment.business, AppointmentMessageSetting.Scenarios.THANK_YOU)
    from apps.scheduling.message_settings import UNFINISHED_DELIVERY_STATUSES
    Notification.objects.filter(
        business=appointment.business,
        appointment=appointment,
        status__in=UNFINISHED_DELIVERY_STATUSES,
        action_label__in=[APPOINTMENT_THANK_YOU_LABEL, setting.label],
    ).update(status=Notification.Statuses.CANCELLED, next_retry_at=None, locked_at=None, updated_at=timezone.now())
    return queue_appointment_message(appointment, setting, responsible_user=responsible_user)


def cancel_appointment_followups(appointment):
    from apps.scheduling.message_settings import UNFINISHED_DELIVERY_STATUSES
    labels = {APPOINTMENT_CONFIRMATION_LABEL, APPOINTMENT_REMINDER_LABEL, APPOINTMENT_THANK_YOU_LABEL}
    labels.update(appointment.business.appointment_message_settings.filter(is_custom=False).values_list("label", flat=True))
    return Notification.objects.filter(
        business=appointment.business,
        appointment=appointment,
        status__in=UNFINISHED_DELIVERY_STATUSES,
        action_label__in=labels,
    ).update(status=Notification.Statuses.CANCELLED, next_retry_at=None, locked_at=None, updated_at=timezone.now())


def queue_appointment_message(appointment, setting, *, responsible_user=None):
    from apps.notifications.routing import filter_notification_recipients

    if setting.is_custom or not setting.is_enabled:
        return None
    channel = _appointment_notification_channel(appointment.client, setting.channel_policy, scenario=setting.scenario)
    if setting.scenario == "confirmation" and channel == "whatsapp" and appointment.status == Appointment.Statuses.CONFIRMED:
        from apps.notifications.channels import active_delivery_channel
        bound = active_delivery_channel(appointment.business, "whatsapp", scenario="confirmation")
        if bound and bound.config_json.get("provider_mode") == "ycloud":
            return None
    recipient = None if channel != Notification.Channels.SYSTEM else (responsible_user or appointment_responsible_user(appointment))
    priority = Notification.Priorities.HIGH if setting.scenario == "confirmation" else Notification.Priorities.NORMAL
    if recipient is not None and not filter_notification_recipients(business=appointment.business, users=[recipient], category=Notification.Categories.APPOINTMENTS, priority=priority):
        return None
    anchor = appointment.end_at if setting.scenario == "thank_you" else appointment.start_at
    return Notification.objects.create(
        business=appointment.business, recipient=recipient, client=appointment.client, appointment=appointment,
        channel=channel, category=Notification.Categories.APPOINTMENTS, priority=priority,
        text=render_appointment_message(appointment, setting.template_text),
        event_code={"confirmation": "visit-confirmation", "reminder": "visit-reminder", "thank_you": "visit-thank-you"}.get(setting.scenario, "") if channel == "system" else "",
        send_at=max(timezone.now() + timedelta(minutes=5), anchor + timedelta(minutes=setting.offset_minutes)),
        status=Notification.Statuses.PENDING, action_url=f"/app/appointments/{appointment.id}",
        action_label=APPOINTMENT_MESSAGE_DEFAULTS[setting.scenario]["label"],
    )


def ensure_appointment_message_settings(business):
    settings = []
    for scenario, defaults in APPOINTMENT_MESSAGE_DEFAULTS.items():
        setting, _ = AppointmentMessageSetting.objects.get_or_create(
            business=business,
            scenario=scenario,
            is_custom=False,
            defaults={
                "label": defaults["label"],
                "offset_minutes": defaults["offset_minutes"],
                "template_text": defaults["template_text"],
                "channel_policy": AppointmentMessageSetting.ChannelPolicies.AUTO,
                "is_enabled": True,
            },
        )
        settings.append(setting)
    return settings


def get_appointment_message_setting(business, scenario):
    setting = AppointmentMessageSetting.objects.filter(business=business, scenario=scenario, is_custom=False).first()
    if setting:
        return setting
    defaults = APPOINTMENT_MESSAGE_DEFAULTS[scenario]
    return AppointmentMessageSetting(
        business=business,
        scenario=scenario,
        label=defaults["label"],
        offset_minutes=defaults["offset_minutes"],
        template_text=defaults["template_text"],
        channel_policy=AppointmentMessageSetting.ChannelPolicies.AUTO,
        is_enabled=True,
    )


def render_appointment_message(appointment, template_text):
    local_start = timezone.localtime(appointment.start_at, _business_zone(appointment.business))
    local_end = timezone.localtime(appointment.end_at, _business_zone(appointment.business))
    address = appointment.branch_address if appointment.branch_id else (appointment.business.address or "")
    values = {
        "business_name": appointment.business.name,
        "client_name": appointment.client.full_name or appointment.client.phone or "клиент",
        "service_name": appointment.service.name if appointment.service_id else "",
        "resource_name": appointment.resource.name if appointment.resource_id else "",
        "resource_text": f" у {appointment.resource.name}" if appointment.resource_id else "",
        "date": local_start.strftime("%d.%m"),
        "time": local_start.strftime("%H:%M"),
        "end_time": local_end.strftime("%H:%M"),
        "address": address,
        "address_text": f" Адрес: {address}." if address else "",
    }
    return template_text.format_map(_SafeFormatDict(values))


def _appointment_notification_channel(client, channel_policy, *, scenario=None):
    if channel_policy == AppointmentMessageSetting.ChannelPolicies.AUTO:
        return _preferred_client_channel(client, scenario=scenario)
    return channel_policy


def _preferred_client_channel(client, *, scenario=None):
    from apps.notifications.channels import preferred_client_delivery_channel
    return preferred_client_delivery_channel(client, scenario=scenario)


class _SafeFormatDict(dict):
    def __missing__(self, key):
        return "{" + key + "}"
