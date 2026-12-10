"""Dispatch and receive a tracked lot through two movements in the stock ledger."""
from zoneinfo import ZoneInfo

from django.db import connection, transaction
from django.db.models import Case, DecimalField, F, OuterRef, Q, Subquery, Sum, Value, When
from django.db.models.functions import Coalesce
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
from .stock_lots import numbered_usable_lot, reconciled_lots, remaining_lots, usable_stock
from .stock_models import (
    LOT_STOCK_IN, StockLotAllocation, StockMaterial, StockMaterialBranchLimits, StockMovement, StockReceiptDetails,
    StockTransfer, StockTransferReceiptPart,
)


def available():
    return StockTransfer._meta.db_table in connection.introspection.table_names()


def partial_receipts_available():
    return StockTransferReceiptPart._meta.db_table in connection.introspection.table_names()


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


def with_received_parts(rows):
    totals = StockTransferReceiptPart.objects.filter(transfer_id=OuterRef("pk")).order_by().values("transfer_id")
    return rows.annotate(partial_quantity=Subquery(
        totals.annotate(total=Sum(F("movement__quantity") - F("movement__previous"))).values("total"),
    ))


def receipt_origins(actor, business, branch, material, movement_ids):
    if not movement_ids or not available():
        return {}
    transfers = transfers_for(actor, business, branch).filter(
        destination=branch, dispatched__material=material,
        dispatched__branch__is_active=True, dispatched__branch__archived_at__isnull=True,
    ).order_by()
    legacy = transfers.filter(received_id__in=movement_ids).values_list(
        "received_id", "dispatched__branch_id", "source_lot__movement_id",
    )
    origins = {movement: {"branch": origin, "receipt": receipt} for movement, origin, receipt in legacy}
    if partial_receipts_available():
        parts = StockTransferReceiptPart.objects.filter(movement_id__in=movement_ids, transfer__in=transfers)
        origins.update({
            movement: {"branch": origin, "receipt": receipt}
            for movement, origin, receipt in parts.values_list(
                "movement_id", "transfer__dispatched__branch_id", "transfer__source_lot__movement_id",
            )
        })
    return origins


def transfer_item(row):
    sent = row.dispatched
    quantity = sent.previous - sent.quantity
    received_quantity = quantity if row.received_id else getattr(row, "partial_quantity", None) or stock.ZERO
    return {
        "id": row.pk, "material": sent.material.name, "unit": sent.material.unit,
        "origin": sent.branch_id, "origin_name": sent.branch.name,
        "destination": row.destination_id, "destination_name": row.destination.name,
        "lot_code": row.source_lot.lot_code, "expires_on": row.source_lot.expires_on,
        "quantity": str(quantity), "reason": sent.reason,
        "received_quantity": str(received_quantity), "in_transit_quantity": str(quantity - received_quantity),
        "state": "received" if row.received_id else "in_transit",
        "dispatched_movement": sent.pk, "dispatched_at": sent.created_at,
        "received_movement": row.received_id, "received_at": row.received.created_at if row.received_id else None,
    }


def _day(business):
    return timezone.localdate(timezone=ZoneInfo(business.timezone))


def _inbound_rows(actor, business, branch, day):
    return transfers_for(actor, business, branch).filter(destination=branch, received__isnull=True).filter(
        Q(source_lot__expires_on__isnull=True) | Q(source_lot__expires_on__gte=day))


def _visible_inbound(actor, business, branch, material, day, needs_number):
    arrivals = _inbound_rows(actor, business, branch, day).filter(dispatched__material=material)
    if needs_number:
        arrivals = arrivals.filter(numbered_usable_lot(day, "source_lot__"))
    if partial_receipts_available():
        arrivals = with_received_parts(arrivals)
    return sum((row.dispatched.previous - row.dispatched.quantity - (getattr(row, "partial_quantity", None) or stock.ZERO)
                for row in arrivals), stock.ZERO)


def with_visible_inbound_quantity(materials, actor, business, branch, day):
    if not available():
        return materials.annotate(visible_inbound_quantity=Value(None, output_field=DecimalField()))
    arrivals = _inbound_rows(actor, business, branch, day).filter(dispatched__material_id=OuterRef("pk")).order_by()
    remaining = F("dispatched__previous") - F("dispatched__quantity")
    if partial_receipts_available():
        arrivals = with_received_parts(arrivals)
        remaining -= Coalesce(F("partial_quantity"), Value(stock.ZERO))

    def total(rows):
        amounts = rows.values("dispatched__material_id").annotate(remaining=Sum(remaining)).values("remaining")
        return Coalesce(Subquery(amounts), Value(stock.ZERO))

    return materials.annotate(visible_inbound_quantity=Case(
        When(requires_receipt_lot=True, then=total(arrivals.filter(numbered_usable_lot(day, "source_lot__")))),
        default=total(arrivals),
    ))


def transfer_suggestions(actor, business, destination, material):
    assert_can_move(actor, business)
    assert_branch_access(actor, business, destination, active=True)
    stock.assert_internal_authority(business)
    result = {"items": [], "shortage": None, "in_transit": None, "needs_review": False}
    if not stock.branch_limits_available():
        return result
    limits = StockMaterialBranchLimits.objects.filter(material=material)
    minimum = limits.filter(branch=destination).values_list("minimum", flat=True).first()
    if minimum is None:
        return result

    day = _day(business)
    needs_number = stock.lot_requirements_available() and hasattr(material, "lot_requirement")
    current, _, _ = usable_stock(material, destination, day, needs_number)
    inbound = _visible_inbound(actor, business, destination, material, day, needs_number)
    shortage = max(minimum - current - inbound, stock.ZERO)
    result.update(shortage=str(shortage), in_transit=str(inbound))
    if shortage == stock.ZERO:
        return result

    sources = limits.filter(branch__in=accessible_branches(actor, business, active_only=True), maximum__isnull=False)
    for entry in sources.exclude(branch=destination).select_related("branch").order_by("branch__name", "branch_id"):
        try:
            usable, lots, revision = usable_stock(material, entry.branch, day, needs_number)
        except ValidationError:
            result["needs_review"] = True
            continue
        surplus = usable - entry.maximum
        if not lots or surplus <= stock.ZERO:
            continue
        lot = lots[0]
        quantity = min(shortage, surplus, lot.remaining)
        result["items"].append({
            "origin": entry.branch_id, "origin_name": entry.branch.name, "lot": lot.movement_id,
            "lot_code": lot.lot_code, "expires_on": lot.expires_on, "quantity": str(quantity), "revision": revision,
        })
    return result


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
def receive(actor, business, *, destination, transfer_id, physically_confirmed, quantity=None, expected_received=None):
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
        if quantity is not None:
            raise InvalidTransition("The transfer has already been received. Refresh the transfer.")
        return CRMCommandResult(data={"id": transfer.pk}, status_code=200, resource=transfer)
    partial_available = partial_receipts_available()
    if quantity is not None and not partial_available:
        raise InvalidTransition("Install support for partial stock receipts.")
    already_received = stock.ZERO
    if partial_available:
        already_received = transfer.receipt_parts.aggregate(
            total=Sum(F("movement__quantity") - F("movement__previous")),
        )["total"] or stock.ZERO
    if expected_received is not None and expected_received != already_received:
        raise InvalidTransition("The received quantity has changed. Refresh the transfer.")
    sent = transfer.dispatched
    material = StockMaterial.objects.select_for_update().get(pk=sent.material_id, business=business)
    allocation = get_object_or_404(StockLotAllocation, movement=sent, receipt=transfer.source_lot_id)
    outstanding = allocation.quantity - already_received
    accepted = outstanding if quantity is None else quantity
    if accepted <= stock.ZERO or accepted > outstanding:
        raise ValidationError({"quantity": "Confirm a positive quantity up to the quantity in transit."})
    stock.quantity_valid(material, accepted)
    last = StockMovement.objects.filter(material=material, branch=destination).order_by("-pk").first()
    previous = last.quantity if last else stock.ZERO
    balance = previous + accepted
    stock.quantity_valid(material, balance)
    movement = StockMovement.objects.create(material=material, branch=destination, actor=actor,
        kind=StockMovement.Kinds.TRANSFER_IN, previous=previous, quantity=balance, lot_tracking=True)
    source = transfer.source_lot
    StockReceiptDetails.objects.create(movement=movement, lot_code=source.lot_code, expires_on=source.expires_on,
                                      unit_cost=allocation.unit_cost, currency=allocation.currency)
    if accepted == outstanding:
        transfer.received = movement
        transfer.save(update_fields=["received"])
    else:
        StockTransferReceiptPart.objects.create(transfer=transfer, movement=movement)
    write_actor_audit_log(actor=actor, business=business, instance=transfer, action=AuditLog.Actions.UPDATE, metadata={
        "kind": "stock_transfer_received", "origin": sent.branch_id, "destination": destination.pk,
        "dispatch_movement": sent.pk, "receipt_movement": movement.pk, "quantity": str(accepted),
        "in_transit_quantity": str(outstanding - accepted),
    })
    return CRMCommandResult(data={"id": transfer.pk}, status_code=201, resource=transfer)
