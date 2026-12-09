"""Durable internal delivery for the existing client payment timeline."""

from django.db import transaction
from django.db.models import F, Q

from apps.activities.models import ActivityEvent
from apps.activities.taxonomy import ActivityEvents
from apps.businesses.models import Business
from apps.integrations.models import BusinessEvent, FINANCE_ACTIVITY_OUTBOX_SOURCE

from .models import FinancialEvent, Payment


TIMELINE_EVENTS = {
    Payment.Kinds.RECEIPT: ActivityEvents.CLIENT_PAYMENT_RECORDED,
    Payment.Kinds.REFUND: ActivityEvents.CLIENT_PAYMENT_REFUNDED,
}


def _delivery_key(fact):
    return f"payment-activity:{fact.pk}:v{fact.event_version}"


def enqueue_payment_activity(fact):
    delivery, _ = BusinessEvent.all_events.get_or_create(
        business_id=fact.business_id, source=FINANCE_ACTIVITY_OUTBOX_SOURCE, deduplication_key=_delivery_key(fact),
        defaults={"external_id": str(fact.pk), "event_type": TIMELINE_EVENTS[fact.kind], "occurred_at": fact.occurred_at},
    )
    return delivery


def acknowledge_activity_delivery(delivery, activity_at):
    if delivery.status != BusinessEvent.Statuses.PROCESSED:
        delivery.processed_at = activity_at
        delivery.status = BusinessEvent.Statuses.PROCESSED
        delivery.save(update_fields=["processed_at", "status"])


@transaction.atomic
def replay_payment_activity(*, business_id, fact_id):
    """Repair a missing timeline entry from a committed, tenant-scoped outbox record."""
    Business.objects.select_for_update().only("pk").get(pk=business_id)
    fact = FinancialEvent.objects.select_related("payment__client", "payment__created_by", "payment__business").filter(
        pk=fact_id, business_id=business_id, kind__in=TIMELINE_EVENTS, currency="KZT",
        payment__kind=F("kind"), payment__currency=F("currency"), payment__amount=F("amount"),
        payment__business_id=business_id, payment__client__business_id=business_id, payment__source="manual",
    ).filter(Q(branch__isnull=True) | Q(branch__business_id=business_id)).get()
    delivery = BusinessEvent.all_events.select_for_update().get(
        business_id=business_id, source=FINANCE_ACTIVITY_OUTBOX_SOURCE, deduplication_key=_delivery_key(fact),
        external_id=str(fact.pk), event_type=TIMELINE_EVENTS[fact.kind],
    )
    payment = fact.payment
    activity_at = ActivityEvent.objects.filter(business_id=business_id, entity_type="Payment",
        entity_id=str(payment.pk), client_id=payment.client_id, event_type=delivery.event_type,
    ).values_list("created_at", flat=True).first()
    restored = activity_at is None
    if restored:
        from .services import write_payment_activity

        activity = write_payment_activity(payment)
        activity_at = delivery.processed_at or delivery.created_at
        ActivityEvent.objects.filter(pk=activity.pk).update(created_at=activity_at)
    acknowledge_activity_delivery(delivery, activity_at)
    return restored
