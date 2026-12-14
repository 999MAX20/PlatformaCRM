from decimal import Decimal
from zoneinfo import ZoneInfo

from django.conf import settings
from django.db import models, transaction
from django.shortcuts import get_object_or_404
from django.utils import timezone
from rest_framework.exceptions import PermissionDenied, ValidationError

from apps.branches.access import assert_branch_access
from apps.businesses.access import Actions, Resources, assert_can, can, can_view_sensitive_field
from apps.businesses.models import Business
from apps.core.audit import write_actor_audit_log
from apps.core.domain_errors import InvalidTransition
from apps.core.idempotency import CRMCommandResult, run_idempotent_crm_command
from apps.core.models import AuditLog
from apps.scheduling.models import Appointment, VisitPlanStep

from .financial_events import record_plan_allocation_event
from .models import Payment, PlanAllocation
from .plan_balances import refundable
from .posted_facts import posted_facts_until
from .selectors import payment_business, payment_queryset, visible_entities
from .visit_calculations import read_visit_calculation, visit_debt


def standalone_visit_scope(actor, business_id, appointment_id):
    business = payment_business(actor, business_id)
    if (not settings.DENTAL_FINANCIAL_EVENTS_ENABLED or business.business_type != "dentistry"
            or business.currency != "KZT" or business.financial_source_mode != "manual"
            or not can_view_sensitive_field(actor, business, Resources.PAYMENTS, "amount")):
        raise PermissionDenied("Standalone advances require manual dental finances in KZT.")
    visit = get_object_or_404(visible_entities(Appointment, actor, business, Resources.APPOINTMENTS),
        pk=appointment_id, status="completed", is_archived=False, client__is_archived=False, branch__isnull=False)
    assert_branch_access(actor, business, visit.branch, active=True)
    if VisitPlanStep.objects.filter(appointment=visit).exists():
        raise InvalidTransition("Use the plan to settle this visit.")
    return business, visit


def _sources(actor, business, visit):
    day = timezone.localdate(timezone=ZoneInfo(business.timezone))
    return payment_queryset(actor, business).filter(client_id=visit.client_id, advance_branch_id=visit.branch_id,
        kind=Payment.Kinds.RECEIPT, source="manual", currency="KZT", plan__isnull=True, plan_attachment__isnull=True,
        financialevent__business=business, financialevent__branch_id=visit.branch_id,
        financialevent__kind=Payment.Kinds.RECEIPT, financialevent__amount=models.F("amount"),
        financialevent__in=posted_facts_until(business, day))


def _row(allocation):
    return {"id": allocation.pk, "receipt": allocation.receipt_id, "appointment": allocation.appointment_id,
            "amount": format(allocation.amount, ".2f")}


def _available_for_allocation(sources):
    return sources.filter(models.Q(remainder_review__isnull=True)
                          | models.Q(remainder_review__accepted_at__isnull=False))


def advance_options(actor, business_id, appointment_id):
    business, visit = standalone_visit_scope(actor, business_id, appointment_id)
    sources = _sources(actor, business, visit)
    calculation = read_visit_calculation(actor=actor, business_id=business.pk, appointment_id=visit.pk)
    remaining = calculation.get("remaining")
    options = []
    if remaining and Decimal(remaining) > 0 and can(actor, business, Resources.PAYMENTS, Actions.CREATE).allowed:
        for receipt in _available_for_allocation(sources).order_by("-occurred_at", "-pk"):
            available = refundable(receipt)
            if available > 0 and can(actor, business, Resources.PAYMENTS, Actions.CREATE, obj=receipt).allowed:
                options.append({"id": receipt.pk, "available": format(available, ".2f"), "occurred_at": receipt.occurred_at})
    allocations = PlanAllocation.objects.filter(appointment=visit, terms__isnull=True, receipt__in=sources,
        reversal_of__isnull=True, reversal__isnull=True).select_related("receipt").order_by("-pk")
    reversible = [_row(item) for item in allocations
                  if can(actor, business, Resources.PAYMENTS, Actions.MANAGE, obj=item.receipt).allowed]
    return {"remaining": remaining, "receipts": options, "reversible": reversible}


@transaction.atomic
def change_advance(actor, business_id, appointment_id, *, key, data):
    business, visit = standalone_visit_scope(actor, business_id, appointment_id)
    Business.objects.select_for_update().get(pk=business.pk)
    business, visit = standalone_visit_scope(actor, business_id, appointment_id)
    sources = _sources(actor, business, visit)
    reversal = None
    if "allocation" in data:
        reversal = get_object_or_404(PlanAllocation.objects.select_related("receipt"),
            pk=data["allocation"], appointment=visit, receipt__in=sources, terms__isnull=True, reversal_of__isnull=True)
        receipt = reversal.receipt
        assert_can(actor, business, Resources.PAYMENTS, Actions.MANAGE, obj=receipt)
    else:
        receipt = get_object_or_404(_available_for_allocation(sources), pk=data["receipt"])
        assert_can(actor, business, Resources.PAYMENTS, Actions.CREATE, obj=receipt)

    def change():
        if reversal:
            if PlanAllocation.objects.filter(reversal_of=reversal).exists():
                raise InvalidTransition("This advance allocation has already been reversed.")
            amount = reversal.amount
        else:
            available = refundable(receipt)
            remaining = visit_debt(actor, business.pk, visit.pk)
            if (remaining is None or Decimal(remaining) != data["expected_debt"]
                    or available != data["expected_available"]):
                raise InvalidTransition("The advance or visit balance changed.")
            amount = data["amount"]
            if amount > min(available, Decimal(remaining)):
                raise ValidationError({"amount": "The amount exceeds the advance or visit debt."})
        allocation = PlanAllocation.objects.create(receipt=receipt, appointment=visit, amount=amount,
            reversal_of=reversal, actor=actor, basis=data["basis"])
        record_plan_allocation_event(allocation)
        write_actor_audit_log(actor=actor, business=business, action=AuditLog.Actions.CREATE, instance=allocation,
            metadata={"kind": "standalone_advance_reversed" if reversal else "standalone_advance_applied",
                      "receipt": receipt.pk, "appointment": visit.pk, "reversal_of": reversal.pk if reversal else None})
        return CRMCommandResult(data=_row(allocation), status_code=201, resource=allocation)

    return run_idempotent_crm_command(business=business, actor=actor, action="payment.standalone_advance",
        idempotency_key=key, payload={"appointment": visit.pk, **data}, operation=change)
