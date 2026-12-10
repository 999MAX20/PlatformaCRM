from django.conf import settings
from django.db import models


class ExpenseCategory(models.Model):
    business = models.ForeignKey("businesses.Business", on_delete=models.PROTECT, related_name="expense_categories")
    name = models.CharField(max_length=120)
    name_key = models.CharField(max_length=360, editable=False)
    created_at = models.DateTimeField(auto_now_add=True)

    class Meta:
        constraints = [models.UniqueConstraint(fields=("business", "name_key"), name="expense_category_business_name")]


class FinanceExpenseDraft(models.Model):
    business = models.ForeignKey("businesses.Business", on_delete=models.PROTECT, related_name="expense_drafts")
    branch = models.ForeignKey("branches.Branch", on_delete=models.PROTECT)
    category = models.ForeignKey(ExpenseCategory, on_delete=models.PROTECT)
    cash_register = models.ForeignKey("payments.CashRegister", on_delete=models.PROTECT, null=True, blank=True)
    account = models.ForeignKey("payments.FinanceAccount", on_delete=models.PROTECT, null=True, blank=True)
    title = models.CharField(max_length=160)
    source_date = models.DateField()
    amount = models.DecimalField(max_digits=14, decimal_places=2)
    currency = models.CharField(max_length=8)
    evidence = models.CharField(max_length=300)
    posted_shift = models.ForeignKey("payments.CashShift", on_delete=models.PROTECT, null=True, blank=True,
                                     related_name="posted_expenses")
    created_by = models.ForeignKey(settings.AUTH_USER_MODEL, on_delete=models.PROTECT)
    created_at = models.DateTimeField(auto_now_add=True)

    class Meta:
        indexes = [models.Index(fields=("business", "-id"), name="expense_draft_business_lookup")]
        constraints = [
            models.CheckConstraint(condition=(models.Q(cash_register__isnull=False, account__isnull=True)
                | models.Q(cash_register__isnull=True, account__isnull=False)), name="expense_draft_has_one_account"),
            models.CheckConstraint(condition=models.Q(amount__gt=0, currency="KZT"), name="expense_draft_positive_kzt"),
            models.CheckConstraint(condition=models.Q(posted_shift__isnull=True) | models.Q(cash_register__isnull=False),
                                   name="posted_expense_requires_cash"),
        ]
