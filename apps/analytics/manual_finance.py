"""Exact cash movement in the explicitly selected manual journal, not profit."""
from datetime import datetime, time, timedelta
from decimal import Decimal
from zoneinfo import ZoneInfo

from django.conf import settings
from django.db.models import Count, Max, Q, Sum
from django.utils import timezone

from apps.branches.access import has_all_branch_access
from apps.businesses.access import Actions, Resources, can, can_view_sensitive_field
from apps.businesses.capabilities import resource_is_enabled
from apps.businesses.models import Business, RolePermission
from apps.payments.models import FinancialEvent, Payment


def business_period(business, start_date, end_date):
    zone = ZoneInfo(business.timezone)
    return (datetime.combine(start_date, time.min, tzinfo=zone),
        datetime.combine(end_date + timedelta(days=1), time.min, tzinfo=zone))


def manual_finance_allowed(business, user):
    return all(resource_is_enabled(business, resource)
        and (permission := can(user, business, resource, Actions.VIEW)).allowed
        and permission.scope == RolePermission.Scopes.BUSINESS
        for resource in (Resources.PAYMENTS, Resources.CLIENTS))


def period_payments(business, start_date, end_date):
    start, end = business_period(business, start_date, end_date)
    return Payment.objects.filter(business=business, occurred_at__gte=start, occurred_at__lt=end)


ACCRUAL_KINDS = (FinancialEvent.Kinds.CHARGE, FinancialEvent.Kinds.PLAN_CHARGE, FinancialEvent.Kinds.BOOKED_CHARGE)
ACCRUAL_REVERSAL = FinancialEvent.Kinds.PLAN_CHARGE_REVERSED
ACCRUAL_REDUCTIONS = (ACCRUAL_REVERSAL, FinancialEvent.Kinds.VISIT_PRICE_REDUCTION)


def can_view_manual_accruals(business, user):
    if (not settings.DENTAL_FINANCIAL_EVENTS_ENABLED or business.business_type != Business.BusinessTypes.DENTISTRY
            or business.currency != "KZT" or business.financial_source_mode != "manual"
            or not manual_finance_allowed(business, user)):
        return False
    return (all(resource_is_enabled(business, resource)
                and (permission := can(user, business, resource, Actions.VIEW)).allowed
                and permission.scope == RolePermission.Scopes.BUSINESS
                for resource in (Resources.ANALYTICS, Resources.APPOINTMENTS))
            and can_view_sensitive_field(user, business, Resources.PAYMENTS, "amount")
            and has_all_branch_access(user, business))


def posted_accruals(business, start_date, end_date):
    return FinancialEvent.objects.filter(
        business=business, currency="KZT", effective_date__range=(start_date, end_date),
        kind__in=(*ACCRUAL_KINDS, *ACCRUAL_REDUCTIONS),
    )


def _accrual_coverage(business, user, start_date, end_date):
    if not can_view_manual_accruals(business, user):
        return {}
    amounts = posted_accruals(business, start_date, end_date).aggregate(
        count=Count("pk"), additions=Sum("amount", filter=Q(kind__in=ACCRUAL_KINDS)),
        reversals=Sum("amount", filter=Q(kind__in=ACCRUAL_REDUCTIONS)),
    )
    zero = Decimal("0.00")
    amount = (amounts["additions"] or zero) - (amounts["reversals"] or zero)
    return {"accrual_coverage": {
        "state": "partial" if amounts["count"] else "unknown",
        "posted_amount": format(amount, ".2f") if amounts["count"] else None,
    }}


def manual_financial_report(business, *, user, start_date, end_date, result):
    if not manual_finance_allowed(business, user):
        return {**result, "reason": "permission_denied"}
    queryset = period_payments(business, start_date, end_date)
    source = {"id": None, "name": "manual", "provider": "manual"}
    base = {**result, "source": source, "coverage": "recorded_manual_operations",
        "profit": None, "debt": None, "profit_reason": "expenses_not_recorded", "debt_reason": "accruals_not_recorded"}
    if queryset.exclude(currency=business.currency).exists():
        return {**base, "reason": "currency_mismatch"}
    sums = queryset.aggregate(receipts=Sum("amount", filter=Q(kind="receipt")),
        refunds=Sum("amount", filter=Q(kind="refund")), count=Count("pk"), recorded_at=Max("created_at"))
    receipts, refunds = sums["receipts"] or Decimal("0.00"), sums["refunds"] or Decimal("0.00")
    return {**base, **_accrual_coverage(business, user, start_date, end_date), "state": "available", "reason": None,
        "receipts": str(receipts), "refunds": str(refunds), "net_receipts": str(receipts - refunds),
        "operation_count": sums["count"], "as_of": timezone.now().isoformat(),
        "last_recorded_at": sums["recorded_at"].isoformat() if sums["recorded_at"] else None}
