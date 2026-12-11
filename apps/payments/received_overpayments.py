"""Record confirmed money and preserve any excess for explicit review."""
from decimal import Decimal
from uuid import uuid5
from zoneinfo import ZoneInfo

from django.db import transaction
from django.shortcuts import get_object_or_404
from django.utils import timezone
from rest_framework.exceptions import PermissionDenied, ValidationError

from apps.businesses.access import Actions, Resources, assert_can, can_view_sensitive_field
from apps.businesses.models import Business
from apps.core.audit import write_actor_audit_log
from apps.core.domain_errors import InvalidTransition
from apps.core.idempotency import CRMCommandResult, run_idempotent_crm_command
from apps.core.models import AuditLog

from .financial_events import record_plan_allocation_event
from .models import Payment, PaymentRemainderReview, PlanAllocation
from .period_models import FinancialPeriod
from .plan_balances import refundable
from .posted_facts import posted_facts_until
from .selectors import payment_business, payment_queryset
from .services import record_payment
from .standalone_advances import standalone_visit_scope
from .visit_calculations import visit_debt


@transaction.atomic
def record_confirmed_receipts(actor, business_id, appointment_id, data):
    business, visit = standalone_visit_scope(actor, business_id, appointment_id)
    Business.objects.select_for_update().get(pk=business.pk)
    business, visit = standalone_visit_scope(actor, business_id, appointment_id)
    assert_can(actor, business, Resources.PAYMENTS, Actions.CREATE)

    def post():
        remaining = visit_debt(actor, business.pk, visit.pk)
        available_debt = Decimal(remaining) if remaining is not None else Decimal("0.00")
        day = data["occurred_at"].astimezone(ZoneInfo(business.timezone)).date()
        closed = FinancialPeriod.objects.filter(business=business, closed_at__isnull=False,
                                                start__lte=day, end__gt=day).exists()
        payments = []
        debt_applied = Decimal("0.00")
        excess = Decimal("0.00")
        for index, row in enumerate(data["payments"]):
            amount, method, reference = row["amount"], row["method"], row["reference"]
            normalized = reference.casefold()
            if len(normalized) > 250:
                raise ValidationError({"reference": "Enter a shorter receipt reference."})
            if Payment.objects.filter(business=business, method=method, confirmed_reference=normalized).exists():
                raise InvalidTransition("This receipt reference is already recorded. Check the original payment.")
            applied = min(amount, available_debt) if not closed else Decimal("0.00")
            kept = amount - applied
            context = {"appointment": visit.pk} if not kept else {"advance_branch": visit.branch_id}
            receipt, _ = record_payment(actor=actor, data={
                "business": business.pk, "client": visit.client_id, "currency": business.currency,
                "occurred_at": data["occurred_at"], "method": method, "amount": amount,
                "confirmed_reference": normalized, "note": reference,
                "submission_id": uuid5(data["submission_id"], f"confirmed-receipt:{index}"), **context,
            })
            if kept:
                review = PaymentRemainderReview.objects.create(receipt=receipt, appointment=visit, amount=kept)
                if applied:
                    allocation = PlanAllocation.objects.create(receipt=receipt, appointment=visit, amount=applied,
                                                               actor=actor, basis=reference)
                    record_plan_allocation_event(allocation)
                write_actor_audit_log(actor=actor, business=business, action=AuditLog.Actions.CREATE, instance=review,
                    metadata={"kind": "confirmed_receipt_pending_review", "payment": receipt.pk, "appointment": visit.pk})
            payments.append(receipt.pk)
            available_debt -= applied
            debt_applied += applied
            excess += kept
        return CRMCommandResult(data={"payment_ids": payments, "applied": format(debt_applied, ".2f"),
            "pending": format(excess, ".2f"),
            "remaining": format(available_debt, ".2f") if remaining is not None else None},
            status_code=201, resource=visit)

    result = run_idempotent_crm_command(business=business, actor=actor, action="payment.confirmed_receipts",
        idempotency_key=str(data["submission_id"]), payload={"appointment": visit.pk, **data}, operation=post)
    ids = result.data["payment_ids"]
    if payment_queryset(actor, business).filter(pk__in=ids).count() != len(ids):
        raise PermissionDenied("The original payments must remain visible to the cashier.")
    return result


@transaction.atomic
def keep_received_remainder(actor, business_id, payment_id, *, basis, key):
    business = payment_business(actor, business_id, Actions.MANAGE)
    if not can_view_sensitive_field(actor, business, Resources.PAYMENTS, "amount"):
        raise PermissionDenied("Financial field access is required.")
    Business.objects.select_for_update().get(pk=business.pk)
    receipt = get_object_or_404(payment_queryset(actor, business), pk=payment_id)
    assert_can(actor, business, Resources.PAYMENTS, Actions.MANAGE, obj=receipt)
    review = get_object_or_404(PaymentRemainderReview, receipt=receipt, appointment__business=business)

    def keep():
        day = timezone.localdate(timezone=ZoneInfo(business.timezone))
        if not posted_facts_until(business, day).filter(payment=receipt, kind=Payment.Kinds.RECEIPT).exists():
            raise InvalidTransition("Reconcile and post the original receipt before accepting the advance.")
        amount = refundable(receipt)
        if review.accepted_at or amount <= 0:
            raise InvalidTransition("There is no pending balance to keep as an advance.")
        review.accepted_at = timezone.now()
        review.accepted_by = actor
        review.consent_basis = basis
        review.save(update_fields=["accepted_at", "accepted_by", "consent_basis"])
        write_actor_audit_log(actor=actor, business=business, action=AuditLog.Actions.UPDATE, instance=review,
            metadata={"kind": "confirmed_receipt_remainder_accepted", "payment": receipt.pk})
        return CRMCommandResult(data={"id": receipt.pk, "available": format(amount, ".2f")}, status_code=200,
                                resource=receipt)

    return run_idempotent_crm_command(business=business, actor=actor, action="payment.confirmed_receipt_keep",
        idempotency_key=key, payload={"payment": receipt.pk, "basis": basis}, operation=keep)
