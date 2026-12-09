from django.conf import settings
from django.db import models
from django.db.models import F, Q


class TaxRule(models.Model):
    class Kinds(models.TextChoices):
        VAT = "vat", "VAT"
        INCOME = "income", "Income tax"
        TURNOVER = "turnover", "Turnover tax"

    business = models.ForeignKey("businesses.Business", on_delete=models.PROTECT, related_name="tax_rules")
    name = models.CharField(max_length=120)
    kind = models.CharField(max_length=10, choices=Kinds.choices)
    created_at = models.DateTimeField(auto_now_add=True)

    class Meta:
        indexes = [models.Index(fields=("business", "-id"), name="tax_rule_business_idx")]


class TaxRuleDraft(models.Model):
    class Applicability(models.TextChoices):
        TAXABLE = "taxable", "Taxable"
        EXEMPT = "exempt", "Exempt"
        ZERO_RATE = "zero_rate", "Zero rate"
        NOT_APPLICABLE = "not_applicable", "Not applicable"
        UNKNOWN = "unknown", "Unknown"

    class VATPrice(models.TextChoices):
        INCLUDED = "included", "VAT included"
        EXCLUDED = "excluded", "VAT excluded"

    rule = models.ForeignKey(TaxRule, on_delete=models.PROTECT, related_name="drafts")
    revision = models.PositiveIntegerField()
    applicability = models.CharField(max_length=16, choices=Applicability.choices)
    basis = models.CharField(max_length=200)
    rate = models.DecimalField(max_digits=7, decimal_places=4, null=True, blank=True)
    fixed_amount = models.DecimalField(max_digits=14, decimal_places=2, null=True, blank=True)
    vat_price = models.CharField(max_length=8, choices=VATPrice.choices, blank=True)
    starts_on = models.DateField()
    ends_on = models.DateField(null=True, blank=True)
    evidence = models.CharField(max_length=300)
    created_by = models.ForeignKey(settings.AUTH_USER_MODEL, on_delete=models.SET_NULL, null=True)
    created_at = models.DateTimeField(auto_now_add=True)

    class Meta:
        ordering = ("-revision",)
        constraints = [
            models.UniqueConstraint(fields=("rule", "revision"), name="tax_draft_unique_revision"),
            models.CheckConstraint(condition=Q(revision__gte=1), name="tax_draft_positive_revision"),
            models.CheckConstraint(condition=Q(ends_on__isnull=True) | Q(ends_on__gte=F("starts_on")),
                                   name="tax_draft_ordered_dates"),
            models.CheckConstraint(condition=Q(rate__isnull=True) | Q(rate__gt=0, rate__lte=100), name="tax_draft_rate_range"),
            models.CheckConstraint(condition=Q(fixed_amount__isnull=True) | Q(fixed_amount__gt=0), name="tax_draft_positive_fixed"),
            models.CheckConstraint(condition=(Q(applicability="taxable") &
                                    (Q(rate__isnull=False, fixed_amount__isnull=True) | Q(rate__isnull=True, fixed_amount__isnull=False))) |
                                    (~Q(applicability="taxable") & Q(rate__isnull=True, fixed_amount__isnull=True)),
                                   name="tax_draft_calculation_required"),
        ]
