from django.conf import settings
from django.db import models


class StockReceiptPreviewVersion(models.Model):
    business = models.ForeignKey("businesses.Business", on_delete=models.PROTECT)
    branch = models.ForeignKey("branches.Branch", on_delete=models.PROTECT)
    document_key = models.CharField(max_length=64)
    fingerprint = models.CharField(max_length=64)
    version = models.PositiveIntegerField()
    created_by = models.ForeignKey(settings.AUTH_USER_MODEL, on_delete=models.PROTECT)
    created_at = models.DateTimeField(auto_now_add=True)

    class Meta:
        constraints = [
            models.UniqueConstraint(fields=("business", "branch", "document_key", "fingerprint"),
                                    name="stock_receipt_preview_fingerprint"),
            models.UniqueConstraint(fields=("business", "branch", "document_key", "version"),
                                    name="stock_receipt_preview_version"),
            models.CheckConstraint(condition=models.Q(version__gte=1), name="stock_receipt_preview_positive"),
        ]
