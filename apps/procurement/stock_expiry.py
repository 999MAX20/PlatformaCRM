"""Read the expiry of traceable inventory received by a branch."""
from datetime import timedelta
from decimal import Decimal
from zoneinfo import ZoneInfo

from django.db.models import Case, CharField, Count, DecimalField, ExpressionWrapper, F, Q, Sum, Value, When
from django.utils import timezone

from apps.businesses.access import Actions

from . import stock
from .stock_lots import branch_remaining_lots


EXPIRY_WINDOWS = (1, 7, 14, 30, 60, 90)
EXPIRY_STATES = ("expired", "expiring", "later", "unknown")


def expiry_report(actor, business, branch, *, window, state, after):
    stock.assert_catalog(actor, business, Actions.VIEW)
    can_see_cost = stock.receipt_cost_visible(actor, business)
    today = timezone.localdate(timezone=ZoneInfo(business.timezone))
    cutoff = today + timedelta(days=window)
    conditions = {
        "expired": Q(expires_on__lt=today),
        "expiring": Q(expires_on__range=(today, cutoff)),
        "later": Q(expires_on__gt=cutoff),
        "unknown": Q(expires_on__isnull=True),
    }
    rows = branch_remaining_lots(business, branch)
    conditions_count = {name: Count("pk", filter=condition) for name, condition in conditions.items()}
    risk = conditions["expired"] | conditions["expiring"]
    fields = {}
    if can_see_cost:
        fields = {
            "priced_risk_lots": Count("pk", filter=risk & Q(unit_cost__isnull=False)),
            "known_risk_cost": Sum(ExpressionWrapper(F("remaining") * F("unit_cost"),
                output_field=DecimalField(max_digits=30, decimal_places=7)), filter=risk),
        }
    totals = rows.aggregate(**conditions_count, **fields)
    if can_see_cost and totals["known_risk_cost"] is not None:
        totals["known_risk_cost"] = str(totals["known_risk_cost"].quantize(Decimal("0.01")))
    selected = rows.filter(conditions[state]) if state else rows
    ordered = selected.filter(pk__gt=after).annotate(expiry_state=Case(
        *(When(condition, then=Value(name)) for name, condition in conditions.items()),
        output_field=CharField(),
    )).select_related("movement__material").order_by("pk")
    if not can_see_cost:
        ordered = ordered.defer("unit_cost", "currency")

    def render(lot):
        material = lot.movement.material
        row = {"receipt_id": lot.movement_id, "material": material.name, "sku": material.sku,
               "unit": material.unit, "lot_code": lot.lot_code, "expires_on": lot.expires_on,
               "state": lot.expiry_state, "quantity": str(lot.remaining)}
        if can_see_cost:
            row["unit_cost"] = str(lot.unit_cost) if lot.unit_cost is not None else None
        return row

    return stock.page(ordered, render) | {"today": today, "cutoff": cutoff, "totals": totals,
                                        "currency": "KZT" if can_see_cost else None}
