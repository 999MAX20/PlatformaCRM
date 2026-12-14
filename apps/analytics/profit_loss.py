from datetime import date, timedelta
from decimal import Decimal

from django.db.models import Count, Q, Sum

from apps.payments.journal_report import posted_journal_facts

from .finance_overview import material_cost_metric
from .manual_finance import ACCRUAL_KINDS, ACCRUAL_REDUCTIONS


UNKNOWN_LINES = ("discounts", "direct_costs", "gross_result", "operating_costs", "operating_result", "tax", "net_result")
ZERO = Decimal("0.00")


def _line(amount=None, *, count=0, state=None):
    return {"amount": None if amount is None else format(amount, ".2f"), "count": count,
            "state": state or ("partial" if count else "empty"), "unknown": None}


def _report_lines(business, start, end, branch, show_materials):
    accruals = posted_journal_facts(business, start=start, end=end, branch=branch)
    recognized = Q(kind__in=ACCRUAL_KINDS)
    reversed_charge = Q(kind__in=ACCRUAL_REDUCTIONS)
    totals = accruals.filter(recognized | reversed_charge).aggregate(
        charges=Sum("amount", filter=recognized), reversals=Sum("amount", filter=reversed_charge),
        charge_count=Count("pk", filter=recognized), reversal_count=Count("pk", filter=reversed_charge),
    )
    count = totals["charge_count"] + totals["reversal_count"]
    recognized_net = (totals["charges"] or ZERO) - (totals["reversals"] or ZERO) if count else None
    return {
        "charges": _line(totals["charges"], count=totals["charge_count"]),
        "reversals": _line(totals["reversals"], count=totals["reversal_count"]),
        "recognized_net": _line(recognized_net, count=count),
        "material_costs": material_cost_metric(business, start, end, branch, show_materials),
        **{name: _line(count=None, state="unknown") for name in UNKNOWN_LINES},
    }


def accrual_profit_loss(business, *, start, end, branch, show_materials, compare, comparison=None):
    def period(first, last):
        return {"start": first.isoformat(), "end": last.isoformat(),
                "lines": _report_lines(business, first, last, branch, show_materials)}

    previous = None
    prior_ordinal = start.toordinal() - (end - start).days - 1
    if comparison is not None:
        previous = period(*comparison)
    elif compare and prior_ordinal >= date(2, 1, 1).toordinal():
        previous = period(date.fromordinal(prior_ordinal), start - timedelta(days=1))
    return {"current": period(start, end), "previous": previous}
