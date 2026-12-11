"""Trial reconciliation of current CRM sources before a historical cutover."""
from datetime import datetime, time
from decimal import Decimal
from zoneinfo import ZoneInfo

from django.db.models import BigIntegerField, Case, CharField, Count, F, Q, Sum, Value, When

from apps.payments.charge_reconciliation import RECORDED_CHARGE_KINDS, check_recorded_charges
from apps.payments.models import FinancialEvent, Payment, PlanAllocation, VisitCalculation
from apps.payments.selectors import payment_at_branch


RECONCILIATION_SOURCES = ("receipts", "refunds", "charges", "allocations", "allocation_reversals", *RECORDED_CHARGE_KINDS)


def _render_totals(summary):
    return {
        "source_count": summary["count"],
        "source_amount": format(summary["source_total"] or Decimal("0.00"), ".2f"),
        "matched_count": summary["matched_count"],
        "matched_amount": format(summary["matched_amount"] or Decimal("0.00"), ".2f"),
        "conflicting_count": summary["conflicting_count"],
        "missing_count": summary["count"] - summary["matched_count"] - summary["conflicting_count"],
    }


def financial_fact_matches(*, business, kind, amount, occurred_at, payment=False):
    matches = Q(financialevent__business=business, financialevent__currency="KZT",
             financialevent__kind=kind, financialevent__amount=F(amount),
             financialevent__occurred_at=F(occurred_at))
    if payment:
        matches &= Q(advance_branch__isnull=True) | Q(financialevent__branch_id=F("advance_branch_id"))
    return matches


def _source_report(queryset, *, amount, occurred_at, kind, business, issue_limit, detailed):
    has_fact = Q(financialevent__isnull=False)
    is_payment = queryset.model is Payment
    matches = financial_fact_matches(business=business, kind=kind, amount=amount, occurred_at=occurred_at, payment=is_payment)
    locations = [When(appointment__branch__business=business, then=F("appointment__branch_id"))]
    if is_payment:
        locations.append(When(advance_branch__business=business, then=F("advance_branch_id")))
    queryset = queryset.annotate(branch=Case(
        *locations, default=Value(None), output_field=BigIntegerField(),
    ))
    groups = list(queryset.values("branch").annotate(
        count=Count("pk"), source_total=Sum(amount),
        matched_count=Count("pk", filter=matches), matched_amount=Sum(amount, filter=matches),
        conflicting_count=Count("pk", filter=has_fact & ~matches),
    ).order_by(F("branch").asc(nulls_last=True)))
    summary = {column: sum(row[column] or 0 for row in groups)
               for column in ("count", "source_total", "matched_count", "matched_amount", "conflicting_count")}
    issues = queryset.exclude(matches).annotate(issue=Case(
        When(has_fact, then=Value("conflict")), default=Value("missing"), output_field=CharField(),
    )).order_by("pk")
    fields = ["id", "issue"]
    if detailed:
        own_fact = Q(financialevent__business=business, financialevent__currency="KZT")
        issues = issues.annotate(
            source_amount=F(amount), source_at=F(occurred_at),
            fact_amount=Case(When(own_fact, then=F("financialevent__amount"))),
            fact_id=Case(When(financialevent__business=business, then=F("financialevent__id"))),
        )
        fields += ["branch", "source_amount", "source_at", "fact_amount", "fact_id"]
    issues = issues.values(*fields)[:issue_limit]
    return _render_totals(summary), [{"branch": row["branch"], **_render_totals(row)} for row in groups], list(issues)


def reconcile_dental_history(business, *, start_date, end_date, issue_limit=10,
                             branch_id=None, detailed=False, charge_limit=None, source=None):
    """Use an immutable copy of the source when making a cutover decision."""
    zone = ZoneInfo(business.timezone)
    start = datetime.combine(start_date, time.min, tzinfo=zone)
    end = datetime.combine(end_date, time.min, tzinfo=zone)
    payments = Payment.objects.filter(business=business, source="manual", occurred_at__gte=start, occurred_at__lt=end)
    calculations = VisitCalculation.objects.filter(appointment__business=business,
        confirmed_at__gte=start, confirmed_at__lt=end)
    allocations = PlanAllocation.objects.filter(Q(terms__plan__business=business) | Q(terms__isnull=True),
        receipt__business=business,
        appointment__business=business, created_at__gte=start, created_at__lt=end)
    if branch_id is not None:
        location = {"appointment__branch_id": branch_id, "appointment__branch__business": business}
        payments = payments.filter(payment_at_branch(business, branch_id))
        calculations = calculations.filter(**location)
        allocations = allocations.filter(**location)
    if source in ("receipts", "refunds"):
        payments = payments.filter(kind=Payment.Kinds.RECEIPT if source == "receipts" else Payment.Kinds.REFUND)
    if source in ("allocations", "allocation_reversals"):
        allocations = allocations.filter(reversal_of__isnull=source == "allocations")
    kzt_allocations = allocations.filter(Q(terms__currency="KZT") | Q(terms__isnull=True), receipt__currency="KZT")
    receipts, refunds = (payments.filter(currency="KZT", kind=kind) for kind in (Payment.Kinds.RECEIPT, Payment.Kinds.REFUND))
    sources = {
        "receipts": (receipts, "amount", "occurred_at", FinancialEvent.Kinds.RECEIPT),
        "refunds": (refunds, "amount", "occurred_at", FinancialEvent.Kinds.REFUND),
        "charges": (calculations.filter(currency="KZT"), "total", "confirmed_at", FinancialEvent.Kinds.CHARGE),
        "allocations": (kzt_allocations.filter(reversal_of__isnull=True), "amount", "created_at", FinancialEvent.Kinds.ALLOCATION),
        "allocation_reversals": (kzt_allocations.filter(reversal_of__isnull=False), "amount", "created_at",
                                 FinancialEvent.Kinds.ALLOCATION_REVERSED),
    }
    reconciled = {key: _source_report(rows, amount=amount, occurred_at=occurred_at, kind=kind,
                                   business=business, issue_limit=issue_limit, detailed=detailed)
                  for key, (rows, amount, occurred_at, kind) in sources.items() if source is None or key == source}
    recorded = (check_recorded_charges(business, start=start, end=end, issue_limit=issue_limit, branch_id=branch_id,
                detailed=detailed, scan_limit=charge_limit, kind=source)
                if source is None or source in RECORDED_CHARGE_KINDS else {"totals": {}, "issue_sample": [], "by_branch": []})
    return {
        "business": business.pk,
        "currency": "KZT",
        "timezone": business.timezone,
        "start_date_inclusive": start_date.isoformat(),
        "end_date_exclusive": end_date.isoformat(),
        "scope": "manual_cash_confirmed_visit_calculations_and_plan_allocations",
        "other_currency_payments": payments.exclude(currency="KZT").count() if source in (None, "receipts", "refunds") else 0,
        "other_currency_calculations": calculations.exclude(currency="KZT").count() if source in (None, "charges") else 0,
        "other_currency_allocations": (allocations.count() - kzt_allocations.count())
        if source in (None, "allocations", "allocation_reversals") else 0,
        **{key: result[0] for key, result in reconciled.items()},
        "by_branch": {key: result[1] for key, result in reconciled.items()},
        "issue_sample": {key: result[2] for key, result in reconciled.items()},
        "recorded_charge_checks": recorded,
    }
