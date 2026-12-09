from django.conf import settings
from django.db import models
from django.db.models import F, Q


class LoyaltyProgram(models.Model):
    class Audiences(models.TextChoices):
        B2C = "b2c", "Customers"
        B2B = "b2b", "Businesses"
        B2B2C = "b2b2c", "Customers through a business"

    issuer = models.ForeignKey("businesses.Business", on_delete=models.PROTECT, related_name="loyalty_programs")
    audience = models.CharField(max_length=5, choices=Audiences.choices)
    created_at = models.DateTimeField(auto_now_add=True)

    class Meta:
        indexes = [models.Index(fields=("issuer", "-id"), name="loyalty_program_issuer_index")]


class LoyaltyProgramDraft(models.Model):
    class Methods(models.TextChoices):
        FIXED = "fixed", "Fixed points"
        PERCENT = "percent", "Percentage of the eligible amount"

    program = models.ForeignKey(LoyaltyProgram, on_delete=models.PROTECT, related_name="drafts")
    revision = models.PositiveIntegerField()
    name = models.CharField(max_length=120)
    method = models.CharField(max_length=10, choices=Methods.choices)
    value = models.DecimalField(max_digits=14, decimal_places=2)
    starts_on = models.DateField(null=True, blank=True)
    ends_on = models.DateField(null=True, blank=True)
    budget_points = models.DecimalField(max_digits=14, decimal_places=2, null=True, blank=True)
    evidence = models.CharField(max_length=300)
    created_at = models.DateTimeField(auto_now_add=True)
    created_by = models.ForeignKey(settings.AUTH_USER_MODEL, on_delete=models.PROTECT)

    class Meta:
        ordering = ("-revision",)
        constraints = [
            models.UniqueConstraint(fields=("program", "revision"), name="loyalty_draft_unique_revision"),
            models.CheckConstraint(condition=Q(revision__gte=1, value__gt=0)
                & (Q(method="fixed") | Q(method="percent", value__lte=100)), name="loyalty_draft_valid_rule"),
            models.CheckConstraint(condition=Q(starts_on__isnull=True) | Q(ends_on__isnull=True) | Q(ends_on__gte=F("starts_on")),
                                   name="loyalty_draft_ordered_dates"),
            models.CheckConstraint(condition=Q(budget_points__isnull=True) | Q(budget_points__gt=0),
                                   name="loyalty_draft_positive_budget"),
        ]


class LoyaltyProgramDraftExpiry(models.Model):
    class Modes(models.TextChoices):
        DAYS = "days", "Days after eligible event"
        NEVER = "never", "No expiration"

    draft = models.OneToOneField(LoyaltyProgramDraft, on_delete=models.PROTECT, related_name="expiry_policy")
    mode = models.CharField(max_length=5, choices=Modes.choices)
    days = models.PositiveIntegerField(null=True)

    class Meta:
        constraints = [models.CheckConstraint(condition=(
            Q(mode="days", days__isnull=False, days__gte=1) | Q(mode="never", days__isnull=True)
        ), name="loyalty_expiry_valid_policy")]


class CustomerBonusAccount(models.Model):
    program = models.ForeignKey(LoyaltyProgram, on_delete=models.PROTECT, related_name="customer_accounts")
    client = models.ForeignKey("clients.Client", on_delete=models.CASCADE, related_name="bonus_accounts")
    prepared_in_revision = models.PositiveIntegerField()
    created_at = models.DateTimeField(auto_now_add=True)
    created_by = models.ForeignKey(settings.AUTH_USER_MODEL, on_delete=models.PROTECT)

    class Meta:
        constraints = [
            models.UniqueConstraint(fields=("program", "client"), name="loyalty_customer_account_unique"),
            models.CheckConstraint(condition=Q(prepared_in_revision__gte=1), name="loyalty_account_positive_revision"),
        ]


class CompanyBonusAccount(models.Model):
    program = models.ForeignKey(LoyaltyProgram, on_delete=models.PROTECT, related_name="company_accounts")
    beneficiary = models.ForeignKey("businesses.Business", on_delete=models.PROTECT, related_name="company_bonus_accounts")
    prepared_in_revision = models.PositiveIntegerField()
    created_at = models.DateTimeField(auto_now_add=True)
    created_by = models.ForeignKey(settings.AUTH_USER_MODEL, on_delete=models.PROTECT)

    class Meta:
        constraints = [
            models.UniqueConstraint(fields=("program", "beneficiary"), name="loyalty_company_account_unique"),
            models.CheckConstraint(condition=Q(prepared_in_revision__gte=1), name="loyalty_company_account_positive_revision"),
        ]
