"""Compare one physically counted cash shift with the posted cashflow journal."""
from zoneinfo import ZoneInfo

from django.shortcuts import get_object_or_404

from apps.analytics.manual_finance import business_period
from .cash_models import CashShift
from .cash_shifts import register_data, shifts_for
from .cashflow_report import MAX_MOVEMENTS, ZERO, posted_cash_movements
from .models import Payment
from .selectors import payment_at_branch


SHIFT_LIMIT = 50


def check_closed_cash_shifts(*, actor, business, start, end, branch, shift_id):
    since, until = business_period(business, start, end)
    shifts = shifts_for(actor, business).filter(
        state=CashShift.States.CLOSED, opened_at__gte=since, closed_at__lt=until,
    )
    if branch is not None:
        shifts = shifts.filter(register__branch_id=branch)
    if shift_id is None:
        latest = list(shifts.order_by("-closed_at", "-pk")[:SHIFT_LIMIT + 1])
        return {
            "shifts": [_shift_info(shift) for shift in latest[:SHIFT_LIMIT]],
            "more": len(latest) > SHIFT_LIMIT,
        }
    shift = get_object_or_404(shifts, pk=shift_id)
    return _shift_info(shift) | _check_shift(business, shift, start, end)


def _shift_info(shift):
    return {
        "id": shift.pk, "register": register_data(shift.register), "currency": "KZT",
        "opened_at": shift.opened_at, "counted_at": shift.counted_at, "closed_at": shift.closed_at,
    }


def _check_shift(business, shift, start, end):
    result = {
        "state": "incomplete", "opening": format(shift.opening_amount, ".2f"),
        "counted": format(shift.counted_amount, ".2f"),
        "receipts": None, "refunds": None, "net": None, "closing": None, "difference": None,
    }
    linked = list(shift.payment_links.order_by("payment_id").values_list(
        "payment_id", "payment__kind", "payment__amount", "payment__occurred_at",
    )[:MAX_MOVEMENTS + 1])
    if len(linked) > MAX_MOVEMENTS:
        return result
    counted_day = shift.counted_at.astimezone(ZoneInfo(business.timezone)).date()
    posted = list(posted_cash_movements(
        business, start=start, end=end, branch=shift.register.branch_id, method=Payment.Methods.CASH,
    ).filter(
        payment_at_branch(business, shift.register.branch_id, prefix="payment__"), payment__cash_shift_link__shift=shift,
        occurred_at__gte=shift.opened_at.replace(second=0, microsecond=0), occurred_at__lte=shift.counted_at,
        recorded_at__lte=shift.counted_at, posting_day__lte=counted_day,
    ).exclude(late_posting__created_at__gt=shift.counted_at).order_by("payment_id").values_list(
        "payment_id", "kind", "amount", "occurred_at",
    ))
    if posted != linked:
        return result

    receipts = sum((amount for _, kind, amount, _ in posted if kind == Payment.Kinds.RECEIPT), ZERO)
    refunds = sum((amount for _, kind, amount, _ in posted if kind == Payment.Kinds.REFUND), ZERO)
    net = receipts - refunds
    closing = shift.opening_amount + net
    if closing != shift.expected_amount:
        return result
    difference = shift.counted_amount - closing
    return result | {
        "state": "difference" if difference else "balanced", "receipts": format(receipts, ".2f"),
        "refunds": format(refunds, ".2f"), "net": format(net, ".2f"),
        "closing": format(closing, ".2f"), "difference": format(difference, ".2f"),
    }
