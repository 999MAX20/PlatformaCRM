"""Known balances by visit or original advance receipt, without reconstructing history."""
from collections import defaultdict
from dataclasses import dataclass
from datetime import timedelta
from decimal import Decimal

from django.db.models import Case, F, Q, When

from apps.analytics.manual_finance import ACCRUAL_KINDS, ACCRUAL_REDUCTIONS, ACCRUAL_REVERSAL
from apps.scheduling.models import Appointment

from .models import FinancialEvent, Payment, PaymentRemainderReview, PlanAllocation, PlanCreditTransfer, PlanRemainderDecision
from .posted_facts import posted_facts_until, snapshot_cutoff


Kinds = FinancialEvent.Kinds
ZERO = Decimal("0.00")
SCAN_LIMIT = 5000
UNASSIGNED = "unassigned"
ADVANCE_STATES = ("available", "zero", "unverified")
ADVANCE_PERIOD_FIELDS = ("opening", "received", "allocated", "refunded", "closing")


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
        elif kind in ACCRUAL_REDUCTIONS:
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
    missing_allocations = set(PlanAllocation.objects.filter(
        Q(terms__plan__business=business) | Q(terms__isnull=True), appointment_id__in=people,
        receipt__business=business, created_at__lt=cutoff).exclude(financialevent__business=business,
        financialevent__currency="KZT").values_list("appointment_id", flat=True).distinct())
    result = []
    for visit, (row, kind) in charges.items():
        if visit not in people or not _find_scope(branch, row.branch):
            continue
        is_plan = kind == Kinds.PLAN_CHARGE
        row.reversed = reversals[visit]
        row.applied = allocations[visit] + (ZERO if is_plan else manual[visit])
        incomplete = visit in missing_allocations or (not is_plan and visit in missing_cash)
        amount = row.principal - row.reversed - row.applied
        if incomplete or amount > ZERO:
            result.append(_display(row, people[visit], balance=amount,
                                   issue="missing_source" if incomplete else None))
    return result


def _advance_rows(events, business, cutoff, branch):
    advances = {}
    refunded, allocated = defaultdict(lambda: ZERO), defaultdict(lambda: ZERO)
    for pk, kind, amount, location, day, receipt, original, _, _, allocation_receipt, _, _, original_day in events:
        if kind == Kinds.RECEIPT and _find_scope(branch, location):
            advances[receipt] = Balance(receipt, location, day.isoformat(), pk, original_day.isoformat(), principal=amount)
        elif kind == Kinds.REFUND:
            refunded[original] += amount
        elif kind in (Kinds.ALLOCATION, Kinds.ALLOCATION_REVERSED):
            allocated[allocation_receipt] += amount if kind == Kinds.ALLOCATION else -amount

    receipts = _advance_receipts(business).filter(pk__in=advances)
    people = {pk: (client, name) for pk, client, name in receipts.values_list("pk", "client_id", "client__full_name")}
    pending_reviews = set(PaymentRemainderReview.objects.filter(receipt_id__in=people).filter(
        Q(accepted_at__isnull=True) | Q(accepted_at__gte=cutoff)).values_list("receipt_id", flat=True))
    missing_refunds = set(Payment.objects.filter(business=business, original_id__in=people,
        created_at__lt=cutoff, occurred_at__lt=cutoff).exclude(financialevent__business=business,
        financialevent__currency="KZT").values_list("original_id", flat=True).distinct())
    missing_allocations = set(PlanAllocation.objects.filter(
        Q(terms__plan__business=business) | Q(terms__isnull=True), receipt_id__in=people,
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
        pending = not issue and receipt in pending_reviews and amount > ZERO
        rendered = _display(row, people[receipt], balance=amount, issue="pending_review" if pending else issue)
        if pending:
            rendered["pending_amount"] = format(amount, ".2f")
        result.append(rendered)
    return result


def _balance_facts(business, day):
    return posted_facts_until(business, day).filter(Q(branch__business=business) | Q(branch__isnull=True))


def _advance_receipts(business):
    return Payment.objects.filter(business=business, kind=Payment.Kinds.RECEIPT, client__business=business).filter(
        Q(plan__business=business) | Q(advance_branch__business=business))


def _advance_facts(query, business, client, plan):
    receipts = _advance_receipts(business)
    if client is not None:
        receipts = receipts.filter(client_id=client)
    if plan is not None:
        receipts = receipts.filter(plan_id=plan)
    return query.filter(
        Q(kind=Kinds.RECEIPT, payment__in=receipts) | Q(kind=Kinds.REFUND, payment__original__in=receipts) |
        Q(kind__in=(Kinds.ALLOCATION, Kinds.ALLOCATION_REVERSED), allocation__receipt__in=receipts))


def confirmed_balances(business, *, day, branch, register, client=None, plan=None, doctor_id=None):
    query = _balance_facts(business, day).annotate(visit=Case(
        When(kind=Kinds.CHARGE, then=F("calculation__appointment_id")),
        When(kind=Kinds.BOOKED_CHARGE, then=F("booking_basis__appointment_id")),
        When(kind=Kinds.PLAN_CHARGE, then=F("encounter_version__encounter__appointment_id")),
        When(kind=ACCRUAL_REVERSAL, then=F("reverses_charge__encounter_version__encounter__appointment_id")),
        When(kind=Kinds.VISIT_PRICE_REDUCTION, then=F("visit_price_correction__calculation__appointment_id")),
    ))
    if register == "advances":
        query = _advance_facts(query, business, client, plan)
    elif client is not None or doctor_id is not None:
        visits = Appointment.objects.filter(business=business)
        if client is not None:
            visits = visits.filter(client_id=client)
        if doctor_id is not None:
            visits = visits.filter(resource_id=doctor_id)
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


def advances_for_period(business, *, start, end, branch, client, plan):
    scope = {"branch": branch, "register": "advances", "client": client, "plan": plan}
    closing = confirmed_balances(business, day=end, **scope)
    if closing["state"] != "ready":
        return closing
    opening = confirmed_balances(business, day=start - timedelta(days=1), **scope)
    if opening["state"] != "ready":
        return opening

    start_rows = {row["id"]: row for row in opening["rows"]}
    end_rows = {row["id"]: row for row in closing["rows"]}
    receipt_ids = set(start_rows) | set(end_rows)
    window = _advance_facts(_balance_facts(business, end), business, client, plan).filter(posting_day__gte=start)
    movements = defaultdict(lambda: dict(received=ZERO, allocated=ZERO, refunded=ZERO))
    events = list(window.order_by("posting_day", "pk").values_list(
        "kind", "amount", "payment_id", "payment__original_id", "allocation__receipt_id",
    )[:SCAN_LIMIT + 1])
    if len(events) > SCAN_LIMIT:
        return {"state": "too_many", "limit": SCAN_LIMIT}
    for kind, amount, payment, original, allocation in events:
        if kind == Kinds.RECEIPT and payment in receipt_ids:
            movements[payment]["received"] += amount
        elif kind == Kinds.REFUND and original in receipt_ids:
            movements[original]["refunded"] += amount
        elif kind in (Kinds.ALLOCATION, Kinds.ALLOCATION_REVERSED) and allocation in receipt_ids:
            movements[allocation]["allocated"] += amount if kind == Kinds.ALLOCATION else -amount

    rows = []
    for receipt in receipt_ids:
        prior, latest = start_rows.get(receipt), end_rows.get(receipt)
        row = (latest or prior).copy()
        moved = movements[receipt]
        start_amount = prior["balance"] if prior else ("0.00" if moved["received"] else None)
        end_amount = latest["balance"] if latest else None
        if start_amount is not None and end_amount is not None:
            expected = Decimal(start_amount) + moved["received"] - moved["allocated"] - moved["refunded"]
            if expected != Decimal(end_amount):
                end_amount = None
        if start_amount is None or end_amount is None:
            row["issue"] = row["issue"] or (prior and prior["issue"]) or "review_required"
        elif not any(moved.values()) and Decimal(start_amount) == Decimal(end_amount) == ZERO:
            continue
        rows.append(row | {key: format(value, ".2f") for key, value in moved.items()} |
                    {"opening": start_amount, "closing": end_amount, "balance": end_amount})
    rows.sort(key=lambda row: (row["posting_date"], row["id"]), reverse=True)
    return closing | {"start": start.isoformat(), "rows": rows} | advance_period_totals(rows)


def advance_period_totals(rows):
    totals = {}
    for field in ADVANCE_PERIOD_FIELDS:
        known = [Decimal(row[field]) for row in rows if row[field] is not None]
        totals[field] = format(sum(known, ZERO), ".2f") if known else None
    return balance_totals(rows) | {
        "period_totals": totals,
        "unknown_count": sum(row["opening"] is None or row["closing"] is None for row in rows),
    }
