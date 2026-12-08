from django.conf import settings
from django.db import models


class KPIAttributionRevision(models.Model):
    class States(models.TextChoices):
        REVIEW = "review_required", "Review required"
        CONFIRMED = "confirmed", "Confirmed"

    class Bases(models.TextChoices):
        RENDERED = "rendered", "Rendered service"
        ALLOCATED = "allocated", "Applied payment"

    event = models.ForeignKey("payments.FinancialEvent", on_delete=models.PROTECT, related_name="kpi_attributions")
    revision = models.PositiveIntegerField()
    basis = models.CharField(max_length=12, choices=Bases.choices)
    state = models.CharField(max_length=20, choices=States.choices)
    evidence = models.CharField(max_length=300)
    recorded_by = models.ForeignKey(settings.AUTH_USER_MODEL, on_delete=models.PROTECT)
    recorded_at = models.DateTimeField(auto_now_add=True)

    class Meta:
        ordering = ("-revision",)
        constraints = [
            models.UniqueConstraint(fields=("event", "revision"), name="kpi_attribution_unique_revision"),
            models.CheckConstraint(condition=models.Q(revision__gte=1), name="kpi_attribution_positive_revision"),
        ]


class KPIAttributionShare(models.Model):
    attribution = models.ForeignKey(KPIAttributionRevision, on_delete=models.PROTECT, related_name="shares")
    member = models.ForeignKey("businesses.BusinessMember", on_delete=models.PROTECT)
    percent = models.DecimalField(max_digits=5, decimal_places=2)

    class Meta:
        ordering = ("member_id",)
        constraints = [
            models.UniqueConstraint(fields=("attribution", "member"), name="kpi_attribution_unique_member"),
            models.CheckConstraint(condition=models.Q(percent__gt=0, percent__lte=100), name="kpi_attribution_share_bounds"),
        ]
