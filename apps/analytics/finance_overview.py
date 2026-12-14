"""Financial overview using the same confirmed facts as its source registers."""
from collections import Counter
from decimal import Decimal

from django.db.models import Count, Q, Sum

from apps.payments.balance_register import confirmed_balances
from apps.payments.cashflow_report import confirmed_cashflow
from apps.payments.posted_facts import posted_facts_until
from apps.procurement.visit_cost_report import material_visit_costs
from .manual_finance import ACCRUAL_KINDS, ACCRUAL_REDUCTIONS


def _metric(amount=None, *, count=0, unknown=0, state=None):
    return {
        "amount": amount,
        "state": state or ("partial" if count else "empty"),
        "count": count,
        "unknown": unknown,
    }


def _posted_accrual_amount(business, start, end, branch):
    facts = posted_facts_until(business, end).filter(
        posting_day__gte=start, kind__in=(*ACCRUAL_KINDS, *ACCRUAL_REDUCTIONS),
    ).filter(Q(branch__business=business) | Q(branch__isnull=True))
    if branch is not None:
        facts = facts.filter(branch_id=branch)
    totals = facts.aggregate(
        count=Count("pk"),
        plus=Sum("amount", filter=Q(kind__in=ACCRUAL_KINDS)),
        minus=Sum("amount", filter=Q(kind__in=ACCRUAL_REDUCTIONS)),
    )
    if not totals["count"]:
        return _metric()
    zero = Decimal("0.00")
    amount = (totals["plus"] or zero) - (totals["minus"] or zero)
    return _metric(format(amount, ".2f"), count=totals["count"])


def _balance_metric(business, end, branch, register):
    balance = confirmed_balances(business, day=end, branch=branch, register=register)
    if balance["state"] != "ready":
        return _metric(state="too_many", count=None, unknown=None)
    return _metric(balance["total"], count=len(balance["rows"]), unknown=balance["unknown_count"])


def material_cost_metric(business, start, end, branch, allowed):
    if not allowed:
        return _metric(state="access_limited", count=None, unknown=None)
    material = material_visit_costs(business, start=start, end=end, branch=branch, visit=None, status=None)
    if material["state"] != "ready":
        return _metric(state="too_many", count=None, unknown=None)
    return _metric(material["known_cost"], count=len({row["visit"] for row in material["rows"]}),
                   unknown=material["incomplete_visits"])


def financial_overview(business, *, start, end, branch, show_material_cost):
    cash = confirmed_cashflow(business, start=start, end=end, branch=branch, method=None, group_by="month")
    metrics = {}
    counts = Counter(row["kind"] for row in cash.get("rows", []))
    for key, count in (("receipts", counts["receipt"]), ("refunds", counts["refund"]), ("net", counts.total())):
        if cash["state"] != "ready":
            metrics[key] = _metric(state="too_many", count=None, unknown=None)
        else:
            metrics[key] = _metric(cash["totals"][key] if count else None, count=count)
    metrics.update({
        "accruals": _posted_accrual_amount(business, start, end, branch),
        "receivables": _balance_metric(business, end, branch, "receivables"),
        "advances": _balance_metric(business, end, branch, "advances"),
        "material_costs": material_cost_metric(business, start, end, branch, show_material_cost),
        "margin": _metric(state="unavailable", count=None, unknown=None),
    })
    return {"metrics": metrics, "cash_groups": cash.get("groups", [])}
