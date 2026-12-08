from django.conf import settings
from django.db import models


class ReceivableTermRevision(models.Model):
    event = models.ForeignKey("payments.FinancialEvent", on_delete=models.PROTECT, related_name="receivable_terms")
    revision = models.PositiveIntegerField()
    due_date = models.DateField()
    evidence = models.CharField(max_length=300)
    recorded_by = models.ForeignKey(settings.AUTH_USER_MODEL, on_delete=models.PROTECT)
    recorded_at = models.DateTimeField(auto_now_add=True)

    class Meta:
        ordering = ("-revision",)
        constraints = [
            models.UniqueConstraint(fields=("event", "revision"), name="receivable_term_revision_uq"),
            models.CheckConstraint(condition=models.Q(revision__gte=1), name="receivable_term_positive_revision"),
        ]
        indexes = [models.Index(fields=("event", "recorded_at"), name="receivable_terms_time_index")]
