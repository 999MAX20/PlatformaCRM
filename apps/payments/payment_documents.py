"""Read an authorized manual payment for a customer-facing CRM document."""

from zoneinfo import ZoneInfo, ZoneInfoNotFoundError

from django.http import Http404
from django.shortcuts import get_object_or_404
from rest_framework.exceptions import PermissionDenied

from apps.branches.access import accessible_branches, has_all_branch_access
from apps.businesses.access import Resources, can_view_sensitive_field

from .models import Payment
from .selectors import payment_queryset


def _document_location(payment, actor, business):
    appointment = payment.appointment
    if appointment and (appointment.business_id != business.pk or appointment.client_id != payment.client_id):
        raise Http404
    fact = getattr(payment, "financialevent", None)
    if fact and (fact.business_id != business.pk or
                 (payment.advance_branch_id and fact.branch_id != payment.advance_branch_id)):
        raise Http404
    branch = fact.branch if fact else appointment.branch if appointment else payment.advance_branch
    if branch is None:
        if not has_all_branch_access(actor, business):
            raise Http404
    elif not accessible_branches(actor, business).filter(pk=branch.pk).exists():
        raise Http404
    return branch, fact.business_timezone if fact else business.timezone


def read_payment_document(actor, business, payment_id):
    if not can_view_sensitive_field(actor, business, Resources.PAYMENTS, "amount"):
        raise PermissionDenied("Financial field access is required.")
    payments = payment_queryset(actor, business).filter(source="manual").select_related(
        "appointment__branch", "financialevent__branch", "advance_branch",
    )
    payment = get_object_or_404(payments, pk=payment_id)
    branch, timezone_name = _document_location(payment, actor, business)
    if payment.kind == Payment.Kinds.REFUND:
        original = get_object_or_404(payments, pk=payment.original_id, client_id=payment.client_id,
                                     kind=Payment.Kinds.RECEIPT, currency=payment.currency)
        _document_location(original, actor, business)
    try:
        zone = ZoneInfo(timezone_name)
    except (ValueError, ZoneInfoNotFoundError):
        zone = ZoneInfo("UTC")
    return payment, {
        "business": business.name, "branch": branch.name if branch else "", "client": payment.client.full_name,
        "date": payment.occurred_at.astimezone(zone).isoformat(sep=" ", timespec="seconds"),
    }
