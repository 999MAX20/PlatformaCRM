from django.conf import settings
from django.db import models
from django.db.models import F, Q


class FinanceTransferDraft(models.Model):
    business = models.ForeignKey("businesses.Business", on_delete=models.PROTECT, related_name="transfer_drafts")
    source_register = models.ForeignKey("payments.CashRegister", on_delete=models.PROTECT, null=True, related_name="+")
    source_account = models.ForeignKey("payments.FinanceAccount", on_delete=models.PROTECT, null=True, related_name="+")
    destination_register = models.ForeignKey("payments.CashRegister", on_delete=models.PROTECT, null=True, related_name="+")
    destination_account = models.ForeignKey("payments.FinanceAccount", on_delete=models.PROTECT, null=True, related_name="+")
    amount = models.DecimalField(max_digits=14, decimal_places=2)
    currency = models.CharField(max_length=8)
    transfer_date = models.DateField()
    reason = models.CharField(max_length=300)
    created_by = models.ForeignKey(settings.AUTH_USER_MODEL, on_delete=models.PROTECT)
    created_at = models.DateTimeField(auto_now_add=True)

    class Meta:
        indexes = [models.Index(fields=("business", "-id"), name="transfer_draft_business_idx")]
        constraints = [
            models.CheckConstraint(
                condition=(Q(source_register__isnull=False, source_account__isnull=True)
                           | Q(source_register__isnull=True, source_account__isnull=False)),
                name="transfer_draft_one_source",
            ),
            models.CheckConstraint(
                condition=(Q(destination_register__isnull=False, destination_account__isnull=True)
                           | Q(destination_register__isnull=True, destination_account__isnull=False)),
                name="transfer_draft_one_destination",
            ),
            models.CheckConstraint(
                condition=(Q(source_register__isnull=True) | Q(destination_register__isnull=True)
                           | ~Q(source_register=F("destination_register")))
                          & (Q(source_account__isnull=True) | Q(destination_account__isnull=True)
                             | ~Q(source_account=F("destination_account"))),
                name="transfer_draft_distinct_accounts",
            ),
            models.CheckConstraint(condition=Q(amount__gt=0, currency="KZT"), name="transfer_draft_positive_kzt"),
        ]
