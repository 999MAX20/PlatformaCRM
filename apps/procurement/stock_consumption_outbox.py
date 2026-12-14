"""Durable delivery of the audit record for a committed dental stock issue."""

import logging

from django.db import transaction
from django.db.models import F
from django.utils import timezone

from apps.core.audit import write_actor_audit_log
from apps.core.models import AuditLog
from apps.integrations.models import BusinessEvent, FINANCE_ACTIVITY_OUTBOX_SOURCE
from apps.payments.finance_activity_outbox import acknowledge_activity_delivery

from .stock_models import StockMovement


EVENT_TYPE = "inventory.consumption.posted"
AUDIT_KIND = f"stock_{StockMovement.Kinds.CONSUMPTION}"
logger = logging.getLogger("zani.stock_consumption_audit")


def _delivery_scope(business_id, movement_id):
    return {
        "business_id": business_id, "source": FINANCE_ACTIVITY_OUTBOX_SOURCE, "event_type": EVENT_TYPE,
        "external_id": str(movement_id), "deduplication_key": f"stock-consumption:{movement_id}:v1",
    }


def _log_delivery_after_commit(occurred_at, outcome):
    def log_delivery():
        age_ms = (timezone.now() - occurred_at).total_seconds() * 1000
        logger.info("stock.consumption_audit_delivered", extra={
            "audit_delivery_result": outcome,
            "event_age_ms": round(max(0, age_ms), 2),
        })

    transaction.on_commit(log_delivery, robust=True)


def record_consumption_delivery(*, business, movements, audit):
    first = movements[0]
    delivery, _ = BusinessEvent.all_events.get_or_create(
        **_delivery_scope(business.pk, first.pk),
        defaults={"occurred_at": first.created_at, "payload_json": {"movement_ids": [row.pk for row in movements]}},
    )
    acknowledge_activity_delivery(delivery, audit.created_at)
    _log_delivery_after_commit(delivery.occurred_at, "recorded")


@transaction.atomic
def replay_consumption_audit(*, business_id, movement_id):
    """Rebuild the audit entry without touching quantities or lot prices."""
    delivery = BusinessEvent.all_events.select_for_update().get(**_delivery_scope(business_id, movement_id))
    movement_ids = delivery.payload_json.get("movement_ids")
    if (not isinstance(movement_ids, list) or not 1 <= len(movement_ids) <= 50 or movement_ids[0] != movement_id
            or any(type(item) is not int for item in movement_ids)):
        raise StockMovement.DoesNotExist()
    movements = StockMovement.objects.select_related("actor", "material__business").filter(
        material__business_id=business_id, branch__business_id=business_id,
        appointment__business_id=business_id, appointment__client__business_id=business_id,
        kind=StockMovement.Kinds.CONSUMPTION, previous__gt=F("quantity"), lot_tracking=True,
    )
    first = movements.get(pk=movement_id)
    if movements.filter(pk__in=movement_ids, branch_id=first.branch_id, appointment_id=first.appointment_id,
                        actor_id=first.actor_id).count() != len(movement_ids):
        raise StockMovement.DoesNotExist()

    entry = AuditLog.objects.filter(
        business_id=business_id, entity_type="StockMovement", entity_id=str(first.pk),
        action=AuditLog.Actions.UPDATE, metadata__kind=AUDIT_KIND,
    ).first()
    metadata = {"kind": AUDIT_KIND, "branch_id": first.branch_id, "movement_ids": movement_ids}
    if entry is not None:
        if entry.metadata != metadata:
            raise AuditLog.DoesNotExist()
        acknowledge_activity_delivery(delivery, entry.created_at)
        _log_delivery_after_commit(delivery.occurred_at, "already_present")
        return False

    restored = write_actor_audit_log(
        actor=first.actor, action=AuditLog.Actions.UPDATE, instance=first, business=first.material.business, metadata=metadata,
    )
    activity_at = delivery.processed_at or delivery.created_at
    AuditLog.objects.filter(pk=restored.pk).update(created_at=activity_at)
    acknowledge_activity_delivery(delivery, activity_at)
    _log_delivery_after_commit(delivery.occurred_at, "restored")
    return True
