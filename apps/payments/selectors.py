from datetime import datetime, time, timedelta
from zoneinfo import ZoneInfo

from django.db.models import Q, Sum
from django.shortcuts import get_object_or_404
from rest_framework.exceptions import ValidationError

from apps.branches.access import accessible_branches
from apps.businesses.access import Actions, Resources, assert_can, scope_queryset
from apps.businesses.capabilities import assert_resource_enabled
from apps.businesses.models import Business
from apps.clients.models import Client
from apps.crm.models import Deal
from apps.scheduling.models import Appointment
from .models import Payment


def payment_business(actor, business_id, action=Actions.VIEW):
    if not str(business_id or "").isdigit():
        raise ValidationError({"business": "A business is required."})
    business = get_object_or_404(Business, pk=business_id)
    assert_can(actor, business, Resources.PAYMENTS, action)
    assert_can(actor, business, Resources.CLIENTS, Actions.VIEW)
    assert_resource_enabled(business, Resources.PAYMENTS)
    return business


def visible_entities(model, actor, business, resource):
    assert_resource_enabled(business, resource)
    assert_can(actor, business, resource, Actions.VIEW)
    return scope_queryset(model.objects.filter(business=business), actor, business, resource)


def payment_queryset(actor, business):
    clients = visible_entities(Client, actor, business, Resources.CLIENTS)
    branches = accessible_branches(actor, business)
    return scope_queryset(
        Payment.objects.filter(business=business, client__in=clients).filter(
            Q(advance_branch__isnull=True) | Q(advance_branch__in=branches)),
        actor, business, Resources.PAYMENTS,
    ).select_related("client", "created_by", "business", "deal", "appointment", "remainder_review__appointment")


def payment_at_branch(business, branch_id, *, prefix=""):
    return (Q(**{f"{prefix}appointment__business": business, f"{prefix}appointment__branch_id": branch_id}) |
            Q(**{f"{prefix}advance_branch__business": business, f"{prefix}advance_branch_id": branch_id}))


def filter_payments(queryset, params, business):
    filters = {field: params[field] for field in ("client", "kind", "method") if params.get(field)}
    if "payment" in params:
        filters["pk"] = params["payment"]
    zone = ZoneInfo(business.timezone)
    if "start" in params:
        filters["occurred_at__gte"] = datetime.combine(params["start"], time.min, zone)
    if "end" in params:
        filters["occurred_at__lt"] = datetime.combine(params["end"] + timedelta(days=1), time.min, zone)
    queryset = queryset.filter(**filters)
    if params.get("q"):
        query = params["q"].strip()
        queryset = queryset.filter(Q(client__full_name__icontains=query) | Q(client__phone__icontains=query))
    return queryset


def appointment_payments(queryset, actor, business, appointment_id):
    appointments = visible_entities(Appointment, actor, business, Resources.APPOINTMENTS)
    visible = appointments.filter(pk=appointment_id)
    return queryset.filter(Q(appointment__in=visible) | Q(remainder_review__appointment__in=visible)
                           | Q(original__remainder_review__appointment__in=visible))


def payment_totals(queryset):
    return list(queryset.order_by().values("currency").annotate(
        received=Sum("amount", filter=Q(kind=Payment.Kinds.RECEIPT), default=0),
        refunded=Sum("amount", filter=Q(kind=Payment.Kinds.REFUND), default=0),
    ).order_by("currency"))


def payment_options(actor, business, *, kind, client_id=None, query="", completed_only=False):
    model, resource = {
        "client": (Client, Resources.CLIENTS),
        "deal": (Deal, Resources.DEALS),
        "appointment": (Appointment, Resources.APPOINTMENTS),
    }[kind]
    queryset = visible_entities(model, actor, business, resource).filter(is_archived=False)
    if kind == "client":
        return queryset.filter(Q(full_name__icontains=query) | Q(phone__icontains=query)).order_by("full_name", "id")
    client = get_object_or_404(visible_entities(Client, actor, business, Resources.CLIENTS), pk=client_id)
    queryset = queryset.filter(client=client)
    if kind == "deal":
        return queryset.filter(title__icontains=query).order_by("-id")
    if completed_only:
        queryset = queryset.filter(status=Appointment.Statuses.COMPLETED, visit_plan_step__isnull=True)
    if query:
        matches = Q(service__name__icontains=query)
        visit_number = query.removeprefix("№").strip()
        if visit_number.isascii() and visit_number.isdecimal() and len(visit_number) <= 18:
            matches |= Q(pk=int(visit_number))
        queryset = queryset.filter(matches)
    return queryset.select_related("service").order_by("-start_at", "-id")
