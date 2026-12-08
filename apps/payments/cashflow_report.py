"""Cash movements from confirmed CRM events, with an explicit opening-balance gap."""
from collections import defaultdict
from datetime import timedelta
from decimal import Decimal

from django.db.models import F, Q

from .models import FinancialEvent, Payment
from .posted_facts import posted_facts_until


MAX_MOVEMENTS = 2000
ZERO = Decimal("0.00")


def _bucket_start(day, group_by):
    if group_by == "week":
        return day - timedelta(days=day.weekday())
    if group_by == "month":
        return day.replace(day=1)
    return day


def _sums():
    return {Payment.Kinds.RECEIPT: ZERO, Payment.Kinds.REFUND: ZERO}


def _money_summary(amounts):
    receipts, refunds = amounts[Payment.Kinds.RECEIPT], amounts[Payment.Kinds.REFUND]
    return {
        "receipts": format(receipts, ".2f"), "refunds": format(refunds, ".2f"),
        "net": format(receipts - refunds, ".2f"), "opening": None, "closing": None,
    }


def confirmed_cashflow(business, *, start, end, branch, method, group_by):
    scope = posted_facts_until(business, end).filter(
        kind__in=(FinancialEvent.Kinds.RECEIPT, FinancialEvent.Kinds.REFUND),
        payment__business=business, payment__client__business=business, payment__source="manual",
        payment__kind=F("kind"), payment__currency="KZT", posting_day__gte=start,
    ).filter(Q(branch__business=business) | Q(branch__isnull=True))
    if branch == "unassigned":
        scope = scope.filter(branch__isnull=True)
    elif branch is not None:
        scope = scope.filter(branch_id=branch)
    if method is not None:
        scope = scope.filter(payment__method=method)
    facts = list(scope.order_by("posting_day", "id").values_list(
        "id", "payment_id", "kind", "amount", "branch_id", "payment__method",
        "effective_date", "posting_day", "payment__client_id",
    )[:MAX_MOVEMENTS + 1])
    if len(facts) > MAX_MOVEMENTS:
        return {"state": "too_many", "limit": MAX_MOVEMENTS}
    total, buckets, rows = _sums(), defaultdict(_sums), []
    for fact, payment, kind, amount, location, channel, source_day, posting_day, client in facts:
        bucket = _bucket_start(posting_day, group_by)
        total[kind] += amount
        buckets[bucket][kind] += amount
        rows.append({
            "id": fact, "payment": payment, "kind": kind, "amount": format(amount, ".2f"), "branch": location,
            "method": channel, "source_date": source_day.isoformat(), "posting_date": posting_day.isoformat(),
            "group": bucket.isoformat(), "client": client,
        })
    return {
        "state": "ready", "coverage": "confirmed_crm_movements", "totals": _money_summary(total),
        "groups": [{"date": day.isoformat(), **_money_summary(amounts)} for day, amounts in buckets.items()],
        "rows": rows,
    }
