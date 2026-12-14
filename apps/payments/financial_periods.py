"""Fixed report membership and explicit posting of late financial facts."""
from collections import defaultdict
from decimal import Decimal
from zoneinfo import ZoneInfo

from django.db import transaction
from django.db.models import BooleanField, Case, Exists, F, OuterRef, Q, When
from django.db.models.functions import TruncDate
from django.shortcuts import get_object_or_404
from django.utils import timezone
from rest_framework.exceptions import PermissionDenied, ValidationError

from apps.analytics.manual_finance import ACCRUAL_KINDS, ACCRUAL_REDUCTIONS, can_view_manual_accruals
from apps.businesses.access import Actions, Resources, can
from apps.businesses.models import Business, RolePermission
from apps.core.audit import write_actor_audit_log
from apps.core.domain_errors import InvalidTransition
from apps.core.idempotency import CRMCommandResult, canonical_request_hash
from apps.core.models import AuditLog

from .history_reconciliation import financial_fact_matches
from .models import FinancialEvent, Payment
from .period_models import ClosedFinancialPeriodFact, FinancialPeriod, LateFinancialPosting
from .selectors import payment_business


def scoped_period_business(actor, business_id, *, manage=False):
    business = payment_business(actor, business_id, Actions.MANAGE if manage else Actions.VIEW)
    if (not can_view_manual_accruals(business, actor) or manage and
            can(actor, business, Resources.PAYMENTS, Actions.MANAGE).scope != RolePermission.Scopes.BUSINESS):
        raise PermissionDenied("Network financial access is required.")
    return business


def period_data(period):
    return {"id": period.pk, "start": period.start.isoformat(), "end": period.end.isoformat(),
            "closed_at": period.closed_at, "business_timezone": period.business_timezone,
            "closed_report": period.closed_report}


def _audit(actor, business, instance, kind):
    write_actor_audit_log(actor=actor, business=business, instance=instance, action=AuditLog.Actions.UPDATE,
                          metadata={"kind": kind})


def _facts(period):
    dated = Q(effective_date__gte=period.start, effective_date__lt=period.end, late_posting__isnull=True)
    return FinancialEvent.objects.filter(business=period.business, currency="KZT", closed_period_fact__isnull=True).filter(
        dated | Q(late_posting__target_period=period)
    ).annotate(posting_date=Case(When(late_posting__target_period=period, then=F("late_posting__posting_date")),
                                 default=F("effective_date"))).order_by("pk")


def _checked_facts(period):
    matching = Payment.objects.filter(
        pk=OuterRef("payment_id"), business_id=period.business_id, currency="KZT", source="manual",
    ).filter(financial_fact_matches(
        business=period.business_id, kind=F("kind"), amount="amount", occurred_at="occurred_at", payment=True,
    ))
    checked = _facts(period).annotate(payment_conflict=Case(
        When(kind__in=(FinancialEvent.Kinds.RECEIPT, FinancialEvent.Kinds.REFUND), then=~Exists(matching)),
        default=False, output_field=BooleanField(),
    ))
    return checked.annotate(conflict_source_date=Case(
        When(payment_conflict=True, payment__business_id=period.business_id,
             then=TruncDate("payment__occurred_at", tzinfo=ZoneInfo(period.business.timezone))),
        When(payment_conflict=True, then=F("effective_date")),
    ))


def _report(period, rows):
    totals = defaultdict(lambda: Decimal("0.00"))
    conflict_dates = []
    for _, kind, amount, _, _, conflict_date in rows:
        if conflict_date is not None:
            conflict_dates.append(conflict_date)
        else:
            totals[kind] += amount
    return {
        "coverage": "posted_facts_only",
        "count": len(rows) - len(conflict_dates),
        "unreconciled_payments": len(conflict_dates),
        "unreconciled_payment_date": min(conflict_dates).isoformat() if conflict_dates else None,
        "receipts": format(totals[FinancialEvent.Kinds.RECEIPT], ".2f"),
        "refunds": format(totals[FinancialEvent.Kinds.REFUND], ".2f"),
        "charges": format(sum(totals[kind] for kind in ACCRUAL_KINDS)
                          - sum(totals[kind] for kind in ACCRUAL_REDUCTIONS), ".2f"),
        "allocations": format(totals[FinancialEvent.Kinds.ALLOCATION] - totals[FinancialEvent.Kinds.ALLOCATION_REVERSED], ".2f"),
        "revision": canonical_request_hash([period.business_id, period.pk, period.start, period.end, rows]),
    } | ({"expenses": format(totals[FinancialEvent.Kinds.EXPENSE], ".2f")} if totals[FinancialEvent.Kinds.EXPENSE] else {})


def preview_report(period):
    if period.closed_at:
        return period.closed_report
    return _report(period, _rows(period))


def _rows(period):
    return list(_checked_facts(period).values_list("pk", "kind", "amount", "effective_date", "posting_date",
                                                   "conflict_source_date"))


def pending_late_facts(period):
    if period.closed_at is None:
        return []
    return list(FinancialEvent.objects.filter(business=period.business, currency="KZT",
        effective_date__gte=period.start, effective_date__lt=period.end,
        closed_period_fact__isnull=True, late_posting__isnull=True).order_by("effective_date", "pk")[:50])


def period_facts_page(period, after):
    if period.closed_at:
        query = FinancialEvent.objects.filter(business=period.business, closed_period_fact__period=period).annotate(
            posting_date=F("closed_period_fact__posting_date"),
        ).order_by("pk")
    else:
        query = _checked_facts(period).filter(payment_conflict=False)
    selected = list(query.filter(pk__gt=after).values_list("pk", "kind", "amount", "effective_date", "posting_date")[:51])
    return {
        "items": [{"id": pk, "kind": kind, "amount": str(amount), "source_date": source_date,
                   "posting_date": posting_date} for pk, kind, amount, source_date, posting_date in selected[:50]],
        "next": selected[49][0] if len(selected) > 50 else None,
    }


@transaction.atomic
def create_period(*, actor, business, start, end):
    Business.objects.select_for_update().get(pk=business.pk)
    if start >= end or (end - start).days > 366:
        raise ValidationError({"end": "Select a period from one to 366 days."})
    if FinancialPeriod.objects.filter(business=business, start__lt=end, end__gt=start).exists():
        raise InvalidTransition("This reporting period overlaps an existing one.")
    period = FinancialPeriod.objects.create(business=business, start=start, end=end,
                                            business_timezone=business.timezone, created_by=actor)
    _audit(actor, business, period, "financial_period_created")
    return CRMCommandResult(period_data(period), status_code=201, resource=period)


@transaction.atomic
def close_period(*, actor, business, period_id, revision):
    Business.objects.select_for_update().get(pk=business.pk)
    period = get_object_or_404(FinancialPeriod, business=business, pk=period_id)
    if period.closed_at or period.end > timezone.localdate(timezone=ZoneInfo(period.business_timezone)):
        raise InvalidTransition("Only an elapsed open period can be closed.")
    rows = _rows(period)
    report = _report(period, rows)
    if report["unreconciled_payments"]:
        raise InvalidTransition("Reconcile conflicting CRM payments before closing.",
                                errors={"unreconciled_payments": report["unreconciled_payments"]})
    if report["revision"] != revision:
        raise InvalidTransition("Financial facts changed. Review the current report before closing.")
    ClosedFinancialPeriodFact.objects.bulk_create([
        ClosedFinancialPeriodFact(period=period, event_id=event_id, posting_date=posting_date)
        for event_id, _, _, _, posting_date, _ in rows
    ], batch_size=500)
    period.closed_at = timezone.now()
    period.closed_by = actor
    period.closed_report = report
    period.save(update_fields=["closed_at", "closed_by", "closed_report"])
    _audit(actor, business, period, "financial_period_closed")
    return CRMCommandResult(period_data(period), resource=period)


@transaction.atomic
def post_late_fact(*, actor, business, period_id, target_id, event_id, posting_date, reason):
    Business.objects.select_for_update().get(pk=business.pk)
    original = get_object_or_404(FinancialPeriod, business=business, pk=period_id)
    target = get_object_or_404(FinancialPeriod, business=business, pk=target_id)
    if (not original.closed_at or target.closed_at or target.start < original.end
            or not target.start <= posting_date < target.end):
        raise InvalidTransition("Select a posting date in a subsequent open period.")
    event = get_object_or_404(FinancialEvent, pk=event_id, business=business, currency="KZT",
        effective_date__gte=original.start, effective_date__lt=original.end)
    if hasattr(event, "closed_period_fact") or hasattr(event, "late_posting"):
        raise InvalidTransition("This financial fact is already included or posted.")
    posting = LateFinancialPosting.objects.create(original_period=original, target_period=target,
        event=event, posting_date=posting_date, reason=reason, actor=actor)
    _audit(actor, business, posting, "late_financial_fact_posted")
    return CRMCommandResult({"id": posting.pk, "event": event.pk, "source_date": event.effective_date.isoformat(),
                             "period": target.pk, "posting_date": posting_date.isoformat()}, status_code=201, resource=posting)
