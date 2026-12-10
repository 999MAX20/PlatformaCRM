"""Read-only estimate of releasable excess for a selected stock receipt."""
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


@transaction.atomic
def excess_stock(actor, business, branch, material_id, *, after=0, receipt=None, quantity=None):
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
    if receipt is not None:
        stock.quantity_valid(material, quantity)
        lot = next((item for item in lots if item.movement_id == receipt), None)
        if lot is None:
            raise ValidationError({"receipt": "stock_excess_lot_unavailable"})
        if quantity <= stock.ZERO or excess is None or quantity > min(excess, lot.remaining):
            raise ValidationError({"quantity": "stock_excess_quantity_unavailable"})
        known = lot.unit_cost is not None and bool(lot.currency)
        result["estimate"] = {
            "receipt": lot.movement_id, "quantity": str(quantity), "usable_after": str(balance - quantity),
            "unit_cost": format(lot.unit_cost, "f") if known else None,
            "value": format(quantity * lot.unit_cost, "f") if known else None,
            "currency": lot.currency if known else None,
        }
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
