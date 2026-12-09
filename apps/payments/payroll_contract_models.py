from django.conf import settings
from django.db import models
from django.db.models import F, Q


class PayrollContractDraft(models.Model):
    class Kinds(models.TextChoices):
        CONTRACT = "contract", "Contract"
        ADDENDUM = "addendum", "Addendum"

    business = models.ForeignKey("businesses.Business", on_delete=models.PROTECT, related_name="payroll_contract_drafts")
    member = models.ForeignKey("businesses.BusinessMember", on_delete=models.SET_NULL, null=True)
    member_number = models.PositiveBigIntegerField()
    revision = models.PositiveIntegerField()
    kind = models.CharField(max_length=10, choices=Kinds.choices)
    number = models.CharField(max_length=120, blank=True)
    signed_on = models.DateField(null=True, blank=True)
    ends_on = models.DateField(null=True, blank=True)
    filename = models.CharField(max_length=255)
    digest = models.CharField(max_length=64)
    attachment = models.OneToOneField("core.FileAttachment", on_delete=models.PROTECT)
    created_by = models.ForeignKey(settings.AUTH_USER_MODEL, on_delete=models.SET_NULL, null=True)
    created_at = models.DateTimeField(auto_now_add=True)

    class Meta:
        ordering = ("-revision",)
        constraints = [
            models.UniqueConstraint(fields=("business", "member_number", "revision"), name="pay_contract_unique_revision"),
            models.UniqueConstraint(fields=("business", "member_number", "digest"), name="pay_contract_unique_file"),
            models.CheckConstraint(condition=Q(member_number__gte=1, revision__gte=1), name="pay_contract_ids_positive"),
            models.CheckConstraint(condition=Q(signed_on__isnull=True) | Q(ends_on__isnull=True) | Q(ends_on__gte=F("signed_on")),
                                   name="pay_contract_ordered_dates"),
        ]
