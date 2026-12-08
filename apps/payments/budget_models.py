from django.conf import settings
from django.db import models
from django.db.models import F, Q


class BudgetScenario(models.Model):
    class Types(models.TextChoices):
        BASE = "base", "Base"
        PESSIMISTIC = "pessimistic", "Pessimistic"
        OPTIMISTIC = "optimistic", "Optimistic"

    business = models.ForeignKey("businesses.Business", on_delete=models.PROTECT, related_name="budget_scenarios")
    branch = models.ForeignKey("branches.Branch", on_delete=models.PROTECT, null=True, blank=True)
    kind = models.CharField(max_length=12, choices=Types.choices)
    created_at = models.DateTimeField(auto_now_add=True)

    class Meta:
        indexes = [models.Index(fields=("business", "-id"), name="budget_scenario_business_idx")]


class BudgetScenarioDraft(models.Model):
    scenario = models.ForeignKey(BudgetScenario, on_delete=models.PROTECT, related_name="drafts")
    revision = models.PositiveIntegerField()
    title = models.CharField(max_length=120)
    starts_on = models.DateField()
    ends_on = models.DateField()
    opening_estimate = models.DecimalField(max_digits=14, decimal_places=2, null=True, blank=True)
    assumptions = models.CharField(max_length=1000)
    created_by = models.ForeignKey(settings.AUTH_USER_MODEL, on_delete=models.PROTECT)
    created_at = models.DateTimeField(auto_now_add=True)

    class Meta:
        ordering = ("-revision",)
        constraints = [
            models.UniqueConstraint(fields=("scenario", "revision"), name="budget_scenario_revision_uq"),
            models.CheckConstraint(condition=Q(revision__gte=1, ends_on__gte=F("starts_on")), name="budget_draft_valid_period"),
        ]


class BudgetForecastLine(models.Model):
    class Directions(models.TextChoices):
        RECEIPT = "receipt", "Expected receipt"
        EXPENSE = "expense", "Expected expense"

    draft = models.ForeignKey(BudgetScenarioDraft, on_delete=models.PROTECT, related_name="lines")
    day = models.DateField()
    direction = models.CharField(max_length=8, choices=Directions.choices)
    title = models.CharField(max_length=120)
    amount = models.DecimalField(max_digits=14, decimal_places=2)

    class Meta:
        ordering = ("day", "pk")
        constraints = [
            models.CheckConstraint(condition=Q(amount__gt=0, direction__in=("receipt", "expense")),
                                   name="budget_line_valid_direction"),
        ]
