"""Record multiple means of payment that the cashier has already received."""
from decimal import Decimal
from uuid import uuid5

from django.db import transaction
from django.shortcuts import get_object_or_404
from rest_framework.exceptions import PermissionDenied, ValidationError

from apps.branches.access import assert_branch_access
from apps.businesses.access import Actions, Resources, assert_can
from apps.businesses.models import Business
from apps.core.domain_errors import InvalidTransition
from apps.core.idempotency import CRMCommandResult, run_idempotent_crm_command
from apps.scheduling.models import Appointment, VisitPlan, VisitPlanStep
from apps.scheduling.plan_access import assert_plan_change
from apps.scheduling.plan_lifecycle import touch_appointment_plan

from .plan_balances import assert_plan_money
from .selectors import payment_business, payment_queryset, visible_entities
from .services import record_payment


@transaction.atomic
def record_mixed_receipt(*, actor, data):
    business = payment_business(actor, data["business"])
    assert_can(actor, business, Resources.PAYMENTS, Actions.CREATE)
    business = Business.objects.select_for_update().get(pk=business.pk)
    if business.business_type != Business.BusinessTypes.DENTISTRY or data["currency"] != "KZT" or business.currency != "KZT":
        raise ValidationError({"currency": "Use the dental business currency KZT for this receipt."})
    plan = None
    if data.get("plan"):
        plan = get_object_or_404(VisitPlan.objects.select_for_update(), pk=data["plan"], business=business,
                                client_id=data["client"], is_archived=False)
        assert_plan_money(plan, actor, Actions.CREATE)
        assert_plan_change(plan, actor)
    visit = None
    if data.get("appointment"):
        visits = visible_entities(Appointment, actor, business, Resources.APPOINTMENTS)
        visit = get_object_or_404(visits.select_related("branch"), pk=data["appointment"],
                                 client_id=data["client"], is_archived=False)
        if visit.branch_id:
            assert_branch_access(actor, business, visit.branch)
    if plan is None and (visit is None or visit.status != Appointment.Statuses.COMPLETED
                         or VisitPlanStep.objects.filter(appointment=visit).exists()):
        raise InvalidTransition("Select a completed standalone dental visit or an active payment plan.")

    def post_rows():
        if plan is None and business.financial_source_mode == "manual":
            from .visit_calculations import assert_visit_receipt_amount

            amount = sum((row["amount"] for row in data["payments"]), Decimal("0.00"))
            assert_visit_receipt_amount(actor, business, visit, amount, require_balance=True)
        common = {key: value for key, value in data.items() if key not in {"payments", "submission_id"}}
        payment_ids = []
        changed = False
        for position, row in enumerate(data["payments"]):
            identity = uuid5(data["submission_id"], f"mixed-receipt:{business.pk}:{position}")
            payment, replayed = record_payment(actor=actor, data={**common, **row, "submission_id": identity}, touch_plan=False)
            payment_ids.append(payment.pk)
            changed = changed or not replayed
        if changed:
            touch_appointment_plan(plan)
        return CRMCommandResult(data={"payment_ids": payment_ids}, status_code=201, resource=plan or visit)

    result = run_idempotent_crm_command(business=business, actor=actor, action="payment.mixed_receipt",
        idempotency_key=str(data["submission_id"]), payload=data, operation=post_rows)
    ids = result.data["payment_ids"]
    if payment_queryset(actor, business).filter(pk__in=ids).count() != len(ids):
        raise PermissionDenied("Each receipt must remain accessible to the cashier.")
    return result
