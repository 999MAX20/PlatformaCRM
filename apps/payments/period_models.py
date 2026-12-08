from django.conf import settings
from django.db import models


class FinancialPeriod(models.Model):
    business = models.ForeignKey("businesses.Business", on_delete=models.PROTECT)
    start = models.DateField()
    end = models.DateField()
    business_timezone = models.CharField(max_length=64)
    created_by = models.ForeignKey(settings.AUTH_USER_MODEL, on_delete=models.PROTECT, related_name="financial_periods_created")
    closed_by = models.ForeignKey(settings.AUTH_USER_MODEL, null=True, on_delete=models.PROTECT, related_name="financial_periods_closed")
    closed_at = models.DateTimeField(null=True)
    closed_report = models.JSONField(null=True)

    class Meta:
        constraints = [
            models.CheckConstraint(condition=models.Q(start__lt=models.F("end")), name="finance_period_dates_in_order"),
            models.UniqueConstraint(fields=["business", "start"], name="finance_period_unique_start"),
            models.CheckConstraint(condition=(
                models.Q(closed_at__isnull=True, closed_by__isnull=True, closed_report__isnull=True)
                | models.Q(closed_at__isnull=False, closed_by__isnull=False, closed_report__isnull=False)
            ), name="finance_period_closure_snapshot"),
        ]


class ClosedFinancialPeriodFact(models.Model):
    period = models.ForeignKey(FinancialPeriod, on_delete=models.PROTECT, related_name="closed_facts")
    event = models.OneToOneField("payments.FinancialEvent", on_delete=models.PROTECT, related_name="closed_period_fact")
    posting_date = models.DateField()


class LateFinancialPosting(models.Model):
    original_period = models.ForeignKey(FinancialPeriod, on_delete=models.PROTECT, related_name="late_facts")
    target_period = models.ForeignKey(FinancialPeriod, on_delete=models.PROTECT, related_name="late_postings")
    event = models.OneToOneField("payments.FinancialEvent", on_delete=models.PROTECT, related_name="late_posting")
    posting_date = models.DateField()
    reason = models.CharField(max_length=300)
    actor = models.ForeignKey(settings.AUTH_USER_MODEL, on_delete=models.PROTECT)
    created_at = models.DateTimeField(auto_now_add=True)

    class Meta:
        constraints = [models.CheckConstraint(condition=~models.Q(original_period=models.F("target_period")),
                                              name="finance_late_posting_distinct_periods")]
