"""Internal delivery of the CRM timeline for a finalized dental plan visit."""

from zoneinfo import ZoneInfo

from django.conf import settings
from django.db import transaction
from django.db.models import F, Q

from apps.activities.models import ActivityEvent
from apps.activities.taxonomy import ActivityEvents
from apps.businesses.models import Business
from apps.integrations.models import BusinessEvent, FINANCE_ACTIVITY_OUTBOX_SOURCE
from apps.scheduling.models import Appointment

from .finance_activity_outbox import acknowledge_activity_delivery
from .models import FinancialEvent


EVENT_TYPE = ActivityEvents.APPOINTMENT_COMPLETED


def _delivery_scope(fact):
    return {
        "business_id": fact.business_id,
        "source": FINANCE_ACTIVITY_OUTBOX_SOURCE,
        "deduplication_key": f"plan-completion-activity:{fact.pk}:v{fact.event_version}",
    }


def _timeline(appointment):
    return ActivityEvent.objects.filter(
        business_id=appointment.business_id, client_id=appointment.client_id,
        entity_type="Appointment", entity_id=str(appointment.pk), event_type=EVENT_TYPE,
    )


def record_plan_completion_delivery(appointment, version):
    """Bind the charged visit to its timeline entry inside clinical completion."""
    if not settings.DENTAL_FINANCIAL_EVENTS_ENABLED:
        return
    fact = FinancialEvent.objects.filter(
        business_id=appointment.business_id, plan_step__appointment=appointment,
        encounter_version=version, kind=FinancialEvent.Kinds.PLAN_CHARGE, currency="KZT",
    ).first()
    if fact is None:
        return

    activity = _timeline(appointment).get()
    delivery, _ = BusinessEvent.all_events.get_or_create(
        **_delivery_scope(fact), defaults={
            "event_type": EVENT_TYPE, "external_id": str(fact.pk), "occurred_at": fact.occurred_at,
            "payload_json": {key: activity.metadata[key] for key in ("from", "completed_at", "early_completion")},
        },
    )
    acknowledge_activity_delivery(delivery, activity.created_at)


@transaction.atomic
def replay_plan_completion_activity(*, business_id, fact_id):
    """Restore the existing projection without applying the completion command again."""
    Business.objects.select_for_update().only("pk").get(pk=business_id)
    fact = FinancialEvent.objects.select_related("plan_step__appointment__business", "actor").filter(
        pk=fact_id, business_id=business_id, kind=FinancialEvent.Kinds.PLAN_CHARGE, currency="KZT",
        plan_step__plan__business_id=business_id, plan_terms__plan_id=F("plan_step__plan_id"),
        plan_step__appointment__business_id=business_id,
        plan_step__appointment__client_id=F("plan_step__plan__client_id"),
        plan_step__appointment__client__business_id=business_id,
        plan_step__appointment__status=Appointment.Statuses.COMPLETED,
        encounter_version__encounter__business_id=business_id,
        encounter_version__encounter__appointment_id=F("plan_step__appointment_id"),
    ).filter(
        Q(branch__isnull=True, plan_step__appointment__branch__isnull=True)
        | Q(branch__business_id=business_id, branch_id=F("plan_step__appointment__branch_id"))
    ).get()
    delivery = BusinessEvent.all_events.select_for_update().get(
        **_delivery_scope(fact), external_id=str(fact.pk), event_type=EVENT_TYPE,
    )
    appointment = fact.plan_step.appointment
    timeline = _timeline(appointment)
    activity_at = timeline.values_list("created_at", flat=True).first()
    if activity_at is not None:
        acknowledge_activity_delivery(delivery, activity_at)
        return False

    from apps.scheduling.services import create_appointment_activity

    details = delivery.payload_json
    start = appointment.start_at.astimezone(ZoneInfo(fact.business_timezone))
    activity = create_appointment_activity(
        appointment=appointment, actor=fact.actor, event_type=EVENT_TYPE,
        text=f"Визит завершён: {start:%d.%m.%Y %H:%M}",
        previous_status=details["from"],
        metadata={key: details[key] for key in ("completed_at", "early_completion")},
    )
    activity_at = delivery.processed_at or delivery.created_at
    timeline.filter(pk=activity.pk).update(created_at=activity_at)
    acknowledge_activity_delivery(delivery, activity_at)
    return True
