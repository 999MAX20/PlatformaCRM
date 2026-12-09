from django.conf import settings
from django.db import models


class ReconciliationInput(models.Model):
    """A normalized observation awaiting review, independent of the ledger."""

    class Kinds(models.TextChoices):
        RECEIPT = "receipt", "Receipt"
        REFUND = "refund", "Refund"

    branch = models.ForeignKey("branches.Branch", on_delete=models.PROTECT)
    reference = models.CharField(max_length=80)
    source_date = models.DateField()
    kind = models.CharField(max_length=16, choices=Kinds.choices)
    amount = models.DecimalField(max_digits=14, decimal_places=2)
    submitted_by = models.ForeignKey(settings.AUTH_USER_MODEL, on_delete=models.PROTECT)
    created_at = models.DateTimeField(auto_now_add=True)

    class Meta:
        indexes = [models.Index(fields=["branch", "source_date"], name="finance_review_branch_date")]
        constraints = [
            models.UniqueConstraint(fields=["branch", "reference"], name="finance_review_branch_reference"),
            models.CheckConstraint(condition=models.Q(amount__gt=0), name="finance_review_positive_amount"),
        ]
