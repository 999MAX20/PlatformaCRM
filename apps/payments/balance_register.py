"""Known balances by visit or original plan receipt, without reconstructing history."""
from collections import defaultdict
from dataclasses import dataclass
from decimal import Decimal

from django.db.models import Case, F, Q, When

from apps.analytics.manual_finance import ACCRUAL_KINDS, ACCRUAL_REVERSAL
from apps.scheduling.models import Appointment

from .models import FinancialEvent, Payment, PlanAllocation, PlanCreditTransfer, PlanRemainderDecision
from .posted_facts import posted_facts_until, snapshot_cutoff


Kinds = FinancialEvent.Kinds
ZERO = Decimal("0.00")
SCAN_LIMIT = 5000
UNASSIGNED = "unassigned"
ADVANCE_STATES = ("available", "zero", "unverified")


@dataclass
class Balance:
    reference: int
    branch: int | None
    day: str
    source_fact: int
    original_day: str
    principal: Decimal = ZERO
    applied: Decimal = ZERO
    reversed: Decimal = ZERO


def _event_rows(query):
    """Read only the immutable source references and money fields used below."""
    return query.order_by("posting_day", "pk").values_list(
        "id", "kind", "amount", "branch_id", "posting_day",
        "payment_id", "payment__original_id", "payment__appointment_id", "payment__plan_id",
        "allocation__receipt_id", "allocation__appointment_id", "visit", "effective_date",
    )[:SCAN_LIMIT + 1]


def _find_scope(filters, branch):
    return filters is None or (branch is None and filters == UNASSIGNED) or branch == filters


def _display(row, client, *, balance, issue):
    return {
        "id": row.reference, "client": client[0], "client_name": client[1],
        "branch": row.branch, "source_fact": row.source_fact,
        "posting_date": row.day, "source_date": row.original_day,
        "principal": format(row.principal, ".2f"), "applied": format(row.applied, ".2f"),
        "reversed": format(row.reversed, ".2f"),
        "balance": format(balance, ".2f") if issue is None else None, "issue": issue,
    }


def _debt_rows(events, business, cutoff, branch):
    charges = {}
    manual = defaultdict(lambda: ZERO)
    allocations = defaultdict(lambda: ZERO)
    reversals = defaultdict(lambda: ZERO)
    for pk, kind, amount, location, day, _, _, payment_visit, payment_plan, _, allocated_visit, visit, original_day in events:
        if kind in ACCRUAL_KINDS:
            row = charges.setdefault(visit, (Balance(visit, location, day.isoformat(), pk, original_day.isoformat()), kind))[0]
            row.principal += amount
        elif kind == ACCRUAL_REVERSAL:
            reversals[visit] += amount
        elif kind in (Kinds.ALLOCATION, Kinds.ALLOCATION_REVERSED):
            allocations[allocated_visit] += amount if kind == Kinds.ALLOCATION else -amount
        elif payment_visit is not None and payment_plan is None:
            manual[payment_visit] += amount if kind == Kinds.RECEIPT else -amount

    visits = Appointment.objects.filter(business=business, client__business=business, pk__in=charges)
    people = {pk: (client, name) for pk, client, name in visits.values_list("pk", "client_id", "client__full_name")}
    missing_cash = set(Payment.objects.filter(business=business, appointment_id__in=people, plan__isnull=True,
        created_at__lt=cutoff, occurred_at__lt=cutoff).exclude(financialevent__business=business,
        financialevent__currency="KZT").values_list("appointment_id", flat=True).distinct())
    missing_allocations = set(PlanAllocation.objects.filter(appointment_id__in=people, terms__plan__business=business,
        receipt__business=business, created_at__lt=cutoff).exclude(financialevent__business=business,
        financialevent__currency="KZT").values_list("appointment_id", flat=True).distinct())
    result = []
    for visit, (row, kind) in charges.items():
        if visit not in people or not _find_scope(branch, row.branch):
            continue
        is_plan = kind == Kinds.PLAN_CHARGE
        row.reversed = reversals[visit]
        row.applied = allocations[visit] if is_plan else manual[visit]
        incomplete = visit in (missing_allocations if is_plan else missing_cash)
        amount = row.principal - row.reversed - row.applied
        if incomplete or amount > ZERO:
            result.append(_display(row, people[visit], balance=amount,
                                   issue="missing_source" if incomplete else None))
    return result


def _advance_rows(events, business, cutoff, branch):
    advances = {}
    refunded, allocated = defaultdict(lambda: ZERO), defaultdict(lambda: ZERO)
    for pk, kind, amount, location, day, receipt, original, _, plan, allocation_receipt, _, _, original_day in events:
        if kind == Kinds.RECEIPT and plan is not None and _find_scope(branch, location):
            advances[receipt] = Balance(receipt, location, day.isoformat(), pk, original_day.isoformat(), principal=amount)
        elif kind == Kinds.REFUND:
            refunded[original] += amount
        elif kind in (Kinds.ALLOCATION, Kinds.ALLOCATION_REVERSED):
            allocated[allocation_receipt] += amount if kind == Kinds.ALLOCATION else -amount

    receipts = Payment.objects.filter(business=business, client__business=business, plan__business=business,
                                      pk__in=advances)
    people = {pk: (client, name) for pk, client, name in receipts.values_list("pk", "client_id", "client__full_name")}
    missing_refunds = set(Payment.objects.filter(business=business, original_id__in=people,
        created_at__lt=cutoff, occurred_at__lt=cutoff).exclude(financialevent__business=business,
        financialevent__currency="KZT").values_list("original_id", flat=True).distinct())
    missing_allocations = set(PlanAllocation.objects.filter(receipt_id__in=people, terms__plan__business=business,
        appointment__business=business, created_at__lt=cutoff).exclude(financialevent__business=business,
        financialevent__currency="KZT").values_list("receipt_id", flat=True).distinct())
    special = set(PlanCreditTransfer.objects.filter(receipt_id__in=people,
        source_plan__business=business, target_plan__business=business,
        created_at__lt=cutoff).values_list("receipt_id", flat=True))
    special.update(PlanRemainderDecision.objects.filter(receipt_id__in=people, plan__business=business,
        created_at__lt=cutoff, choice__in=("retain", "reuse")).values_list("receipt_id", flat=True))
    result = []
    for receipt, row in advances.items():
        if receipt not in people:
            continue
        row.applied, row.reversed = allocated[receipt], refunded[receipt]
        amount = row.principal - row.applied - row.reversed
        issue = None
        if receipt in missing_refunds or receipt in missing_allocations:
            issue = "missing_source"
        elif receipt in special or amount < ZERO:
            issue = "review_required"
        result.append(_display(row, people[receipt], balance=amount, issue=issue))
    return result


def confirmed_balances(business, *, day, branch, register, client=None, plan=None):
    query = posted_facts_until(business, day).filter(
        Q(branch__business=business) | Q(branch__isnull=True),
    ).annotate(visit=Case(
        When(kind=Kinds.CHARGE, then=F("calculation__appointment_id")),
        When(kind=Kinds.BOOKED_CHARGE, then=F("booking_basis__appointment_id")),
        When(kind=Kinds.PLAN_CHARGE, then=F("encounter_version__encounter__appointment_id")),
        When(kind=ACCRUAL_REVERSAL, then=F("reverses_charge__encounter_version__encounter__appointment_id")),
    ))
    if register == "advances":
        query = query.filter(kind__in=(Kinds.RECEIPT, Kinds.REFUND, Kinds.ALLOCATION, Kinds.ALLOCATION_REVERSED))
        if client is not None or plan is not None:
            receipts = Payment.objects.filter(
                business=business, kind=Payment.Kinds.RECEIPT, client__business=business, plan__business=business,
            )
            if client is not None:
                receipts = receipts.filter(client_id=client)
            if plan is not None:
                receipts = receipts.filter(plan_id=plan)
            query = query.filter(Q(payment__in=receipts) | Q(payment__original__in=receipts)
                                 | Q(allocation__receipt__in=receipts))
    elif client is not None:
        visits = Appointment.objects.filter(business=business, client_id=client)
        query = query.filter(Q(visit__in=visits) | Q(payment__appointment__in=visits)
                             | Q(allocation__appointment__in=visits))
    facts = list(_event_rows(query))
    if len(facts) > SCAN_LIMIT:
        return {"state": "too_many", "limit": SCAN_LIMIT}
    cutoff = snapshot_cutoff(business, day)
    render = _advance_rows if register == "advances" else _debt_rows
    rows = sorted(render(facts, business, cutoff, branch), key=lambda row: (row["posting_date"], row["id"]), reverse=True)
    return {"state": "ready", "coverage": "known_posted_facts", "rows": rows} | balance_totals(rows)


def balance_totals(rows):
    known = [Decimal(row["balance"]) for row in rows if row["balance"] is not None]
    return {"total": format(sum(known, ZERO), ".2f") if known else None,
            "unknown_count": len(rows) - len(known)}


def advance_state(row):
    amount = row["balance"]
    if amount is None:
        return "unverified"
    return "available" if Decimal(amount) > ZERO else "zero"
