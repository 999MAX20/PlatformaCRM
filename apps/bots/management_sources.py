"""Read-only summary of the business data available to a customer agent."""
from datetime import timedelta

from django.db.models import Q
from django.utils import timezone

from apps.bots.models import BotConversation
from apps.bots.scheduling_context import build_bot_scheduling_context
from apps.branches.access import accessible_branches
from apps.branches.bot_context import public_branches
from apps.branches.catalog import booking_assignments, booking_offers
from apps.branches.models import Branch, ScheduleDay
from apps.businesses.access import Actions, Resources, can
from apps.scheduling.availability import business_zone
from apps.scheduling.models import WorkingHours


def _opening_status(business, branches, today):
    days = [today + timedelta(days=offset) for offset in range(7)]
    explicit = [branch for branch in branches if not branch.uses_business_defaults]
    weekly, exceptions = {}, {}
    for row in ScheduleDay.objects.filter(business=business, branch__in=explicit, resource__isnull=True).filter(
        Q(date__range=(days[0], days[-1])) | Q(date__isnull=True, effective_from__lte=days[-1]),
    ).order_by("-effective_from"):
        if row.date is not None:
            exceptions[row.branch_id, row.date] = bool(row.intervals)
        else:
            for day in days:
                if day.weekday() == row.weekday and row.effective_from <= day:
                    weekly.setdefault((row.branch_id, day), bool(row.intervals))
    default_days = set(WorkingHours.objects.filter(
        business=business, resource__isnull=True, is_day_off=False,
    ).values_list("weekday", flat=True)) if len(explicit) < len(branches) else set()
    opens = {
        branch.pk: [day.weekday() in default_days if branch.uses_business_defaults else
         exceptions.get((branch.pk, day), weekly.get((branch.pk, day), False)) for day in days]
        for branch in branches
    }
    return sum(days_open[0] for days_open in opens.values()), {pk for pk, days_open in opens.items() if any(days_open)}


def management_sources(*, bot, actor):
    conversation = BotConversation(business=bot.business, bot=bot)
    enabled = (bot.settings_json or {}).get("use_management_data", True)
    uses_branches = Branch.objects.filter(business=bot.business).exists()
    if uses_branches:
        branches = list(public_branches(conversation).filter(
            pk__in=accessible_branches(actor, bot.business, active_only=True),
        ).order_by("name", "pk"))
        offers = sorted(booking_offers(branches), key=lambda offer: (offer.service.name, offer.branch.name, offer.service_id, offer.branch_id))
        services = [{"id": offer.service_id, "label": offer.service.name, "branch_id": offer.branch_id,
                     "branch_label": offer.branch.name, "price": offer.price_from} for offer in offers]
        specialists = {row.resource_id for row in booking_assignments(branches)}
        today = timezone.localdate(timezone=business_zone(bot.business))
        missing_addresses = [branch for branch in branches if not branch.address.strip()]
        hours_count, scheduled = _opening_status(bot.business, branches, today)
    else:
        context = build_bot_scheduling_context(conversation, message_context=[])
        services = [{"id": service["id"], "label": service["name"], "price": service["price_from"]}
                    for service in context["services"]]
        specialists = {item["id"] for item in context["resources"]}
        branches = []
        missing_addresses, hours_count, scheduled = [], 0, set()
    missing_prices = [row for row in services if row["price"] in (None, "")]
    action = Actions.UPDATE if bot.business.business_type == "dentistry" else Actions.VIEW
    gap_targets = {}
    example_services = {}
    if can(actor, bot.business, Resources.CLINIC_SERVICES, action).allowed:
        gap_targets["services"] = [{key: value for key, value in row.items() if key != "price"} for row in missing_prices]
        example_services["price"] = next((row["label"] for row in services if row["price"] not in (None, "")), "")
        example_services["booking"] = services[0]["label"] if services else ""
    if can(actor, bot.business, Resources.SETTINGS, action).allowed:
        gap_targets["locations"] = [{"id": branch.pk, "label": branch.name} for branch in missing_addresses]
    if can(actor, bot.business, Resources.CLINIC_SCHEDULE, action).allowed:
        gap_targets["hours_today"] = [{"id": branch.pk, "label": branch.name} for branch in branches if branch.pk not in scheduled]
    return {
        "enabled": enabled,
        "services": len(services),
        "prices": len(services) - len(missing_prices),
        "specialists": len(specialists),
        "locations": len(branches),
        "addresses": len(branches) - len(missing_addresses),
        "hours_today": hours_count,
        "scheduled_locations": len(scheduled),
        "gap_targets": gap_targets,
        "example_services": example_services,
        "branch_scope": "available" if branches else "unavailable" if uses_branches else "none",
    }
