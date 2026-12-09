"""Calculation preview using recorded facts, with no remuneration side effects."""
from decimal import Decimal, ROUND_HALF_UP

from django.db.models import Q
from django.shortcuts import get_object_or_404
from rest_framework.exceptions import PermissionDenied

from apps.analytics.manual_finance import ACCRUAL_KINDS
from apps.branches.access import accessible_branches
from apps.businesses.access import Actions, Resources, can
from apps.businesses.models import BusinessMember, RolePermission

from .financial_periods import scoped_period_business
from .models import FinancialEvent


BASES = {"rendered": ACCRUAL_KINDS, "allocated": (FinancialEvent.Kinds.ALLOCATION,)}


def simulation_business(actor, business_id):
    business = scoped_period_business(actor, business_id, manage=True)
    if can(actor, business, Resources.TEAM, Actions.VIEW).scope != RolePermission.Scopes.BUSINESS:
        raise PermissionDenied("Business team access is required.")
    return business


def eligible_events(business, basis):
    return FinancialEvent.objects.filter(
        business=business, currency="KZT", kind__in=BASES[basis], branch__business=business,
    ).filter(reversed_links_are_absent(basis))


def reversed_links_are_absent(basis):
    if basis == "rendered":
        return Q(financialevent__isnull=True)
    return Q(allocation__reversal__isnull=True)


def fact_options(business, basis):
    rows = eligible_events(business, basis).order_by("-effective_date", "-pk").values(
        "id", "amount", "effective_date", "branch__name",
    )[:50]
    return [{"id": row["id"], "amount": str(row["amount"]), "date": row["effective_date"],
             "branch": row["branch__name"]} for row in rows]


def _staff(business):
    return BusinessMember.objects.filter(business=business, is_active=True).select_related("user").order_by("pk")


def performers(business, event, member_ids=None):
    roster = _staff(business)
    if member_ids is not None:
        roster = roster.filter(pk__in=member_ids)
    return [member for member in roster
            if accessible_branches(member.user, business).filter(pk=event.branch_id).exists()]


def staff_options(business, basis, event_id):
    event = get_object_or_404(eligible_events(business, basis), pk=event_id)
    return [{"id": member.pk, "name": member.user.full_name or member.user.username}
            for member in performers(business, event)]


def calculate_preview(business, *, basis, event_id, rate, shares, verified):
    event = get_object_or_404(eligible_events(business, basis), pk=event_id)
    result = {"basis": basis, "event_id": event.pk, "base_amount": str(event.amount), "rate": str(rate),
              "currency": "KZT", "rounding": "half_up_then_largest_remainder", "state": "review_required",
              "total": None, "rows": []}
    people = [share["member"] for share in shares]
    if (not verified or not shares or len(people) != len(set(people))
            or sum(share["percent"] for share in shares) != Decimal("100.00")):
        return result | {"review_reason": "unconfirmed_shares"}
    permitted = {member.pk for member in performers(business, event, people)}
    if set(people) - permitted:
        return result | {"review_reason": "ineligible_performer"}
    total, rows = allocate_preview_reward(event.amount, rate, shares)
    return result | {"state": "ready", "total": format(total, ".2f"),
                     "rows": [{"member": member, "amount": format(amount, ".2f")} for member, amount in rows]}


def allocate_preview_reward(amount, rate, shares):
    total = (amount * rate / 100).quantize(Decimal("0.01"), rounding=ROUND_HALF_UP)
    cents = int(total * 100)
    allocations = []
    for share in shares:
        whole, remainder = divmod(cents * int(share["percent"] * 100), 10000)
        allocations.append((share["member"], whole, remainder))
    allocations.sort(key=lambda row: (-row[2], row[0]))
    remainder_cents = cents - sum(row[1] for row in allocations)
    result_rows = [(member, Decimal(whole + int(index < remainder_cents)) / 100)
                   for index, (member, whole, _) in enumerate(allocations)]
    return total, result_rows
