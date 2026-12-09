from django.conf import settings
from django.db import models


class PayrollFixedTermsDraft(models.Model):
    class Bases(models.TextChoices):
        GROSS = "gross", "Gross"
        NET = "net", "Net"

    business = models.ForeignKey("businesses.Business", on_delete=models.PROTECT)
    member = models.ForeignKey("businesses.BusinessMember", on_delete=models.SET_NULL, null=True)
    member_number = models.PositiveBigIntegerField()
    revision = models.PositiveIntegerField()
    fixed_amount = models.DecimalField(max_digits=14, decimal_places=2)
    basis = models.CharField(max_length=5, choices=Bases.choices)
    effective_on = models.DateField()
    reason = models.CharField(max_length=300)
    created_at = models.DateTimeField(auto_now_add=True)
    created_by = models.ForeignKey(settings.AUTH_USER_MODEL, on_delete=models.SET_NULL, null=True)

    class Meta:
        ordering = ("-revision",)
        constraints = [
            models.UniqueConstraint(fields=("business", "member_number", "revision"), name="payroll_fixed_terms_version"),
            models.CheckConstraint(condition=models.Q(member_number__gte=1, revision__gte=1, fixed_amount__gte=0),
                                   name="payroll_fixed_terms_values"),
            models.CheckConstraint(condition=models.Q(member__isnull=True) | models.Q(member=models.F("member_number")),
                                   name="payroll_fixed_terms_member"),
            models.CheckConstraint(condition=models.Q(basis__in=("gross", "net")), name="payroll_fixed_terms_basis"),
        ]
