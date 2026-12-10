"""Select usable received lots while the stock material row is locked."""
from decimal import Decimal

from django.db.models import Case, F, Q, Sum, Value, When
from django.db.models.functions import Coalesce
from rest_framework.exceptions import ValidationError

from .stock_models import LOT_STOCK_IN, StockLotAllocation, StockMovement, StockReceiptDetails, StockReturnSource


ZERO = Decimal("0.000")
FEFO_ORDER = (F("expires_on").asc(nulls_last=True), "movement_id")


def net_allocated_quantity(*, through_receipt=False):
    prefix = "allocations__" if through_receipt else ""
    quantity = F(f"{prefix}quantity")
    return Sum(Case(
        When(**{f"{prefix}movement__kind": StockMovement.Kinds.RETURN}, then=-quantity),
        default=quantity,
    ))


def return_origins(movements):
    selected = [row.pk for row in movements if row.kind == StockMovement.Kinds.RETURN]
    if not selected:
        return {}
    return dict(StockReturnSource.objects.filter(movement_id__in=selected).values_list("movement_id", "source__movement_id"))


def branch_lots(business, branch):
    return StockReceiptDetails.objects.filter(
        movement__material__business=business, movement__branch=branch,
        movement__kind__in=LOT_STOCK_IN, movement__lot_tracking=True,
    ).annotate(remaining=F("movement__quantity") - F("movement__previous") - Coalesce(
        net_allocated_quantity(through_receipt=True), Value(ZERO),
    ))


def branch_remaining_lots(business, branch):
    return branch_lots(business, branch).filter(remaining__gt=0)


def remaining_lots(material, branch):
    return branch_remaining_lots(material.business_id, branch).filter(movement__material=material)


def numbered_usable_lot(day, prefix=""):
    return (Q(**{f"{prefix}expires_on__isnull": True}) | Q(**{f"{prefix}expires_on__gte": day})) & (
        Q(**{f"{prefix}lot_code__isnull": False}) & ~Q(**{f"{prefix}lot_code": ""})
    )


def reconciled_lots(material, branch, balance):
    lots = list(remaining_lots(material, branch).order_by(*FEFO_ORDER))
    if lots and StockMovement.objects.filter(material=material, branch=branch,
            pk__gt=min(lot.movement_id for lot in lots), lot_tracking=False, quantity__lt=F("previous")).exists():
        raise ValidationError({"lines": "stock_lot_balance_review"})
    untracked = balance - sum((lot.remaining for lot in lots), ZERO)
    if untracked < ZERO:
        raise ValidationError({"lines": "stock_lot_balance_review"})
    return lots, untracked


def usable_stock(material, branch, day, needs_number):
    latest = StockMovement.objects.filter(material=material, branch=branch).order_by("-pk").values_list("quantity", "pk").first()
    balance, revision = latest if latest is not None else (ZERO, 0)
    lots, untracked = reconciled_lots(material, branch, balance)
    eligible = [lot for lot in lots if (lot.expires_on is None or lot.expires_on >= day)
                and (not needs_number or lot.lot_code)]
    usable = sum((lot.remaining for lot in eligible), ZERO if needs_number else untracked)
    return usable, eligible, revision


def plan_lot_allocations(movement, day, selected=(), *, requires_lot=False, confirmed_receipt=None):
    lots, untracked = reconciled_lots(movement.material, movement.branch, movement.previous)
    required = movement.previous - movement.quantity
    if movement.kind == StockMovement.Kinds.COUNT:
        return count_allocations(movement, lots, selected, required, untracked)
    if requires_lot:
        lot = next((lot for lot in lots if lot.movement_id == confirmed_receipt and lot.lot_code
                    and (lot.expires_on is None or lot.expires_on >= day)), None)
        if lot is None or required > lot.remaining:
            raise ValidationError({"lines": "stock_confirmed_lot_unavailable"})
        return [StockLotAllocation(movement=movement, receipt=lot, quantity=required,
                                   unit_cost=lot.unit_cost, currency=lot.currency)]
    allocations = []
    for lot in lots:
        if required == ZERO:
            break
        if lot.expires_on is not None and lot.expires_on < day:
            continue
        quantity = min(required, lot.remaining)
        allocations.append(StockLotAllocation(movement=movement, receipt=lot, quantity=quantity,
                                              unit_cost=lot.unit_cost, currency=lot.currency))
        required -= quantity
    if required > untracked:
        raise ValidationError({"lines": "stock_expired_insufficient"})
    if required:
        allocations.append(StockLotAllocation(movement=movement, quantity=required))
    return allocations


def count_allocations(movement, lots, selected, required, untracked):
    indexed = {lot.movement_id: lot for lot in lots}
    used = set()
    allocations = []
    for row in selected:
        identifier = row["receipt_id"]
        lot, quantity = indexed.get(identifier), row["quantity"]
        if lot is None or identifier in used or quantity > lot.remaining:
            raise ValidationError({"lines": "stock_invalid_lot_count"})
        used.add(identifier)
        allocations.append(StockLotAllocation(movement=movement, receipt=lot, quantity=quantity,
                                              unit_cost=lot.unit_cost, currency=lot.currency))
        required -= quantity
    if required < ZERO:
        raise ValidationError({"lines": "stock_invalid_lot_count"})
    if required > untracked:
        raise ValidationError({"lines": "stock_count_requires_lot"})
    return allocations
