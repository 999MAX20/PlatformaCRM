from django.conf import settings
from django.db import models
from django.db.models import F, Q


class BankTariff(models.Model):
    class Methods(models.TextChoices):
        CARD = "card", "Card"
        QR = "qr", "QR"
        INSTALLMENT = "installment", "Installment"
        TRANSFER = "transfer", "Bank transfer"
        OTHER = "other", "Other"

    business = models.ForeignKey("businesses.Business", on_delete=models.PROTECT, related_name="bank_tariffs")
    branch = models.ForeignKey("branches.Branch", null=True, blank=True, on_delete=models.PROTECT)
    bank = models.CharField(max_length=120)
    agreement = models.CharField(max_length=120)
    product = models.CharField(max_length=120)
    method = models.CharField(max_length=16, choices=Methods.choices)
    installment_months = models.PositiveSmallIntegerField(null=True, blank=True)
    created_at = models.DateTimeField(auto_now_add=True)

    class Meta:
        indexes = [models.Index(fields=["business", "-id"], name="bank_tariff_business_index")]
        constraints = [
            models.CheckConstraint(condition=Q(method="installment", installment_months__isnull=False,
                                              installment_months__gt=0)
                                   | (~Q(method="installment") & Q(installment_months__isnull=True)),
                                   name="bank_tariff_term_matches_method"),
        ]


class BankTariffDraft(models.Model):
    class Rounding(models.TextChoices):
        HALF_UP = "half_up", "Half up"
        HALF_EVEN = "half_even", "Half even"

    tariff = models.ForeignKey(BankTariff, on_delete=models.PROTECT, related_name="drafts")
    revision = models.PositiveIntegerField()
    effective_from = models.DateField()
    effective_to = models.DateField(null=True, blank=True)
    percent = models.DecimalField(max_digits=7, decimal_places=4)
    fixed_fee = models.DecimalField(max_digits=14, decimal_places=2)
    minimum_fee = models.DecimalField(max_digits=14, decimal_places=2, null=True, blank=True)
    maximum_fee = models.DecimalField(max_digits=14, decimal_places=2, null=True, blank=True)
    rounding = models.CharField(max_length=12, choices=Rounding.choices)
    evidence = models.CharField(max_length=300)
    created_by = models.ForeignKey(settings.AUTH_USER_MODEL, on_delete=models.PROTECT)
    created_at = models.DateTimeField(auto_now_add=True)

    class Meta:
        ordering = ("-revision",)
        constraints = [
            models.UniqueConstraint(fields=("tariff", "revision"), name="bank_tariff_unique_draft"),
            models.CheckConstraint(condition=Q(revision__gte=1, percent__gte=0, percent__lte=100, fixed_fee__gte=0),
                                   name="bank_tariff_draft_nonnegative"),
            models.CheckConstraint(condition=Q(effective_to__isnull=True) | Q(effective_to__gte=F("effective_from")),
                                   name="bank_tariff_draft_ordered_dates"),
            models.CheckConstraint(condition=(Q(minimum_fee__isnull=True) | Q(minimum_fee__gte=0))
                                   & (Q(maximum_fee__isnull=True) | Q(maximum_fee__gte=0))
                                   & (Q(minimum_fee__isnull=True) | Q(maximum_fee__isnull=True)
                                      | Q(maximum_fee__gte=F("minimum_fee"))),
                                   name="bank_tariff_draft_fee_bounds"),
        ]
