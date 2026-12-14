from django.conf import settings
from django.db import models
from django.utils import timezone

from .bank_tariff_models import BankTariff, BankTariffDraft  # noqa: F401 — register tariff models
from .cash_models import CashRegister, CashShift, CashShiftPayment  # noqa: F401 — register cash models
from .finance_account_models import FinanceAccount  # noqa: F401 — register finance account model
from .finance_expense_models import ExpenseCategory, FinanceExpenseDraft  # noqa: F401
from .finance_transfer_models import FinanceTransferDraft  # noqa: F401
from .budget_models import BudgetForecastLine, BudgetScenario, BudgetScenarioDraft  # noqa: F401
from .kpi_rule_models import KPIRewardRule, KPIRewardRuleDraft  # noqa: F401
from .kpi_attribution_models import KPIAttributionRevision, KPIAttributionShare  # noqa: F401
from .payroll_terms_models import PayrollFixedTermsDraft  # noqa: F401
from .payroll_contract_models import PayrollContractDraft  # noqa: F401
from .period_models import ClosedFinancialPeriodFact, FinancialPeriod, LateFinancialPosting  # noqa: F401
from .receivable_term_models import ReceivableTermRevision  # noqa: F401
from .reconciliation_models import ReconciliationInput  # noqa: F401
from .tax_rule_models import TaxRule, TaxRuleDraft  # noqa: F401


class Payment(models.Model):
    class Kinds(models.TextChoices):
        RECEIPT = "receipt", "Receipt"
        REFUND = "refund", "Refund"

    class Methods(models.TextChoices):
        CASH = "cash", "Cash"
        CARD = "card", "Card"
        TRANSFER = "transfer", "Bank transfer"
        OTHER = "other", "Other"

    business = models.ForeignKey("businesses.Business", on_delete=models.PROTECT, related_name="client_payments")
    client = models.ForeignKey("clients.Client", on_delete=models.PROTECT, related_name="payments")
    deal = models.ForeignKey("crm.Deal", null=True, blank=True, on_delete=models.PROTECT, related_name="payments")
    appointment = models.ForeignKey("scheduling.Appointment", null=True, blank=True, on_delete=models.PROTECT, related_name="payments")
    plan = models.ForeignKey("scheduling.VisitPlan", null=True, blank=True, on_delete=models.PROTECT, related_name="payments")
    advance_branch = models.ForeignKey("branches.Branch", null=True, blank=True, on_delete=models.PROTECT,
                                       related_name="patient_advance_payments")
    original = models.ForeignKey("self", null=True, blank=True, on_delete=models.PROTECT, related_name="refunds")
    kind = models.CharField(max_length=16, choices=Kinds.choices)
    amount = models.DecimalField(max_digits=14, decimal_places=2)
    refunded_amount = models.DecimalField(max_digits=14, decimal_places=2, default=0)
    currency = models.CharField(max_length=8)
    occurred_at = models.DateTimeField()
    method = models.CharField(max_length=16, choices=Methods.choices)
    source = models.CharField(max_length=24, default="manual", editable=False)
    note = models.CharField(max_length=1000, blank=True)
    confirmed_reference = models.CharField(max_length=250, blank=True)
    reason = models.CharField(max_length=500, blank=True)
    created_by = models.ForeignKey(settings.AUTH_USER_MODEL, null=True, on_delete=models.SET_NULL, related_name="recorded_client_payments")
    created_at = models.DateTimeField(auto_now_add=True)
    submission_id = models.UUIDField()
    request_hash = models.CharField(max_length=64, editable=False)

    class Meta:
        ordering = ["-occurred_at", "-id"]
        indexes = [
            models.Index(fields=["business", "occurred_at", "id"]),
            models.Index(fields=["business", "client", "occurred_at"]),
        ]
        constraints = [
            models.UniqueConstraint(fields=["business", "submission_id"], name="payment_submission_unique"),
            models.UniqueConstraint(fields=["business", "method", "confirmed_reference"],
                condition=~models.Q(confirmed_reference=""), name="payment_confirmed_reference_unique"),
            models.CheckConstraint(condition=models.Q(amount__gt=0), name="payment_amount_positive"),
            models.CheckConstraint(condition=models.Q(refunded_amount__gte=0, refunded_amount__lte=models.F("amount")), name="payment_refund_bounded"),
            models.CheckConstraint(condition=(models.Q(kind="receipt", original__isnull=True) | models.Q(kind="refund", original__isnull=False, refunded_amount=0)), name="payment_original_matches_kind"),
            models.CheckConstraint(condition=(models.Q(deal__isnull=True) | models.Q(appointment__isnull=True)), name="payment_single_link"),
            models.CheckConstraint(condition=(models.Q(advance_branch__isnull=True) |
                (models.Q(deal__isnull=True, appointment__isnull=True) &
                 (models.Q(kind="refund") | models.Q(plan__isnull=True)))), name="payment_patient_advance_standalone"),
        ]


class PaymentRemainderReview(models.Model):
    receipt = models.OneToOneField(Payment, on_delete=models.PROTECT, related_name="remainder_review")
    appointment = models.ForeignKey("scheduling.Appointment", on_delete=models.PROTECT)
    amount = models.DecimalField(max_digits=14, decimal_places=2)
    accepted_at = models.DateTimeField(null=True)
    accepted_by = models.ForeignKey(settings.AUTH_USER_MODEL, null=True, on_delete=models.SET_NULL)
    consent_basis = models.CharField(max_length=500, blank=True)

    class Meta:
        constraints = [
            models.CheckConstraint(condition=models.Q(amount__gt=0), name="payment_review_amount_positive"),
            models.CheckConstraint(condition=(
                models.Q(accepted_at__isnull=True, consent_basis="") |
                (models.Q(accepted_at__isnull=False) & ~models.Q(consent_basis=""))
            ), name="payment_review_acceptance_has_basis"),
        ]


class PlanTerms(models.Model):
    plan = models.ForeignKey("scheduling.VisitPlan", on_delete=models.PROTECT, related_name="payment_terms")
    revision = models.PositiveIntegerField()
    mode = models.CharField(max_length=16, choices=[("package", "Package"), ("per_visit", "Per visit")])
    currency = models.CharField(max_length=8)
    total = models.DecimalField(max_digits=14, decimal_places=2)
    lines = models.JSONField()
    composition = models.JSONField()
    previous = models.ForeignKey("self", null=True, on_delete=models.PROTECT)
    reason = models.CharField(max_length=500)
    consent = models.BooleanField()
    actor = models.ForeignKey(settings.AUTH_USER_MODEL, null=True, on_delete=models.SET_NULL)
    created_at = models.DateTimeField(auto_now_add=True)

    class Meta:
        constraints = [
            models.UniqueConstraint(fields=["plan", "revision"], name="plan_terms_revision_unique"),
            models.CheckConstraint(condition=models.Q(total__gte=0), name="plan_terms_total_nonnegative"),
        ]


class VisitCalculation(models.Model):
    appointment = models.OneToOneField("scheduling.Appointment", on_delete=models.PROTECT, related_name="visit_calculation")
    source = models.ForeignKey("medical.MedicalEncounterRevision", on_delete=models.PROTECT)
    currency = models.CharField(max_length=8)
    total = models.DecimalField(max_digits=14, decimal_places=2)
    lines = models.JSONField()
    confirmed_by = models.ForeignKey(settings.AUTH_USER_MODEL, on_delete=models.PROTECT)
    confirmed_at = models.DateTimeField(auto_now_add=True)

    class Meta:
        constraints = [models.CheckConstraint(condition=models.Q(total__gte=0), name="visit_calculation_total_nonnegative")]


class VisitPriceCorrection(models.Model):
    calculation = models.ForeignKey(VisitCalculation, on_delete=models.PROTECT, related_name="price_corrections")
    previous_total = models.DecimalField(max_digits=14, decimal_places=2)
    new_total = models.DecimalField(max_digits=14, decimal_places=2)
    reason = models.CharField(max_length=500)
    actor = models.ForeignKey(settings.AUTH_USER_MODEL, on_delete=models.PROTECT)
    created_at = models.DateTimeField(default=timezone.now)

    class Meta:
        constraints = [
            models.CheckConstraint(
                condition=models.Q(new_total__gte=0, new_total__lt=models.F("previous_total")) & ~models.Q(reason=""),
                name="visit_price_correction_reduces_total",
            ),
        ]


class BookingPriceBasis(models.Model):
    appointment = models.OneToOneField("scheduling.Appointment", on_delete=models.PROTECT)
    service = models.ForeignKey("services.Service", on_delete=models.PROTECT)
    amount = models.DecimalField(max_digits=10, decimal_places=2)
    currency = models.CharField(max_length=8)
    created_at = models.DateTimeField(auto_now_add=True)

    class Meta:
        constraints = [models.CheckConstraint(condition=models.Q(amount__gte=0), name="booking_price_basis_nonnegative")]


class FinancialEvent(models.Model):
    class Kinds(models.TextChoices):
        RECEIPT = "receipt", "Manual receipt"
        REFUND = "refund", "Manual refund"
        EXPENSE = "expense", "Manual cash expense"
        CHARGE = "charge", "Recognized visit charge"
        BOOKED_CHARGE = "booked_charge", "Recognized booked visit price"
        PLAN_CHARGE = "plan_charge", "Recognized plan visit charge"
        PLAN_CHARGE_REVERSED = "plan_charge_reversal", "Reversed plan visit charge"
        VISIT_PRICE_REDUCTION = "visit_price_reduction", "Reduced standalone visit charge"
        ALLOCATION = "allocation", "Applied advance"
        ALLOCATION_REVERSED = "allocation_reversal", "Reversed applied advance"

    business = models.ForeignKey("businesses.Business", on_delete=models.PROTECT)
    branch = models.ForeignKey("branches.Branch", null=True, on_delete=models.PROTECT)
    payment = models.OneToOneField(Payment, null=True, on_delete=models.PROTECT)
    expense = models.OneToOneField(FinanceExpenseDraft, null=True, on_delete=models.PROTECT)
    calculation = models.OneToOneField(VisitCalculation, null=True, on_delete=models.PROTECT)
    booking_basis = models.OneToOneField(BookingPriceBasis, null=True, on_delete=models.PROTECT)
    allocation = models.OneToOneField("PlanAllocation", null=True, on_delete=models.PROTECT)
    plan_step = models.OneToOneField("scheduling.VisitPlanStep", null=True, on_delete=models.PROTECT)
    plan_terms = models.ForeignKey(PlanTerms, null=True, on_delete=models.PROTECT)
    encounter_version = models.ForeignKey("medical.MedicalEncounterRevision", null=True, on_delete=models.PROTECT)
    completion_correction = models.OneToOneField("PlanCompletionCorrection", null=True, on_delete=models.PROTECT)
    visit_price_correction = models.OneToOneField(VisitPriceCorrection, null=True, on_delete=models.PROTECT)
    reverses_charge = models.OneToOneField("self", null=True, on_delete=models.PROTECT)
    kind = models.CharField(max_length=24, choices=Kinds.choices)
    amount = models.DecimalField(max_digits=14, decimal_places=2)
    currency = models.CharField(max_length=8)
    business_timezone = models.CharField(max_length=64)
    service_ended_at = models.DateTimeField(null=True)
    occurred_at = models.DateTimeField()
    effective_date = models.DateField()
    recorded_at = models.DateTimeField(auto_now_add=True)
    actor = models.ForeignKey(settings.AUTH_USER_MODEL, null=True, on_delete=models.SET_NULL)
    correlation_id = models.CharField(max_length=64)
    event_version = models.PositiveIntegerField(default=1)

    class Meta:
        indexes = [models.Index(fields=["business", "effective_date", "branch"], name="finance_event_business_day")]
        constraints = [
            models.CheckConstraint(name="finance_event_source_matches_kind", condition=(
                models.Q(kind__in=("receipt", "refund"), payment__isnull=False, calculation__isnull=True,
                         allocation__isnull=True, plan_step__isnull=True, completion_correction__isnull=True,
                         service_ended_at__isnull=True, amount__gt=0)
                | models.Q(kind="charge", payment__isnull=True, calculation__isnull=False,
                           allocation__isnull=True, plan_step__isnull=True, completion_correction__isnull=True,
                           service_ended_at__isnull=False, amount__gte=0)
                | models.Q(kind="booked_charge", payment__isnull=True, calculation__isnull=True,
                           allocation__isnull=True, plan_step__isnull=True, completion_correction__isnull=True,
                           service_ended_at__isnull=False, amount__gte=0)
                | models.Q(kind__in=("allocation", "allocation_reversal"), payment__isnull=True,
                           calculation__isnull=True, allocation__isnull=False, plan_step__isnull=True,
                           completion_correction__isnull=True, service_ended_at__isnull=True, amount__gt=0)
                | models.Q(kind="plan_charge", payment__isnull=True, calculation__isnull=True,
                           allocation__isnull=True, plan_step__isnull=False, completion_correction__isnull=True,
                           service_ended_at__isnull=False, amount__gte=0)
                | models.Q(kind="plan_charge_reversal", payment__isnull=True, calculation__isnull=True,
                           allocation__isnull=True, plan_step__isnull=True, completion_correction__isnull=False,
                           service_ended_at__isnull=False, amount__gte=0)
                | models.Q(kind="visit_price_reduction", payment__isnull=True, calculation__isnull=True,
                           allocation__isnull=True, plan_step__isnull=True, completion_correction__isnull=True,
                           service_ended_at__isnull=False, amount__gt=0)
                | models.Q(kind="expense", expense__isnull=False, branch__isnull=False, payment__isnull=True,
                           calculation__isnull=True, allocation__isnull=True, plan_step__isnull=True,
                           completion_correction__isnull=True, service_ended_at__isnull=True, amount__gt=0)
            )),
            models.CheckConstraint(name="finance_expense_matches_kind", condition=(
                models.Q(kind="expense", expense__isnull=False) | (~models.Q(kind="expense") & models.Q(expense__isnull=True))
            )),
            models.CheckConstraint(name="finance_visit_reduction_matches_kind", condition=(
                models.Q(kind="visit_price_reduction", visit_price_correction__isnull=False)
                | (~models.Q(kind="visit_price_reduction") & models.Q(visit_price_correction__isnull=True))
            )),
            models.CheckConstraint(name="finance_plan_charge_details_match_kind", condition=(
                models.Q(kind="plan_charge", plan_terms__isnull=False,
                         encounter_version__isnull=False, reverses_charge__isnull=True)
                | models.Q(kind="booked_charge", plan_terms__isnull=True,
                           encounter_version__isnull=False, reverses_charge__isnull=True)
                | models.Q(kind="plan_charge_reversal", plan_terms__isnull=True,
                           encounter_version__isnull=True, reverses_charge__isnull=False)
                | (~models.Q(kind__in=("plan_charge", "plan_charge_reversal", "booked_charge"))
                   & models.Q(plan_terms__isnull=True, encounter_version__isnull=True, reverses_charge__isnull=True))
            )),
            models.CheckConstraint(name="finance_booking_basis_matches_kind", condition=(
                models.Q(kind="booked_charge", booking_basis__isnull=False)
                | (~models.Q(kind="booked_charge") & models.Q(booking_basis__isnull=True))
            )),
        ]


class PlanAllocation(models.Model):
    receipt = models.ForeignKey(Payment, on_delete=models.PROTECT, related_name="allocations")
    terms = models.ForeignKey(PlanTerms, null=True, on_delete=models.PROTECT, related_name="allocations")
    appointment = models.ForeignKey("scheduling.Appointment", on_delete=models.PROTECT, related_name="payment_allocations")
    amount = models.DecimalField(max_digits=14, decimal_places=2)
    basis = models.CharField(max_length=500, blank=True)
    reversal_of = models.OneToOneField("self", null=True, on_delete=models.PROTECT, related_name="reversal")
    actor = models.ForeignKey(settings.AUTH_USER_MODEL, null=True, on_delete=models.SET_NULL)
    created_at = models.DateTimeField(auto_now_add=True)

    class Meta:
        constraints = [
            models.CheckConstraint(condition=models.Q(amount__gt=0), name="plan_allocation_positive"),
            models.CheckConstraint(condition=models.Q(terms__isnull=False) | ~models.Q(basis=""),
                                   name="standalone_allocation_has_basis"),
        ]


class PlanRemainderDecision(models.Model):
    plan = models.ForeignKey("scheduling.VisitPlan", on_delete=models.PROTECT, related_name="remainder_decisions")
    receipt = models.ForeignKey(Payment, on_delete=models.PROTECT, related_name="remainder_decisions")
    amount = models.DecimalField(max_digits=14, decimal_places=2)
    choice = models.CharField(max_length=8, choices=[("retain", "Retain"), ("refund", "Refund"), ("reuse", "Reuse")])
    refund = models.OneToOneField(Payment, null=True, on_delete=models.PROTECT, related_name="remainder_decision")
    reason = models.CharField(max_length=500)
    consent = models.BooleanField()
    actor = models.ForeignKey(settings.AUTH_USER_MODEL, null=True, on_delete=models.SET_NULL)
    created_at = models.DateTimeField(auto_now_add=True)

    class Meta:
        constraints = [models.CheckConstraint(condition=models.Q(amount__gt=0), name="plan_remainder_positive")]


class PlanCreditTransfer(models.Model):
    receipt = models.ForeignKey(Payment, on_delete=models.PROTECT, related_name="credit_transfers")
    source_plan = models.ForeignKey("scheduling.VisitPlan", on_delete=models.PROTECT, related_name="outgoing_credit")
    target_plan = models.ForeignKey("scheduling.VisitPlan", on_delete=models.PROTECT, related_name="incoming_credit")
    amount = models.DecimalField(max_digits=14, decimal_places=2)
    reason = models.CharField(max_length=500)
    actor = models.ForeignKey(settings.AUTH_USER_MODEL, null=True, on_delete=models.SET_NULL)
    created_at = models.DateTimeField(auto_now_add=True)

    class Meta:
        constraints = [
            models.CheckConstraint(condition=models.Q(amount__gt=0), name="plan_credit_positive"),
            models.CheckConstraint(condition=~models.Q(source_plan=models.F("target_plan")), name="plan_credit_different_plans"),
        ]


class PlanLegacyAttachment(models.Model):
    receipt = models.OneToOneField(Payment, on_delete=models.PROTECT, related_name="plan_attachment")
    plan = models.ForeignKey("scheduling.VisitPlan", on_delete=models.PROTECT, related_name="legacy_attachments")
    amount = models.DecimalField(max_digits=14, decimal_places=2)
    refunded_before = models.DecimalField(max_digits=14, decimal_places=2)
    reason = models.CharField(max_length=500)
    actor = models.ForeignKey(settings.AUTH_USER_MODEL, null=True, on_delete=models.SET_NULL)
    created_at = models.DateTimeField(auto_now_add=True)

    class Meta:
        constraints = [models.CheckConstraint(condition=models.Q(amount__gt=0), name="plan_attachment_positive")]


class PlanCompletionCorrection(models.Model):
    step = models.OneToOneField("scheduling.VisitPlanStep", on_delete=models.PROTECT, related_name="completion_correction")
    terms = models.ForeignKey(PlanTerms, on_delete=models.PROTECT, related_name="completion_corrections")
    replacement = models.OneToOneField("scheduling.VisitPlanStep", null=True, on_delete=models.PROTECT, related_name="replaces_correction")
    removed_price = models.DecimalField(max_digits=14, decimal_places=2)
    released_amount = models.DecimalField(max_digits=14, decimal_places=2)
    reason = models.CharField(max_length=500)
    actor = models.ForeignKey(settings.AUTH_USER_MODEL, null=True, on_delete=models.SET_NULL)
    created_at = models.DateTimeField(auto_now_add=True)
