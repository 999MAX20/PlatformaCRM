from django.conf import settings
from django.db import models
from django.db.models.functions import Lower


class CashRegister(models.Model):
    branch = models.ForeignKey("branches.Branch", on_delete=models.PROTECT)
    name = models.CharField(max_length=100)
    created_at = models.DateTimeField(auto_now_add=True)

    class Meta:
        constraints = [models.UniqueConstraint(Lower("name"), "branch", name="cash_register_unique_name")]


class CashShift(models.Model):
    class States(models.TextChoices):
        OPEN = "open", "Open"
        REVIEW = "review", "Review discrepancy"
        CLOSED = "closed", "Closed"

    register = models.ForeignKey(CashRegister, on_delete=models.PROTECT)
    state = models.CharField(max_length=10, choices=States.choices, default=States.OPEN)
    revision = models.PositiveIntegerField(default=1)
    opened_at = models.DateTimeField(auto_now_add=True)
    opened_by = models.ForeignKey(settings.AUTH_USER_MODEL, on_delete=models.PROTECT, related_name="opened_cash_shifts")
    opening_amount = models.DecimalField(max_digits=14, decimal_places=2)
    counted_at = models.DateTimeField(null=True)
    counted_by = models.ForeignKey(settings.AUTH_USER_MODEL, on_delete=models.PROTECT, null=True, related_name="counted_cash_shifts")
    counted_amount = models.DecimalField(max_digits=14, decimal_places=2, null=True)
    expected_amount = models.DecimalField(max_digits=16, decimal_places=2, null=True)
    discrepancy_reason = models.CharField(max_length=300, blank=True)
    closed_at = models.DateTimeField(null=True)
    closed_by = models.ForeignKey(settings.AUTH_USER_MODEL, on_delete=models.PROTECT, null=True, related_name="closed_cash_shifts")

    class Meta:
        constraints = [
            models.UniqueConstraint(fields=["register"], condition=models.Q(closed_at__isnull=True), name="cash_register_one_open_shift"),
            models.CheckConstraint(condition=models.Q(opening_amount__gte=0, revision__gte=1), name="cash_positive_opening"),
            models.CheckConstraint(condition=(
                models.Q(state="open", counted_at__isnull=True, counted_amount__isnull=True, expected_amount__isnull=True,
                         counted_by__isnull=True, closed_at__isnull=True, closed_by__isnull=True)
                | models.Q(state="review", counted_at__isnull=False, counted_amount__gte=0, counted_amount__isnull=False,
                           expected_amount__isnull=False, counted_by__isnull=False, closed_at__isnull=True, closed_by__isnull=True)
                | models.Q(state="closed", counted_at__isnull=False, counted_amount__gte=0, counted_amount__isnull=False,
                           expected_amount__isnull=False, counted_by__isnull=False, closed_at__isnull=False, closed_by__isnull=False)
            ), name="cash_shift_state_matches_count"),
        ]


class CashShiftPayment(models.Model):
    shift = models.ForeignKey(CashShift, on_delete=models.PROTECT, related_name="payment_links")
    payment = models.OneToOneField("payments.Payment", on_delete=models.PROTECT, related_name="cash_shift_link")
    linked_at = models.DateTimeField(auto_now_add=True)
    linked_by = models.ForeignKey(settings.AUTH_USER_MODEL, on_delete=models.PROTECT)
