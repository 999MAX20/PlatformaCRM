from decimal import Decimal, InvalidOperation
from zoneinfo import ZoneInfo

from django.conf import settings
from django.db import transaction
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
from apps.clients.models import Client
from apps.medical.audit import write_patient_audit
from apps.medical.encounter_content import read_encounter_revision
from apps.medical.models import MedicalEncounterRevision
from apps.scheduling.models import Appointment, VisitPlanStep
from apps.services.models import Service
from .financial_events import current_booking_price, record_recognized_visit_event, record_visit_price_reduction_event
from .models import FinancialEvent, Payment, PlanAllocation, VisitCalculation, VisitPriceCorrection
from .period_models import FinancialPeriod
from .posted_facts import posted_facts_until
from .plan_balances import net_allocated
from .selectors import payment_business, payment_queryset, payment_totals, visible_entities


def _scope(actor, business_id, appointment_id):
    business = payment_business(actor, business_id)
    visits = visible_entities(Appointment, actor, business, Resources.APPOINTMENTS)
    clients = visible_entities(Client, actor, business, Resources.CLIENTS)
    visit = get_object_or_404(visits.select_related("branch", "client"), pk=appointment_id, client__in=clients)
    assert_branch_access(actor, business, visit.branch)
    if not can_view_sensitive_field(actor, business, Resources.PAYMENTS, "amount"):
        raise PermissionDenied("Financial field access is required.")
    candidate = Payment(business=business, appointment=visit, client_id=visit.client_id, created_by=actor)
    return business, visit, candidate


def _eligible_visit(visit):
    return (visit.business.business_type == "dentistry" and visit.status == Appointment.Statuses.COMPLETED
            and not visit.is_archived and not visit.client.is_archived
            and (visit.service_id is None) == (visit.booked_price is None)
            and not VisitPlanStep.objects.filter(appointment=visit).exists())


def _source(visit):
    return MedicalEncounterRevision.objects.select_related("encounter").filter(
        encounter__business_id=visit.business_id, encounter__appointment=visit, encounter__state="finalized",
        encounter__branch_id=visit.branch_id, encounter__patient__client_id=visit.client_id,
        encounter__patient__business_id=visit.business_id,
        revision=visit.medical_encounter.revision,
    ).first() if hasattr(visit, "medical_encounter") else None


def _lines(source, actor):
    encounter = source.encounter
    write_patient_audit(actor=actor, business=encounter.business, patient=encounter.patient,
                        action="read", encounter_version=source)
    items = read_encounter_revision(source)["content"].get("procedure_items", ())
    names = dict(Service.objects.filter(business_id=encounter.business_id,
        pk__in={item["service_id"] for item in items if item.get("service_id")}).values_list("pk", "name"))
    return [{"procedure_id": item["id"], "service_id": item["service_id"], "name": names[item["service_id"]]}
            for item in items if item.get("service_id") in names], sum(item.get("service_id") not in names for item in items)


def _matches_booking(visit, lines, excluded):
    return (not settings.DENTAL_FINANCIAL_EVENTS_ENABLED and visit.service_id is not None
            and len(lines) == 1 and not excluded and lines[0]["service_id"] == visit.service_id)


def _booked_charge(visit):
    if not settings.DENTAL_FINANCIAL_EVENTS_ENABLED:
        return None
    return FinancialEvent.objects.filter(
        business_id=visit.business_id, booking_basis__appointment=visit,
        kind=FinancialEvent.Kinds.BOOKED_CHARGE,
    ).select_related("booking_basis__service").first()


def _booking_snapshot(visit):
    if visit.booked_price is None:
        return None
    currency = visit.business.currency
    if settings.DENTAL_FINANCIAL_EVENTS_ENABLED:
        basis = current_booking_price(visit)
        currency = basis.currency if basis else None
    return {"service": visit.service_id, "name": visit.service.name, "price": str(visit.booked_price), "currency": currency}


def _money_payload(actor, business, visit, currency, total):
    scoped = payment_queryset(actor, business).filter(appointment=visit, currency=currency)
    full_balance_visible = not Payment.objects.filter(business=business, appointment=visit, currency=currency
        ).exclude(pk__in=scoped.values("pk")).exists()
    totals = payment_totals(scoped) if full_balance_visible else []
    net = totals[0]["received"] - totals[0]["refunded"] if totals else Decimal("0.00")
    allocations = PlanAllocation.objects.filter(appointment=visit, terms__isnull=True,
        receipt__business=business, receipt__currency=currency)
    full_balance_visible = full_balance_visible and not allocations.exclude(receipt__in=payment_queryset(actor, business)).exists()
    applied = net_allocated(allocations) if full_balance_visible else None
    return {"currency": currency, "total": str(total),
            "paid": format(net, ".2f") if full_balance_visible else None,
            "applied_advance": format(applied, ".2f") if applied is not None else None,
            "remaining": format(max(Decimal("0.00"), total - net - applied), ".2f") if full_balance_visible else None,
            "overpaid": format(max(Decimal("0.00"), net + applied - total), ".2f") if full_balance_visible else None}


def _latest_price_correction(calculation):
    return calculation.price_corrections.filter(financialevent__isnull=False).order_by("-pk").first()


def _confirmed_payload(actor, business, visit, calculation):
    correction = _latest_price_correction(calculation)
    total = correction.new_total if correction else calculation.total
    result = {"state": "confirmed", "source_version": calculation.source_id, "lines": calculation.lines,
              **_money_payload(actor, business, visit, calculation.currency, total)}
    if correction:
        result["price_correction"] = {"id": correction.pk, "original_total": format(calculation.total, ".2f"),
                                      "change": format(total - calculation.total, ".2f")}
    return result


def visit_debt(actor, business_id, appointment_id):
    business, visit, candidate = _scope(actor, business_id, appointment_id)
    assert_can(actor, business, Resources.PAYMENTS, Actions.CREATE, obj=candidate)
    if business.financial_source_mode != "manual" or business.currency != "KZT" or not _eligible_visit(visit):
        return None
    calculation = VisitCalculation.objects.filter(appointment=visit).first() or _booked_charge(visit)
    if calculation is None or calculation.currency != business.currency:
        return None
    if isinstance(calculation, VisitCalculation):
        correction = _latest_price_correction(calculation)
        total = correction.new_total if correction else calculation.total
    else:
        total = calculation.amount
    balance = _money_payload(actor, business, visit, calculation.currency, total)
    return balance["remaining"]


def assert_visit_receipt_amount(actor, business, visit, amount, *, expected=None, require_balance=False):
    """Validate a standalone manual visit receipt under the caller's Business lock."""
    if not require_balance and expected is None:
        if business.financial_source_mode != "manual" or business.currency != "KZT" or not _eligible_visit(visit):
            return
        if not VisitCalculation.objects.filter(appointment=visit).exists() and _booked_charge(visit) is None:
            return
    remaining = visit_debt(actor, business.pk, visit.pk)
    if remaining is None or (expected is not None and Decimal(remaining) != expected):
        raise InvalidTransition("The visit debt changed. Review the current balance.")
    if amount > Decimal(remaining):
        raise ValidationError({"amount": "Payment exceeds the visit debt."})


@transaction.atomic
def read_visit_calculation(*, actor, business_id, appointment_id):
    business, visit, candidate = _scope(actor, business_id, appointment_id)
    existing = VisitCalculation.objects.filter(appointment=visit).first()
    if existing:
        return _confirmed_payload(actor, business, visit, existing)
    if not _eligible_visit(visit):
        return {"state": "unavailable"}
    booked = _booked_charge(visit)
    if booked is not None:
        return {"state": "booked", "source_version": booked.encounter_version_id,
                "service_name": booked.booking_basis.service.name,
                **_money_payload(actor, business, visit, booked.currency, booked.amount)}
    source = _source(visit)
    if source is None:
        return {"state": "unavailable"}
    lines, excluded = _lines(source, actor)
    if _matches_booking(visit, lines, excluded):
        return {"state": "unavailable"}
    return {"state": "pending", "source_version": source.pk, "lines": lines, "excluded": excluded,
            "currency": business.currency, "booking": _booking_snapshot(visit),
            "can_confirm": can(actor, business, Resources.PAYMENTS, Actions.MANAGE, obj=candidate).allowed}


@transaction.atomic
def confirm_visit_calculation(*, actor, business_id, appointment_id, source_version, amounts, consent, reason=""):
    # Share the finance and appointment command lock with receipts, refunds and plan changes.
    payment_business(actor, business_id, Actions.MANAGE)
    Business.objects.select_for_update().only("pk").get(pk=business_id)
    business, visit, candidate = _scope(actor, business_id, appointment_id)
    assert_can(actor, business, Resources.PAYMENTS, Actions.MANAGE, obj=candidate)
    if not consent:
        raise ValidationError({"consent": "Confirm the prices agreed with the patient."})
    prices = {str(row["procedure_id"]): row["amount"] for row in amounts}
    if len(prices) != len(amounts):
        raise ValidationError({"amounts": "Enter one price per performed procedure."})
    existing = VisitCalculation.objects.filter(appointment=visit).first()
    if existing is not None:
        if existing.source_id != source_version or prices != {
            row["procedure_id"]: Decimal(row["amount"]) for row in existing.lines
        }:
            raise InvalidTransition("A calculation has already been confirmed for this visit.")
        return _confirmed_payload(actor, business, visit, existing)
    if not _eligible_visit(visit) or _booked_charge(visit) is not None:
        raise InvalidTransition("The visit already has a financial source or is not completed.")
    source = _source(visit)
    if source is None or source.pk != source_version:
        raise InvalidTransition("The saved exam changed. Review the calculation again.")
    lines, excluded = _lines(source, actor)
    if _matches_booking(visit, lines, excluded):
        raise InvalidTransition("Use the agreed booking price for the performed service.")
    booking = _booking_snapshot(visit)
    if booking and not reason.strip():
        raise ValidationError({"reason": "Provide a reason for changing the booked calculation."})
    if not prices or prices.keys() != {row["procedure_id"] for row in lines}:
        raise ValidationError({"amounts": "Provide the agreed price for every listed procedure."})
    total = sum(prices.values(), Decimal("0.00"))
    if total > Decimal("999999999999.99"):
        raise ValidationError({"amounts": "The total is out of range."})
    calculation = VisitCalculation.objects.create(appointment=visit, source=source,
        currency=business.currency, total=total, confirmed_by=actor,
        lines=[{**row, "amount": str(prices[row["procedure_id"]])} for row in lines])
    record_recognized_visit_event(calculation)
    metadata = {"kind": "visit_calculation_confirmed", "appointment_id": visit.pk, "source_version": source.pk,
                "risk_level": "high"}
    if booking:
        metadata.update({"booked_terms": booking, "calculated_currency": calculation.currency,
                         "reason": reason.strip(), "consent": True})
    write_actor_audit_log(actor=actor, action=AuditLog.Actions.CREATE, instance=calculation,
                          business=business, metadata=metadata)
    return _confirmed_payload(actor, business, visit, calculation)


def _correction_total(value, field):
    try:
        amount = Decimal(str(value))
    except (InvalidOperation, ValueError):
        raise ValidationError({field: "Enter a valid amount."}) from None
    if (not amount.is_finite() or not Decimal("0.00") <= amount <= Decimal("999999999999.99")
            or amount != amount.quantize(Decimal("0.01"))):
        raise ValidationError({field: "Enter a nonnegative amount with at most two decimal places."})
    return amount.quantize(Decimal("0.01"))


@transaction.atomic
def correct_visit_price(*, actor, business_id, appointment_id, source_version, expected_total, new_total, reason,
                        idempotency_key):
    payment_business(actor, business_id, Actions.MANAGE)
    Business.objects.select_for_update().only("pk").get(pk=business_id)
    business, visit, candidate = _scope(actor, business_id, appointment_id)
    assert_can(actor, business, Resources.PAYMENTS, Actions.MANAGE, obj=candidate)
    if (not settings.DENTAL_FINANCIAL_EVENTS_ENABLED or business.financial_source_mode != "manual"
            or business.currency != "KZT" or not _eligible_visit(visit)):
        raise InvalidTransition("Select a completed standalone visit in manual dental finances in KZT.")
    calculation = VisitCalculation.objects.filter(appointment=visit, currency="KZT").first()
    if calculation is None or calculation.source_id != source_version:
        raise InvalidTransition("The confirmed calculation changed. Review it before correcting the price.")
    if _money_payload(actor, business, visit, calculation.currency, calculation.total)["paid"] is None:
        raise PermissionDenied("Access to all payments of the visit is required.")
    reason = reason.strip()
    if not reason or len(reason) > 500:
        raise ValidationError({"reason": "Provide a reason of up to 500 characters."})
    if not str(idempotency_key or "").strip():
        raise ValidationError({"idempotency_key": "Idempotency-Key is required."})
    expected_total = _correction_total(expected_total, "expected_total")
    new_total = _correction_total(new_total, "new_total")

    def correct():
        now = timezone.now()
        day = timezone.localdate(now, ZoneInfo(business.timezone))
        original = posted_facts_until(business, day).filter(calculation=calculation, kind=FinancialEvent.Kinds.CHARGE,
            amount=calculation.total, branch_id=visit.branch_id).first()
        if original is None:
            raise InvalidTransition("The original recognized charge is unavailable.")
        closed = FinancialPeriod.objects.filter(business=business, closed_at__isnull=False)
        if any(closed.filter(start__lte=date, end__gt=date).exists() for date in {original.effective_date, day}):
            raise InvalidTransition("Price corrections in this workflow require an open financial period.")
        latest = _latest_price_correction(calculation)
        current_total = latest.new_total if latest else calculation.total
        if current_total != expected_total:
            raise InvalidTransition("The visit price changed. Review the current calculation.")
        if new_total >= current_total:
            raise ValidationError({"new_total": "Enter a price below the current visit total."})
        correction = VisitPriceCorrection.objects.create(
            calculation=calculation, previous_total=current_total, new_total=new_total, reason=reason, actor=actor,
            created_at=now,
        )
        fact = record_visit_price_reduction_event(correction, original)
        write_actor_audit_log(actor=actor, business=business, action=AuditLog.Actions.CREATE, instance=correction,
            metadata={"kind": "visit_price_reduced", "appointment_id": visit.pk, "source_fact": original.pk,
                      "financial_fact": fact.pk, "risk_level": "high"})
        result = _confirmed_payload(actor, business, visit, calculation)
        return CRMCommandResult(result, status_code=201, resource=correction)

    return run_idempotent_crm_command(business=business, actor=actor, action="payment.correct_visit_price",
        idempotency_key=idempotency_key, payload={"appointment": visit.pk, "source_version": source_version,
            "expected_total": expected_total, "new_total": new_total, "reason": reason}, operation=correct)
