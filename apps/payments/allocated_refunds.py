"""Refund a confirmed part of one allocation while preserving the visit charge."""

from uuid import uuid4

from django.db import transaction
from django.db.models import Exists, F, OuterRef
from django.shortcuts import get_object_or_404
from django.utils import timezone
from rest_framework.exceptions import ValidationError

from apps.businesses.access import Actions, Resources, assert_can, can
from apps.businesses.models import Business
from apps.core.domain_errors import InvalidTransition
from apps.core.idempotency import CRMCommandResult, canonical_request_hash, run_idempotent_crm_command
from apps.scheduling.models import Appointment, VisitPlan
from apps.scheduling.plan_access import assert_plan_change
from apps.scheduling.plan_services import _effect
from .models import Payment, PlanAllocation, PlanCreditTransfer, PlanRemainderDecision
from .plan_balances import ZERO, assert_plan_money, net_allocated
from .plan_pricing import money
from .plan_services import post_plan_allocation, require_current_terms
from .selectors import payment_queryset
from .services import record_payment


def _authorize(plan, actor):
    assert_plan_change(plan, actor)
    assert_plan_money(plan, actor, Actions.MANAGE)
    assert_can(actor, plan.business, Resources.PAYMENTS, Actions.REFUND)


def _available_plan(plan):
    if (plan.business.business_type != Business.BusinessTypes.DENTISTRY or plan.is_archived
            or plan.client.is_archived or plan.terminated_at):
        raise InvalidTransition("Select an active dental treatment plan.")
    return require_current_terms(plan)


def _eligible_allocations(plan, actor, currency):
    transfers = PlanCreditTransfer.objects.filter(receipt_id=OuterRef("receipt_id"))
    retained = PlanRemainderDecision.objects.filter(receipt_id=OuterRef("receipt_id"), choice="retain")
    return PlanAllocation.objects.filter(
        ~Exists(transfers), ~Exists(retained),
        terms__plan=plan, appointment__business=plan.business, appointment__client=plan.client,
        appointment__status=Appointment.Statuses.COMPLETED, appointment__is_archived=False,
        appointment__visit_plan_step__plan=plan, appointment__visit_plan_step__removed_at__isnull=True,
        receipt__in=payment_queryset(actor, plan.business), receipt__plan=plan, receipt__client=plan.client,
        receipt__source="manual", receipt__kind=Payment.Kinds.RECEIPT, receipt__currency=currency,
        reversal_of__isnull=True, reversal__isnull=True,
        amount__lte=F("receipt__amount") - F("receipt__refunded_amount"),
    ).select_related("receipt", "appointment__visit_plan_step").order_by("-pk")


def allocated_refund_options(plan, actor):
    _authorize(plan, actor)
    terms = _available_plan(plan)
    return [row for row in _eligible_allocations(plan, actor, terms.currency)
            if can(actor, plan.business, Resources.PAYMENTS, Actions.REFUND, obj=row.receipt).allowed]


def _check_revision(plan, data):
    if plan.revision != data.get("expected_revision"):
        raise InvalidTransition("The plan changed. Review the refund again.")


def _preview(plan, actor, data):
    _check_revision(plan, data)
    terms = _available_plan(plan)
    allocation = get_object_or_404(_eligible_allocations(plan, actor, terms.currency), pk=data.get("allocation_id"))
    assert_can(actor, plan.business, Resources.PAYMENTS, Actions.REFUND, obj=allocation.receipt)
    amount = money(data.get("amount"), positive=True)
    if amount > allocation.amount:
        raise ValidationError({"amount": "Refund cannot exceed the selected allocation."})
    step_id = allocation.appointment.visit_plan_step.pk
    price = next((money(line["amount"]) for line in terms.lines if line["step"] == step_id), None)
    if price is None:
        raise InvalidTransition("Review the current price of this visit.")
    allocated = net_allocated(PlanAllocation.objects.filter(terms__plan=plan, appointment_id=allocation.appointment_id))
    result = {
        "allocation_id": allocation.pk, "receipt": allocation.receipt_id,
        "appointment": allocation.appointment_id, "currency": terms.currency,
        "amount": str(amount), "allocated_before": str(allocated), "allocated_after": str(allocated - amount),
        "debt_before": str(max(ZERO, price - allocated)), "debt_after": str(max(ZERO, price - allocated + amount)),
    }
    result["preview_hash"] = canonical_request_hash({
        "plan": plan.pk, "revision": plan.revision, "actor": actor.pk, "terms": terms.pk, "refund": result,
        "refunded_amount": allocation.receipt.refunded_amount,
    })
    return allocation, amount, result


def preview_allocated_refund(plan, actor, data):
    _authorize(plan, actor)
    return _preview(plan, actor, data)[2]


@transaction.atomic
def confirm_allocated_refund(plan, actor, data, idempotency_key):
    if not str(idempotency_key or "").strip():
        raise ValidationError({"idempotency_key": "Idempotency-Key is required."})
    business = Business.objects.select_for_update().get(pk=plan.business_id)
    plan = VisitPlan.objects.select_for_update(of=("self",)).select_related("business", "client").get(
        pk=plan.pk, business=business)
    _authorize(plan, actor)
    original = get_object_or_404(PlanAllocation.objects.select_related("receipt"), pk=data.get("allocation_id"),
        terms__plan=plan, receipt__plan=plan, receipt__business=business, receipt__client=plan.client,
        receipt__in=payment_queryset(actor, business))
    assert_can(actor, business, Resources.PAYMENTS, Actions.REFUND, obj=original.receipt)

    def operation():
        reason = str(data.get("reason", "")).strip()
        if data.get("consent") is not True or not reason:
            raise ValidationError({"consent": "Confirm that the money was returned and provide a reason."})
        allocation, amount, preview = _preview(plan, actor, data)
        if preview["preview_hash"] != data.get("preview_hash"):
            raise InvalidTransition("The balance changed. Review the refund again.")

        fields = {"receipt": allocation.receipt, "terms": allocation.terms,
                  "appointment": allocation.appointment, "actor": actor}
        reversal = post_plan_allocation(**fields, amount=allocation.amount, reversal_of=allocation)
        remainder = allocation.amount - amount
        replacement = post_plan_allocation(**fields, amount=remainder) if remainder else None
        refund, _ = record_payment(actor=actor, data={
            "business": business.pk, "original": allocation.receipt_id, "refund_plan": plan.pk,
            "amount": amount, "occurred_at": timezone.now(), "method": allocation.receipt.method,
            "reason": reason, "submission_id": uuid4(),
        }, touch_plan=False)
        plan.revision += 1
        plan.save(update_fields=["revision", "updated_at"])
        _effect(plan, actor, "refund-allocation", reason=reason, details={
            "allocation": allocation.pk, "reversal": reversal.pk,
            "replacement": replacement.pk if replacement else None, "refund": refund.pk,
        })
        return CRMCommandResult(data={}, resource=plan)

    result = run_idempotent_crm_command(business=business, actor=actor, action="visit_plan.refund-allocation",
        idempotency_key=idempotency_key, payload={"plan": plan.pk, "data": data}, operation=operation)
    return plan, result.replayed
