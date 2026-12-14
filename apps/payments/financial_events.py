"""Persist new in-scope facts alongside their primary records."""
from zoneinfo import ZoneInfo, ZoneInfoNotFoundError

from django.conf import settings
from django.db import transaction
from django.db.models import F

from apps.businesses.models import Business
from apps.core.domain_errors import InvalidTransition
from apps.medical.models import MedicalEncounterRevision
from apps.scheduling.models import Appointment, VisitPlanStep

from .models import BookingPriceBasis, FinancialEvent, Payment


def _supported(business, currency):
    return (settings.DENTAL_FINANCIAL_EVENTS_ENABLED
            and business.business_type == Business.BusinessTypes.DENTISTRY and currency == "KZT")


def _snapshot(business, *, branch, currency, occurred_at, **fields):
    if branch is not None and branch.business_id != business.pk:
        raise InvalidTransition("The financial fact must use a branch of the same business.")
    try:
        business_zone = ZoneInfo(business.timezone)
    except (ValueError, ZoneInfoNotFoundError) as error:
        raise InvalidTransition("Configure a valid reporting timezone for the business.") from error
    return {
        **fields,
        "business": business,
        "branch": branch,
        "currency": currency,
        "business_timezone": business.timezone,
        "occurred_at": occurred_at,
        "effective_date": occurred_at.astimezone(business_zone).date(),
    }


def capture_booking_price(appointment):
    if (not _supported(appointment.business, appointment.business.currency) or not appointment.service_id
            or appointment.booked_price is None or appointment.status in {Appointment.Statuses.COMPLETED,
                Appointment.Statuses.CANCELLED, Appointment.Statuses.NO_SHOW}):
        return
    BookingPriceBasis.objects.get_or_create(appointment=appointment, defaults={
        "service_id": appointment.service_id, "amount": appointment.booked_price,
        "currency": appointment.business.currency,
    })


def current_booking_price(appointment):
    return BookingPriceBasis.objects.filter(appointment=appointment, amount=appointment.booked_price,
                                           service_id=appointment.service_id).first()


def record_booked_visit_event(visit, *, version, items, service_ended_at, actor):
    if (not settings.DENTAL_FINANCIAL_EVENTS_ENABLED or visit.status != Appointment.Statuses.COMPLETED
            or visit.business.business_type != Business.BusinessTypes.DENTISTRY or not visit.service_id or len(items) != 1):
        return
    if (items[0].get("service_id") != visit.service_id or VisitPlanStep.objects.filter(appointment=visit).exists()):
        return
    basis = current_booking_price(visit)
    if basis is None or not _supported(visit.business, basis.currency):
        return
    FinancialEvent.objects.get_or_create(booking_basis=basis, defaults=_snapshot(
        visit.business, branch=visit.branch, currency=basis.currency, occurred_at=service_ended_at,
        kind=FinancialEvent.Kinds.BOOKED_CHARGE, amount=basis.amount, actor=actor,
        encounter_version=version, service_ended_at=service_ended_at,
        correlation_id=f"booking-price:{basis.pk}",
    ))


@transaction.atomic
def record_manual_payment_event(payment):
    business = payment.business
    if payment.source != "manual" or not _supported(business, payment.currency):
        return
    visit = payment.appointment
    if visit and (visit.business_id != business.pk or visit.client_id != payment.client_id):
        raise InvalidTransition("The payment and visit must belong to the same client and business.")
    fact, _ = FinancialEvent.objects.get_or_create(payment=payment, defaults=_snapshot(
        business, branch=visit.branch if visit else payment.advance_branch, currency=payment.currency,
        occurred_at=payment.occurred_at, kind=payment.kind, amount=payment.amount,
        actor_id=payment.created_by_id, correlation_id=str(payment.submission_id),
    ))
    return fact


@transaction.atomic
def record_recognized_visit_event(calculation):
    visit = calculation.appointment
    business = visit.business
    if not _supported(business, calculation.currency):
        return
    encounter = calculation.source.encounter
    if (encounter.business_id != business.pk or encounter.appointment_id != visit.pk
            or encounter.branch_id != visit.branch_id or not encounter.ended_at
            or encounter.ended_at > calculation.confirmed_at):
        raise InvalidTransition("The visit charge requires a valid rendered-service source.")
    FinancialEvent.objects.get_or_create(calculation=calculation, defaults=_snapshot(
        business, branch=visit.branch, currency=calculation.currency,
        occurred_at=calculation.confirmed_at, kind=FinancialEvent.Kinds.CHARGE,
        amount=calculation.total, service_ended_at=encounter.ended_at,
        actor_id=calculation.confirmed_by_id, correlation_id=f"visit-calculation:{calculation.pk}",
    ))


def record_visit_price_reduction_event(correction, original):
    return FinancialEvent.objects.create(**_snapshot(
        original.business, branch=original.branch, currency=original.currency, occurred_at=correction.created_at,
        kind=FinancialEvent.Kinds.VISIT_PRICE_REDUCTION, amount=correction.previous_total - correction.new_total,
        visit_price_correction=correction, service_ended_at=original.service_ended_at,
        actor_id=correction.actor_id, correlation_id=f"visit-price-correction:{correction.pk}",
    ))


def record_cash_expense_event(expense, *, actor, occurred_at):
    return FinancialEvent.objects.create(expense=expense, **_snapshot(
        expense.business, branch=expense.branch, currency=expense.currency, occurred_at=occurred_at,
        kind=FinancialEvent.Kinds.EXPENSE, amount=expense.amount, actor=actor,
        correlation_id=f"cash-expense:{expense.pk}",
    ))


def record_plan_allocation_event(allocation):
    receipt, terms, visit = allocation.receipt, allocation.terms, allocation.appointment
    business = terms.plan.business if terms else visit.business
    currency = terms.currency if terms else receipt.currency
    client_id = terms.plan.client_id if terms else visit.client_id
    if not _supported(business, currency):
        return
    if (receipt.business_id != business.pk or visit.business_id != business.pk
            or receipt.client_id != client_id or visit.client_id != client_id
            or currency != receipt.currency or receipt.kind != Payment.Kinds.RECEIPT
            or (terms is None and (not visit.branch_id or receipt.advance_branch_id != visit.branch_id))):
        raise InvalidTransition("The advance and rendered visit must share a client, business and currency.")
    kind = FinancialEvent.Kinds.ALLOCATION_REVERSED if allocation.reversal_of_id else FinancialEvent.Kinds.ALLOCATION
    FinancialEvent.objects.get_or_create(allocation=allocation, defaults=_snapshot(
        business, branch=visit.branch, currency=currency, occurred_at=allocation.created_at,
        kind=kind, amount=allocation.amount, actor_id=allocation.actor_id,
        correlation_id=str(receipt.submission_id),
    ))


def record_plan_charge_event(step, terms, *, amount, completed_at, actor):
    visit = step.appointment
    business = terms.plan.business
    if not _supported(business, terms.currency):
        return
    if (step.plan_id != terms.plan_id or visit.business_id != business.pk
            or visit.client_id != terms.plan.client_id or step.service_id != visit.service_id):
        raise InvalidTransition("The service and accepted plan price must apply to the same visit.")
    version = MedicalEncounterRevision.objects.select_related("encounter").filter(
        encounter__appointment=visit, encounter__business=business, encounter__branch_id=visit.branch_id,
        encounter__patient__business=business, encounter__patient__client_id=visit.client_id,
        encounter__state="finalized", encounter__ended_at__lte=completed_at,
        revision=F("encounter__revision"),
    ).first()
    if version is None:
        return
    FinancialEvent.objects.get_or_create(plan_step=step, defaults=_snapshot(
        business, branch=visit.branch, currency=terms.currency, occurred_at=completed_at,
        kind=FinancialEvent.Kinds.PLAN_CHARGE, amount=amount, actor=actor,
        plan_terms=terms, encounter_version=version, service_ended_at=version.encounter.ended_at,
        correlation_id=f"plan-step:{step.pk}",
    ))


def reverse_plan_charge_event(correction):
    business = correction.step.plan.business
    if not _supported(business, correction.terms.currency):
        return
    original = FinancialEvent.objects.filter(business=business, plan_step=correction.step).first()
    if original is None:
        return
    if original.amount != correction.removed_price or original.currency != correction.terms.currency:
        raise InvalidTransition("The corrected amount must match the original plan charge.")
    FinancialEvent.objects.get_or_create(completion_correction=correction, defaults=_snapshot(
        business, branch=original.branch, currency=original.currency, occurred_at=correction.created_at,
        kind=FinancialEvent.Kinds.PLAN_CHARGE_REVERSED, amount=original.amount, actor_id=correction.actor_id,
        reverses_charge=original, service_ended_at=original.service_ended_at, correlation_id=original.correlation_id,
    ))
