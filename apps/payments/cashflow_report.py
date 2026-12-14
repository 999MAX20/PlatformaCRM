"""Cash movements from confirmed CRM events, with an explicit opening-balance gap."""
from collections import defaultdict
from datetime import timedelta
from decimal import Decimal

from django.db.models import Case, F, Q, Value, When

from apps.scheduling.models import Resource
from .models import FinancialEvent, Payment
from .posted_facts import posted_facts_until


MAX_MOVEMENTS = 2000
ZERO = Decimal("0.00")
CONFIRMED_COVERAGE = "confirmed_crm_movements"
EXPENSE = FinancialEvent.Kinds.EXPENSE


def _bucket_start(day, group_by):
    if group_by == "week":
        return day - timedelta(days=day.weekday())
    if group_by == "month":
        return day.replace(day=1)
    return day


def _sums():
    return {Payment.Kinds.RECEIPT: ZERO, Payment.Kinds.REFUND: ZERO, EXPENSE: ZERO}


def cashflow_totals(receipts, refunds, expenses=ZERO):
    return {
        "receipts": format(receipts, ".2f"), "refunds": format(refunds, ".2f"),
        "net": format(receipts - refunds - expenses, ".2f"), "opening": None, "closing": None,
    } | ({"expenses": format(expenses, ".2f")} if expenses else {})


def confirmed_cashflow(business, *, start, end, branch, method, group_by,
                       doctor_id=None, registrar_id=None, show_registrar=False, include_people=False, include_details=False):
    selection, people = confirmed_cashflow_facts(business, start=start, end=end, branch=branch, method=method,
        doctor_id=doctor_id, registrar_id=registrar_id, show_registrar=show_registrar,
        include_people=include_people, include_details=include_details)
    facts = list(selection[:MAX_MOVEMENTS + 1])
    if len(facts) > MAX_MOVEMENTS:
        return people | {"state": "too_many", "limit": MAX_MOVEMENTS}
    total, buckets, rows = _sums(), defaultdict(_sums), []
    for fact in facts:
        kind, amount = fact[2:4]
        bucket, row = cashflow_row(fact, group_by=group_by, include_details=include_details,
                                   show_registrar=show_registrar)
        total[kind] += amount
        buckets[bucket][kind] += amount
        rows.append(row)
    return people | {
        "state": "ready", "coverage": CONFIRMED_COVERAGE,
        "totals": cashflow_totals(total[Payment.Kinds.RECEIPT], total[Payment.Kinds.REFUND], total[EXPENSE]),
        "groups": [{"date": day.isoformat(), **cashflow_totals(amounts[Payment.Kinds.RECEIPT], amounts[Payment.Kinds.REFUND], amounts[EXPENSE])}
                   for day, amounts in buckets.items()],
        "rows": rows,
    }


def posted_cash_movements(business, *, start, end, branch, method):
    payments = Q(kind__in=(FinancialEvent.Kinds.RECEIPT, FinancialEvent.Kinds.REFUND), payment__business=business,
                 payment__client__business=business, payment__source="manual", payment__kind=F("kind"), payment__currency="KZT")
    expenses = Q(kind=EXPENSE, expense__business=business, expense__branch_id=F("branch_id"), expense__posted_shift__isnull=False)
    scope = posted_facts_until(business, end).filter(
        payments | expenses, Q(branch__business=business) | Q(branch__isnull=True), posting_day__gte=start,
    ).annotate(channel=Case(When(kind=EXPENSE, then=Value(Payment.Methods.CASH)), default=F("payment__method")))
    if branch == "unassigned":
        scope = scope.filter(branch__isnull=True)
    elif branch is not None:
        scope = scope.filter(branch_id=branch)
    if method is not None:
        scope = scope.filter(channel=method)
    return scope


def confirmed_cashflow_facts(business, *, start, end, branch, method, doctor_id, registrar_id,
                             show_registrar, include_details, include_people=False):
    scope = posted_cash_movements(business, start=start, end=end, branch=branch, method=method)
    if include_details:
        appointment = Q(payment__appointment__business=business, payment__appointment__client_id=F("payment__client_id"),
                        payment__appointment__resource__business=business,
                        payment__appointment__resource__resource_type=Resource.ResourceTypes.STAFF)
        scope = scope.annotate(
            doctor=Case(When(appointment, then=F("payment__appointment__resource_id"))),
            doctor_name=Case(When(appointment, then=F("payment__appointment__resource__name"))),
        )
    people = {}
    if include_people:
        people["doctors"] = _people(scope, "doctor", "doctor_name")
        if show_registrar:
            people["registrars"] = _people(scope, "payment__created_by_id", "payment__created_by__full_name")
    if doctor_id is not None:
        scope = scope.filter(doctor=doctor_id)
    if registrar_id is not None:
        scope = scope.filter(payment__created_by_id=registrar_id)
    doctor_fields = ("doctor", "doctor_name") if include_details else ()
    registrar_fields = ("payment__created_by_id", "payment__created_by__full_name") if show_registrar else ()
    return scope.order_by("posting_day", "id").values_list(
        "id", "payment_id", "kind", "amount", "branch_id", "channel",
        "effective_date", "posting_day", "payment__client_id", "expense_id", "expense__posted_shift_id", *doctor_fields, *registrar_fields,
    ), people


def cashflow_row(fact, *, group_by, include_details, show_registrar):
    event, payment, kind, amount, location, channel, source_day, posting_day, client, expense, expense_shift, *details = fact
    bucket = _bucket_start(posting_day, group_by)
    row = {
        "id": event, "payment": payment, "kind": kind, "amount": format(amount, ".2f"), "branch": location,
        "method": channel, "source_date": source_day.isoformat(), "posting_date": posting_day.isoformat(),
        "group": bucket.isoformat(), "client": client,
    }
    if expense is not None:
        row.update(expense=expense, expense_shift=expense_shift)
    if include_details:
        doctor, doctor_name, *registrar = details
        row.update({"doctor_id": doctor, "doctor_name": doctor_name, "fiscal_status": "unknown"})
        if show_registrar:
            row.update(zip(("registrar_id", "registrar_name"), registrar, strict=True))
    return bucket, row


def _people(scope, identifier, name):
    return [{"id": pk, "name": label} for pk, label in scope.exclude(**{f"{identifier}__isnull": True})
            .order_by(name, identifier).values_list(identifier, name).distinct()[:MAX_MOVEMENTS]]
