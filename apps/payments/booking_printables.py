from decimal import Decimal
from zoneinfo import ZoneInfo

from django.conf import settings
from django.db import transaction
from django.db.models import Q, Sum
from django.shortcuts import get_object_or_404
from django.utils import timezone
from rest_framework.exceptions import NotFound, PermissionDenied, ValidationError

from apps.branches.access import assert_branch_access, has_all_branch_access
from apps.businesses.access import Resources, can_view_sensitive_field
from apps.clients.models import Client
from apps.scheduling.models import Appointment, VisitPlanStep

from .financial_events import current_booking_price
from .history_reconciliation import financial_fact_matches
from .models import FinancialEvent, Payment, PlanAllocation, VisitCalculation
from .posted_facts import posted_facts_until, snapshot_cutoff
from .selectors import payment_queryset, visible_entities
from .visit_calculations import read_visit_calculation


def _check_amount_access(actor, business):
    if not can_view_sensitive_field(actor, business, Resources.PAYMENTS, "amount"):
        raise PermissionDenied()


@transaction.atomic
def read_preliminary_receipt(actor, business, appointment_id):
    _check_amount_access(actor, business)
    clients = visible_entities(Client, actor, business, Resources.CLIENTS)
    appointments = visible_entities(Appointment, actor, business, Resources.APPOINTMENTS)
    visit = get_object_or_404(appointments.select_related("branch", "client", "service").filter(
        client__in=clients.filter(is_archived=False), branch__business=business, is_archived=False), pk=appointment_id)
    assert_branch_access(actor, business, visit.branch)
    if business.business_type != "dentistry" or business.financial_source_mode != "manual":
        raise NotFound()
    if visit.status == Appointment.Statuses.COMPLETED:
        calculation = read_visit_calculation(actor=actor, business_id=business.pk, appointment_id=visit.pk)
        if calculation["state"] == "confirmed":
            lines = [(line["name"], Decimal(line["amount"])) for line in calculation["lines"]]
        elif calculation["state"] == "booked":
            lines = [(calculation["service_name"], Decimal(calculation["total"]))]
        else:
            raise NotFound("There is no confirmed calculation for this completed visit.")
        if calculation["remaining"] is None:
            raise PermissionDenied()
        total, currency = Decimal(calculation["total"]), calculation["currency"]
        remaining = Decimal(calculation["remaining"])
        source = "confirmed"
    elif visit.status in (Appointment.Statuses.CREATED, Appointment.Statuses.RESCHEDULED, Appointment.Statuses.CONFIRMED):
        if visit.booked_price is None or not visit.service_id or visit.service.business_id != business.pk:
            raise NotFound("The appointment has no recorded booking price.")
        if VisitPlanStep.objects.filter(appointment=visit).exists():
            raise NotFound("The appointment is priced by a treatment plan.")
        basis = current_booking_price(visit) if settings.DENTAL_FINANCIAL_EVENTS_ENABLED else None
        if settings.DENTAL_FINANCIAL_EVENTS_ENABLED and basis is None:
            raise NotFound("The appointment has no recorded price currency.")
        total, currency = visit.booked_price, basis.currency if basis else business.currency
        lines, remaining, source = [(visit.service.name, total)], None, "booking"
    else:
        raise NotFound()
    return visit, {"business": business.name, "branch": visit.branch.name, "client": visit.client.full_name,
                   "date": visit.start_at.astimezone(ZoneInfo(business.timezone)).isoformat(sep=" ", timespec="minutes"),
                   "lines": lines, "total": total, "currency": currency, "remaining": remaining, "source": source}


KINDS = FinancialEvent.Kinds
BALANCE_SIGNS = {
    KINDS.CHARGE: 1, KINDS.BOOKED_CHARGE: 1, KINDS.PLAN_CHARGE: 1, KINDS.PLAN_CHARGE_REVERSED: -1,
    KINDS.RECEIPT: -1, KINDS.REFUND: 1, KINDS.ALLOCATION: 0, KINDS.ALLOCATION_REVERSED: 0,
}
ZERO = Decimal("0.00")


@transaction.atomic
def read_patient_reconciliation(actor, business, client_id, start, end):
    _check_amount_access(actor, business)
    if not has_all_branch_access(actor, business):
        raise PermissionDenied()
    if (not settings.DENTAL_FINANCIAL_EVENTS_ENABLED or business.business_type != "dentistry"
            or business.financial_source_mode != "manual" or business.currency != "KZT"):
        raise NotFound("A posted manual KZT ledger is required.")
    today = timezone.localdate(timezone=ZoneInfo(business.timezone))
    if end < start or (end - start).days > 365 or end > today or start.year < 1900:
        raise ValidationError({"period": "Select a period of at most 366 days through today."})
    clients = visible_entities(Client, actor, business, Resources.CLIENTS)
    client = get_object_or_404(clients.filter(is_archived=False), pk=client_id)
    visits = Appointment.objects.filter(business=business, client=client)
    visible_visits = visible_entities(Appointment, actor, business, Resources.APPOINTMENTS)
    cutoff = snapshot_cutoff(business, end)
    payments = Payment.objects.filter(business=business, client=client, occurred_at__lt=cutoff, created_at__lt=cutoff)
    if payments.exclude(pk__in=payment_queryset(actor, business).values("pk")).exists():
        raise PermissionDenied()
    if visits.filter(start_at__lt=cutoff).exclude(pk__in=visible_visits.values("pk")).exists():
        raise PermissionDenied()
    scope = (
        Q(payment__in=payments) |
        Q(calculation__appointment__in=visits) | Q(booking_basis__appointment__in=visits) |
        Q(plan_step__appointment__in=visits, plan_terms__plan__client=client, plan_terms__plan__business=business) |
        Q(reverses_charge__plan_step__appointment__in=visits, reverses_charge__business=business) |
        Q(allocation__appointment__in=visits, allocation__receipt__in=payments,
          allocation__terms__plan__client=client, allocation__terms__plan__business=business)
    )

    posted = posted_facts_until(business, end).filter(scope, kind__in=BALANCE_SIGNS)
    opening_facts = posted.filter(posting_day__lt=start)
    totals_before = opening_facts.order_by().values("kind").annotate(total=Sum("amount"))
    opening = sum((row["total"] * BALANCE_SIGNS[row["kind"]] for row in totals_before), ZERO)
    facts = list(posted.filter(posting_day__gte=start).order_by("posting_day", "pk")
                 .values_list("pk", "posting_day", "kind", "amount")[:1001])
    if len(facts) > 1000:
        raise ValidationError({"period": "Too many posted operations. Shorten the period."})
    matched_payments = Q()
    for kind in (KINDS.RECEIPT, KINDS.REFUND):
        matched_payments |= Q(kind=kind) & financial_fact_matches(
            business=business, kind=kind, amount="amount", occurred_at="occurred_at", payment=True)
    complete = bool(totals_before or facts) and not payments.exclude(matched_payments, source="manual", currency="KZT").exists()
    if complete:
        calculations = VisitCalculation.objects.filter(appointment__in=visits, confirmed_at__lt=cutoff)
        allocations = PlanAllocation.objects.filter(appointment__in=visits, created_at__lt=cutoff)
        missing_charges = visits.filter(status=Appointment.Statuses.COMPLETED, end_at__lt=cutoff).exclude(
            Q(visit_calculation__financialevent__business=business) |
            Q(bookingpricebasis__financialevent__business=business) |
            Q(visit_plan_step__financialevent__business=business))
        complete = not (
            calculations.exclude(currency="KZT").exists()
            or calculations.exclude(financial_fact_matches(business=business, kind=KINDS.CHARGE,
                                                            amount="total", occurred_at="confirmed_at")).exists()
            or allocations.exclude(financialevent__business=business, financialevent__currency="KZT").exists()
            or missing_charges.exists()
        )
    closing = opening + sum((amount * BALANCE_SIGNS[kind] for _, _, kind, amount in facts), ZERO)
    return client, {"start": start, "end": end, "opening": opening if complete else None,
                    "closing": closing if complete else None, "facts": facts}
