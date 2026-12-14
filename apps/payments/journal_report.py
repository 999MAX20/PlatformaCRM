"""Read confirmed financial facts without mixing cash and accrual totals."""
from django.db.models import Case, F, Q, When

from apps.analytics.manual_finance import ACCRUAL_KINDS, ACCRUAL_REDUCTIONS, ACCRUAL_REVERSAL
from .models import FinancialEvent
from .posted_facts import posted_facts_until


MAX_JOURNAL_ROWS = 2000
KINDS = FinancialEvent.Kinds
SOURCES = {
    KINDS.RECEIPT: ("payment", "payment_id"),
    KINDS.REFUND: ("payment", "payment_id"),
    KINDS.EXPENSE: ("expense", "expense_id"),
    KINDS.CHARGE: ("calculation", "calculation_id"),
    KINDS.BOOKED_CHARGE: ("booking_basis", "booking_basis_id"),
    KINDS.PLAN_CHARGE: ("plan_step", "plan_step_id"),
    ACCRUAL_REVERSAL: ("correction", "completion_correction_id"),
    KINDS.VISIT_PRICE_REDUCTION: ("visit_price_correction", "visit_price_correction_id"),
    KINDS.ALLOCATION: ("allocation", "allocation_id"),
    KINDS.ALLOCATION_REVERSED: ("allocation", "allocation_id"),
}
JOURNAL_GROUPS = {"charges": ACCRUAL_KINDS, "accruals": (*ACCRUAL_KINDS, *ACCRUAL_REDUCTIONS)}


def posted_journal_facts(business, *, start, end, branch):
    own_sources = (
        Q(kind__in=(KINDS.RECEIPT, KINDS.REFUND), payment__business=business, payment__client__business=business)
        | Q(kind=KINDS.EXPENSE, expense__business=business, expense__branch_id=F("branch_id"), expense__posted_shift__isnull=False)
        | Q(kind=KINDS.CHARGE, calculation__appointment__business=business)
        | Q(kind=KINDS.BOOKED_CHARGE, booking_basis__appointment__business=business)
        | Q(kind=KINDS.PLAN_CHARGE, plan_step__plan__business=business, plan_step__appointment__business=business)
        | Q(kind=ACCRUAL_REVERSAL, completion_correction__terms__plan__business=business,
            completion_correction__step__appointment__business=business)
        | Q(kind=KINDS.VISIT_PRICE_REDUCTION, visit_price_correction__calculation__appointment__business=business)
        | Q(kind__in=(KINDS.ALLOCATION, KINDS.ALLOCATION_REVERSED), allocation__receipt__business=business,
            allocation__appointment__business=business, allocation__terms__plan__business=business)
        | Q(kind__in=(KINDS.ALLOCATION, KINDS.ALLOCATION_REVERSED), allocation__receipt__business=business,
            allocation__appointment__business=business, allocation__terms__isnull=True, allocation__isnull=False)
    )
    scope = posted_facts_until(business, end).filter(
        Q(branch__business=business) | Q(branch__isnull=True), own_sources, posting_day__gte=start,
    )
    if branch == "unassigned":
        return scope.filter(branch__isnull=True)
    if branch is not None:
        return scope.filter(branch_id=branch)
    return scope


def journal_visit_scope(scope, business):
    return scope.annotate(
        source_visit_id=Case(
            When(payment__business=business, payment__appointment__business=business, then=F("payment__appointment_id")),
            When(calculation__appointment__business=business, then=F("calculation__appointment_id")),
            When(booking_basis__appointment__business=business, then=F("booking_basis__appointment_id")),
            When(visit_price_correction__calculation__appointment__business=business,
                 then=F("visit_price_correction__calculation__appointment_id")),
            When(allocation__appointment__business=business, then=F("allocation__appointment_id")),
            When(kind=ACCRUAL_REVERSAL, reverses_charge__business=business, reverses_charge__branch_id=F("branch_id"),
                 reverses_charge__encounter_version__encounter__business=business,
                 reverses_charge__encounter_version__encounter__appointment__business=business,
                 then=F("reverses_charge__encounter_version__encounter__appointment_id")),
            When(encounter_version__encounter__business=business,
                 encounter_version__encounter__appointment__business=business,
                 then=F("encounter_version__encounter__appointment_id")),
        ),
    )


def confirmed_journal(business, *, start, end, branch, kind, fact, author_id=None, show_author=False, include_authors=False):
    scope = journal_visit_scope(posted_journal_facts(business, start=start, end=end, branch=branch), business).annotate(
        source_client_id=Case(
            When(payment__business=business, payment__client__business=business, then=F("payment__client_id")),
        ),
    )
    if kind in JOURNAL_GROUPS:
        scope = scope.filter(kind__in=JOURNAL_GROUPS[kind])
    elif kind is not None:
        scope = scope.filter(kind=kind)
    metadata = {}
    if include_authors:
        candidates = scope.exclude(actor_id__isnull=True).order_by("actor__full_name", "actor_id").values_list(
            "actor_id", "actor__full_name",
        ).distinct()[:MAX_JOURNAL_ROWS]
        metadata["authors"] = [{"id": pk, "name": name} for pk, name in candidates]
    if fact is not None:
        scope = scope.filter(pk=fact)
    if author_id is not None:
        scope = scope.filter(actor_id=author_id)
    fields = list(dict.fromkeys(field for _, field in SOURCES.values()))
    author_fields = ("actor_id", "actor__full_name") if show_author else ()
    facts = list(scope.order_by("-posting_day", "-pk").values(
        "id", "kind", "amount", "branch_id", "effective_date", "posting_day", "source_visit_id",
        "source_client_id", *fields, *author_fields,
    )[:MAX_JOURNAL_ROWS + 1])
    if len(facts) > MAX_JOURNAL_ROWS:
        return metadata | {"state": "too_many", "limit": MAX_JOURNAL_ROWS}
    rows = []
    for row in facts:
        source, field = SOURCES[row["kind"]]
        item = {
            "id": row["id"], "kind": row["kind"], "amount": format(row["amount"], ".2f"),
            "branch": row["branch_id"], "source": source, "source_id": row[field],
            "source_date": row["effective_date"].isoformat(), "posting_date": row["posting_day"].isoformat(),
            "visit": row["source_visit_id"], "client": row["source_client_id"],
        }
        if show_author:
            item.update({"author_id": row["actor_id"], "author_name": row["actor__full_name"]})
        rows.append(item)
    return metadata | {"state": "ready", "coverage": "confirmed_crm_facts", "rows": rows}
