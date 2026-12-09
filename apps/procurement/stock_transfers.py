"""Dispatch and receive a tracked lot through two movements in the stock ledger."""
from zoneinfo import ZoneInfo

from django.db import connection, transaction
from django.db.models import F, Q
from django.shortcuts import get_object_or_404
from django.utils import timezone
from rest_framework.exceptions import PermissionDenied, ValidationError

from apps.branches.access import accessible_branches, assert_branch_access
from apps.businesses.access import Actions
from apps.core.audit import write_actor_audit_log
from apps.core.domain_errors import InvalidTransition
from apps.core.idempotency import CRMCommandResult
from apps.core.models import AuditLog

from . import stock
from .stock_lots import reconciled_lots, remaining_lots
from .stock_models import LOT_STOCK_IN, StockLotAllocation, StockMaterial, StockMovement, StockReceiptDetails, StockTransfer


def available():
    return StockTransfer._meta.db_table in connection.introspection.table_names()


def assert_can_move(actor, business):
    stock.assert_catalog(actor, business, Actions.UPDATE)
    if not stock.receipt_details_enabled(business):
        raise PermissionDenied("Tracked stock transfers are not available for this business.")
    if not available():
        raise InvalidTransition("Install the stock transfer schema to move lots.")


def transfers_for(actor, business, branch):
    allowed = accessible_branches(actor, business)
    return StockTransfer.objects.filter(
        Q(dispatched__branch=branch) | Q(destination=branch),
        business=business, destination__in=allowed, dispatched__branch__in=allowed,
        dispatched__material__business=business, dispatched__kind=StockMovement.Kinds.TRANSFER_OUT,
        source_lot__movement__kind__in=LOT_STOCK_IN, source_lot__movement__lot_tracking=True,
        source_lot__movement__material_id=F("dispatched__material_id"),
        source_lot__movement__branch_id=F("dispatched__branch_id"),
    ).select_related("dispatched__branch", "dispatched__material", "destination", "received", "source_lot").order_by("-pk")


def transfer_item(row):
    sent = row.dispatched
    return {
        "id": row.pk, "material": sent.material.name, "unit": sent.material.unit,
        "origin": sent.branch_id, "origin_name": sent.branch.name,
        "destination": row.destination_id, "destination_name": row.destination.name,
        "lot_code": row.source_lot.lot_code, "expires_on": row.source_lot.expires_on,
        "quantity": str(sent.previous - sent.quantity), "reason": sent.reason,
        "state": "received" if row.received_id else "in_transit",
        "dispatched_movement": sent.pk, "dispatched_at": sent.created_at,
        "received_movement": row.received_id, "received_at": row.received.created_at if row.received_id else None,
    }


def _day(business):
    return timezone.localdate(timezone=ZoneInfo(business.timezone))


def lots_for_dispatch(business, origin, material, after):
    last = StockMovement.objects.filter(material=material, branch=origin).order_by("-pk").first()
    day = _day(business)
    lots = remaining_lots(material, origin).filter(Q(expires_on__isnull=True) | Q(expires_on__gte=day),
                                                  movement_id__gt=after).order_by("movement_id")
    page = list(lots[:51])
    return {"items": [{"receipt": row.movement_id, "lot_code": row.lot_code, "expires_on": row.expires_on,
                       "quantity": str(row.remaining)} for row in page[:50]],
            "next": page[49].movement_id if len(page) > 50 else None, "revision": last.pk if last else 0}


@transaction.atomic
def dispatch(actor, business, *, origin, destination, receipt, quantity, revision, reason):
    stock.assert_catalog(actor, business, Actions.UPDATE)
    assert_branch_access(actor, business, origin, active=True)
    assert_branch_access(actor, business, destination, active=True)
    stock.assert_internal_authority(business)
    if origin.pk == destination.pk:
        raise ValidationError({"destination": "Choose a different destination branch."})
    lot = get_object_or_404(StockReceiptDetails, movement_id=receipt, movement__branch=origin,
        movement__material__business=business, movement__kind__in=LOT_STOCK_IN, movement__lot_tracking=True)
    material = StockMaterial.objects.select_for_update().get(pk=lot.movement.material_id, business=business)
    last = StockMovement.objects.filter(material=material, branch=origin).latest("pk")
    if revision != last.pk:
        raise stock.StaleStock()
    stock.quantity_valid(material, quantity)
    if quantity <= stock.ZERO:
        raise ValidationError({"quantity": "stock_positive_quantity"})
    lots, _ = reconciled_lots(material, origin, last.quantity)
    source = next((row for row in lots if row.pk == lot.pk), None)
    if source is None or quantity > source.remaining:
        raise InvalidTransition("The quantity exceeds the tracked lot balance.")
    if source.expires_on is not None and source.expires_on < _day(business):
        raise InvalidTransition("The selected lot has expired.")
    sent = StockMovement.objects.create(material=material, branch=origin, actor=actor,
        kind=StockMovement.Kinds.TRANSFER_OUT, previous=last.quantity, quantity=last.quantity - quantity,
        reason=reason, lot_tracking=True)
    StockLotAllocation.objects.create(movement=sent, receipt=source, quantity=quantity,
                                      unit_cost=source.unit_cost, currency=source.currency)
    transfer = StockTransfer.objects.create(business=business, source_lot=source, destination=destination, dispatched=sent)
    write_actor_audit_log(actor=actor, business=business, instance=transfer, action=AuditLog.Actions.CREATE, metadata={
        "kind": "stock_transfer_dispatched", "origin": origin.pk, "destination": destination.pk,
        "source_movement": source.movement_id, "dispatch_movement": sent.pk,
    })
    return CRMCommandResult(data={"id": transfer.pk}, status_code=201, resource=transfer)


@transaction.atomic
def receive(actor, business, *, destination, transfer_id, physically_confirmed):
    stock.assert_catalog(actor, business, Actions.UPDATE)
    assert_branch_access(actor, business, destination, active=True)
    stock.assert_internal_authority(business)
    transfer = get_object_or_404(
        transfers_for(actor, business, destination).select_for_update(of=("self",)),
        pk=transfer_id, destination=destination,
    )
    if not physically_confirmed:
        raise ValidationError({"physically_confirmed": "Confirm the physical receipt of the lot."})
    if transfer.received_id is not None:
        return CRMCommandResult(data={"id": transfer.pk}, status_code=200, resource=transfer)
    sent = transfer.dispatched
    material = StockMaterial.objects.select_for_update().get(pk=sent.material_id, business=business)
    allocation = get_object_or_404(StockLotAllocation, movement=sent, receipt=transfer.source_lot_id)
    last = StockMovement.objects.filter(material=material, branch=destination).order_by("-pk").first()
    previous = last.quantity if last else stock.ZERO
    balance = previous + allocation.quantity
    stock.quantity_valid(material, balance)
    movement = StockMovement.objects.create(material=material, branch=destination, actor=actor,
        kind=StockMovement.Kinds.TRANSFER_IN, previous=previous, quantity=balance, lot_tracking=True)
    source = transfer.source_lot
    StockReceiptDetails.objects.create(movement=movement, lot_code=source.lot_code, expires_on=source.expires_on,
                                      unit_cost=allocation.unit_cost, currency=allocation.currency)
    transfer.received = movement
    transfer.save(update_fields=["received"])
    write_actor_audit_log(actor=actor, business=business, instance=transfer, action=AuditLog.Actions.UPDATE, metadata={
        "kind": "stock_transfer_received", "origin": sent.branch_id, "destination": destination.pk,
        "dispatch_movement": sent.pk, "receipt_movement": movement.pk,
    })
    return CRMCommandResult(data={"id": transfer.pk}, status_code=201, resource=transfer)
