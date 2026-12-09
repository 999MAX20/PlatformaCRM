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


class StockReceiptPreviewMatch(models.Model):
    document = models.ForeignKey(StockReceiptPreviewVersion, on_delete=models.PROTECT, related_name="matches")
    row_number = models.PositiveIntegerField()
    revision = models.PositiveIntegerField()
    source_sku = models.CharField(max_length=80)
    material = models.ForeignKey("procurement.StockMaterial", on_delete=models.PROTECT)
    selected_sku = models.CharField(max_length=80)
    catalog_signature = models.CharField(max_length=64)
    created_by = models.ForeignKey(settings.AUTH_USER_MODEL, on_delete=models.PROTECT)
    created_at = models.DateTimeField(auto_now_add=True)

    class Meta:
        constraints = [
            models.UniqueConstraint(fields=("document", "row_number", "revision"),
                                    name="stock_receipt_match_revision"),
            models.CheckConstraint(condition=models.Q(row_number__gte=2, revision__gte=1),
                                   name="stock_receipt_match_positive"),
        ]


class StockReceiptPostingLine(models.Model):
    original = models.ForeignKey(StockReceiptPreviewVersion, on_delete=models.PROTECT, related_name="posted_lines")
    document = models.ForeignKey(StockReceiptPreviewVersion, on_delete=models.PROTECT, related_name="posted_version_lines")
    row_id = models.CharField(max_length=80)
    movement = models.OneToOneField("procurement.StockMovement", on_delete=models.PROTECT)

    class Meta:
        constraints = [models.UniqueConstraint(fields=("original", "row_id"), name="stock_receipt_post_once")]
