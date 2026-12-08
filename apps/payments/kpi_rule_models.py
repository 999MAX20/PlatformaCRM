from django.conf import settings
from django.db import models


class KPIRewardRule(models.Model):
    business = models.ForeignKey("businesses.Business", on_delete=models.PROTECT)
    name = models.CharField(max_length=150)
    created_at = models.DateTimeField(auto_now_add=True)

    class Meta:
        indexes = [models.Index(fields=["business", "-id"], name="kpi_rule_business_recent")]


class KPIRewardRuleDraft(models.Model):
    class Bases(models.TextChoices):
        RENDERED = "rendered", "Rendered service"
        ALLOCATED = "allocated", "Allocated payment"

    rule = models.ForeignKey(KPIRewardRule, on_delete=models.PROTECT, related_name="drafts")
    version = models.PositiveIntegerField()
    basis = models.CharField(max_length=12, choices=Bases.choices)
    rate = models.DecimalField(max_digits=5, decimal_places=2)
    starts_on = models.DateField()
    ends_on = models.DateField(null=True)
    branch = models.ForeignKey("branches.Branch", on_delete=models.SET_NULL, null=True)
    branch_name = models.CharField(max_length=255, blank=True)
    performer = models.ForeignKey("businesses.BusinessMember", on_delete=models.SET_NULL, null=True)
    performer_name = models.CharField(max_length=255, blank=True)
    reason = models.CharField(max_length=300)
    created_by = models.ForeignKey(settings.AUTH_USER_MODEL, on_delete=models.SET_NULL, null=True)
    created_at = models.DateTimeField(auto_now_add=True)

    class Meta:
        constraints = [
            models.UniqueConstraint(fields=["rule", "version"], name="kpi_rule_draft_version"),
            models.CheckConstraint(condition=models.Q(version__gte=1), name="kpi_rule_draft_positive_version"),
            models.CheckConstraint(condition=models.Q(rate__gte=0, rate__lte=100), name="kpi_rule_draft_rate_bounds"),
            models.CheckConstraint(
                condition=models.Q(ends_on__isnull=True) | models.Q(ends_on__gte=models.F("starts_on")),
                name="kpi_rule_draft_dates",
            ),
        ]
