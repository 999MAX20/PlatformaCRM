"""The confirmed KZT accounting facts available by a business-local day."""
from datetime import datetime, time, timedelta
from zoneinfo import ZoneInfo

from django.db.models import Case, Exists, F, OuterRef, Q, When

from .models import FinancialEvent
from .period_models import FinancialPeriod


def snapshot_cutoff(business, day):
    return datetime.combine(day + timedelta(days=1), time.min, tzinfo=ZoneInfo(business.timezone))


def posted_facts_until(business, day):
    cutoff = snapshot_cutoff(business, day)
    closed_window = FinancialPeriod.objects.filter(
        business=business, start__lte=OuterRef("effective_date"),
        end__gt=OuterRef("effective_date"), closed_at__lt=cutoff,
    )
    posted_late = Q(late_posting__target_period__business=business, late_posting__created_at__lt=cutoff)
    frozen = Q(closed_period_fact__period__business=business, closed_period_fact__period__closed_at__lt=cutoff)
    return FinancialEvent.objects.filter(
        business=business, currency="KZT", recorded_at__lt=cutoff, effective_date__lte=day,
    ).alias(closed_window=Exists(closed_window)).filter(
        frozen | posted_late | Q(closed_window=False, late_posting__isnull=True),
    ).annotate(posting_day=Case(
        When(frozen, then=F("closed_period_fact__posting_date")),
        When(posted_late, then=F("late_posting__posting_date")),
        default=F("effective_date"),
    )).filter(posting_day__lte=day)
