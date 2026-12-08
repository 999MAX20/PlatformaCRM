from django.conf import settings
from django.db import models


class FinanceAccount(models.Model):
    """A non-cash account in CRM. Physical drawers stay in CashRegister."""

    class Kinds(models.TextChoices):
        BANK = "bank", "Bank"
        TRANSIT = "transit", "Funds in transit"

    business = models.ForeignKey("businesses.Business", on_delete=models.PROTECT, related_name="finance_accounts")
    branch = models.ForeignKey("branches.Branch", on_delete=models.PROTECT, null=True, blank=True)
    name = models.CharField(max_length=120)
    name_key = models.CharField(max_length=360, editable=False)
    kind = models.CharField(max_length=12, choices=Kinds.choices)
    currency = models.CharField(max_length=8)
    created_by = models.ForeignKey(settings.AUTH_USER_MODEL, on_delete=models.PROTECT)
    created_at = models.DateTimeField(auto_now_add=True)

    class Meta:
        indexes = [models.Index(fields=["business", "kind", "branch"], name="finance_account_lookup")]
        constraints = [
            models.UniqueConstraint(fields=("name_key", "business", "kind", "branch"),
                                    condition=models.Q(branch__isnull=False), name="finance_account_branch_name"),
            models.UniqueConstraint(fields=("name_key", "business", "kind"),
                                    condition=models.Q(branch__isnull=True), name="finance_account_global_name"),
            models.CheckConstraint(condition=models.Q(kind__in=("bank", "transit"), currency="KZT"),
                                   name="finance_account_kind_currency"),
        ]
