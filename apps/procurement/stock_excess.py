"""Read-only estimate of releasable excess from selected stock receipts."""
from zoneinfo import ZoneInfo

from django.db import transaction
from django.shortcuts import get_object_or_404
from django.utils import timezone
from rest_framework.exceptions import PermissionDenied, ValidationError

from apps.branches.access import assert_branch_access
from apps.businesses.access import Actions

from . import stock
from .stock_lots import usable_stock
from .stock_models import StockMaterial, StockMaterialBranchLimits


def _estimate_lines(material, lots, excess, selections):
    indexed = {lot.movement_id: lot for lot in lots}
    estimates = []
    seen = set()
    for selection in selections:
        receipt, quantity = selection["receipt"], selection["quantity"]
        stock.quantity_valid(material, quantity)
        if receipt in seen:
            raise ValidationError({"receipt": "stock_excess_duplicate_lot"})
        seen.add(receipt)
        lot = indexed.get(receipt)
        if lot is None:
            raise ValidationError({"receipt": "stock_excess_lot_unavailable"})
        if quantity <= stock.ZERO or excess is None or quantity > lot.remaining:
            raise ValidationError({"quantity": "stock_excess_quantity_unavailable"})
        cost = lot.unit_cost if lot.currency else None
        estimates.append({"receipt": receipt, "quantity": quantity, "unit_cost": cost,
                          "value": quantity * cost if cost is not None else None,
                          "currency": lot.currency if cost is not None else None})
    quantity = sum((line["quantity"] for line in estimates), stock.ZERO)
    if excess is None or quantity > excess:
        raise ValidationError({"quantity": "stock_excess_quantity_unavailable"})
    return estimates, quantity


def _amount(value):
    return format(value, "f") if value is not None else None


def _serialize_line(line):
    return line | {field: _amount(line[field]) for field in ("quantity", "unit_cost", "value")}


def _batch_estimate(lines, quantity, usable_after):
    currencies = {line["currency"] for line in lines if line["currency"] is not None}
    currency = next(iter(currencies)) if len(currencies) == 1 else None
    known_value = sum((line["value"] for line in lines if line["value"] is not None), stock.ZERO) if currency else None
    unpriced = sum((line["quantity"] for line in lines if line["value"] is None), stock.ZERO)
    return {"quantity": _amount(quantity), "usable_after": _amount(usable_after), "unpriced_quantity": _amount(unpriced),
            "value": _amount(known_value) if unpriced == stock.ZERO else None, "known_value": _amount(known_value),
            "currency": currency, "lines": [_serialize_line(line) for line in lines]}


@transaction.atomic
def excess_stock(actor, business, branch, material_id, *, after=0, receipt=None, quantity=None, selections=None):
    stock.assert_catalog(actor, business, Actions.VIEW)
    assert_branch_access(actor, business, branch, active=True)
    stock.assert_internal_authority(business)
    if not stock.receipt_cost_visible(actor, business):
        raise PermissionDenied("Access to stock prices is required.")

    # Read one current balance, set of lot allocations and branch limit.
    material = get_object_or_404(StockMaterial.objects.select_for_update(), business=business, pk=material_id)
    maximum = None
    if stock.branch_limits_available():
        maximum = StockMaterialBranchLimits.objects.filter(material=material, branch=branch).values_list(
            "maximum", flat=True,
        ).first()
    day = timezone.localdate(timezone=ZoneInfo(business.timezone))
    needs_number = stock.lot_requirements_available() and hasattr(material, "lot_requirement")
    balance, lots, _ = usable_stock(material, branch, day, needs_number)
    excess = max(balance - maximum, stock.ZERO) if maximum is not None else None
    result = {
        "usable_quantity": str(balance), "maximum": str(maximum) if maximum is not None else None,
        "excess_quantity": str(excess) if excess is not None else None, "items": [], "next": None, "estimate": None,
    }
    if selections is not None:
        lines, total = _estimate_lines(material, lots, excess, selections)
        result["batch_estimate"] = _batch_estimate(lines, total, balance - total)
    elif receipt is not None:
        lines, total = _estimate_lines(material, lots, excess, [{"receipt": receipt, "quantity": quantity}])
        result["estimate"] = _serialize_line(lines[0]) | {"usable_after": str(balance - total)}
    if excess:
        candidates = sorted((lot for lot in lots if lot.movement_id > after), key=lambda lot: lot.movement_id)[:51]
        result["items"] = [
            {"receipt": lot.movement_id, "lot_code": lot.lot_code, "expires_on": lot.expires_on,
             "quantity": str(lot.remaining), "maximum_release": str(min(excess, lot.remaining))}
            for lot in candidates[:50]
        ]
        if len(candidates) > 50:
            result["next"] = candidates[49].movement_id
    return result
