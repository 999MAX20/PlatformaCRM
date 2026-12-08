from django.conf import settings
from django.db import models


class StockCountDraft(models.Model):
    receipt = models.ForeignKey("procurement.StockReceiptDetails", on_delete=models.PROTECT, related_name="count_drafts")
    snapshot_movement = models.ForeignKey("procurement.StockMovement", on_delete=models.PROTECT)
    snapshot_quantity = models.DecimalField(max_digits=12, decimal_places=3)
    created_by = models.ForeignKey(settings.AUTH_USER_MODEL, on_delete=models.PROTECT)
    created_at = models.DateTimeField(auto_now_add=True)

    class Meta:
        constraints = [
            models.CheckConstraint(condition=models.Q(snapshot_quantity__gte=0), name="stock_count_snapshot_nonnegative"),
        ]


class StockCountObservation(models.Model):
    draft = models.ForeignKey(StockCountDraft, on_delete=models.PROTECT, related_name="observations")
    revision = models.PositiveIntegerField()
    quantity = models.DecimalField(max_digits=12, decimal_places=3)
    note = models.CharField(max_length=250, blank=True)
    created_by = models.ForeignKey(settings.AUTH_USER_MODEL, on_delete=models.PROTECT)
    created_at = models.DateTimeField(auto_now_add=True)

    class Meta:
        constraints = [
            models.UniqueConstraint(fields=("draft", "revision"), name="stock_count_observation_revision"),
            models.CheckConstraint(condition=models.Q(revision__gte=1, quantity__gte=0), name="stock_count_observation_valid"),
        ]
