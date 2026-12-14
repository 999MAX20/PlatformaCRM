"""Read-only clinic activation checks. Never infer readiness from free slots."""
from collections import defaultdict
from zoneinfo import ZoneInfo, ZoneInfoNotFoundError

from django.utils import timezone

from apps.branches.catalog import booking_assignments, booking_offers
from apps.branches.models import Branch, ScheduleDay, ServiceResourceRequirement
from apps.scheduling.models import WorkingHours


def _scheduled(business, branches, today):
    """Pairs with future shifts. An explicit date overrides a recurring row."""
    explicit = [branch.pk for branch in branches if not branch.uses_business_defaults]
    defaults = [branch.pk for branch in branches if branch.uses_business_defaults]
    result = set()
    if defaults:
        hours = WorkingHours.objects.filter(business=business, is_day_off=False)
        for resource in hours.values_list("resource_id", flat=True).distinct():
            result.update((branch, resource) for branch in defaults)
    if explicit:
        rows = ScheduleDay.objects.filter(business=business, branch_id__in=explicit)
        weekly = {}
        for row in rows.filter(date__isnull=True).order_by("effective_from", "pk"):
            key = (row.branch_id, row.resource_id, row.weekday)
            if row.effective_from <= today:
                weekly[key] = bool(row.intervals)
            elif row.intervals:
                result.add(key[:2])
        result.update(key[:2] for key, opened in weekly.items() if opened)
        result.update(rows.filter(date__gte=today).exclude(intervals=[]).values_list("branch_id", "resource_id"))
    return result


def clinic_gaps(bot):
    """Return machine-readable gaps per branch without exposing private records."""
    from apps.branches.bot_context import public_branches
    from apps.bots.models import BotConversation

    business = bot.business
    settings = bot.settings_json or {}
    branches = list(public_branches(BotConversation(business=business, bot=bot)).select_related("business"))
    if not branches:
        return {"locations"} if (business.business_type == "dentistry" or settings.get("branch_ids") is not None
                                 or Branch.objects.filter(business=business).exists()
                                 or settings.get("auto_crm_pipeline", {}).get("mode") == "customer_actions") else set()
    gaps = set()
    if not business.name.strip():
        gaps.add("business")
    try:
        zone = ZoneInfo(business.timezone)
    except (ValueError, TypeError, ZoneInfoNotFoundError):
        gaps.add("timezone")
        zone = timezone.get_default_timezone()
    scope = settings.get("branch_ids")
    if scope is not None and set(scope) - {branch.pk for branch in branches}:
        gaps.add("locations")
    scheduled = _scheduled(business, branches, timezone.localdate(timezone=zone))
    by_service = defaultdict(set)
    for row in booking_assignments(branches):
        for service_id in row.service_ids:
            by_service[row.branch_id, service_id].add(row.resource_id)
    by_branch = defaultdict(list)
    for offer in booking_offers(branches):
        by_branch[offer.branch_id].append(offer)
    required_rooms = set()
    for branch in branches:
        if not branch.name.strip() or not branch.address.strip():
            gaps.add("addresses")
        if (branch.pk, None) not in scheduled:
            gaps.add("hours")
        if not by_branch[branch.pk]:
            gaps.add("services")
        for offer in by_branch[branch.pk]:
            if not offer.duration_minutes or not offer.service.name.strip():
                gaps.add("services")
            if offer.price_from is None or not business.currency:
                gaps.add("prices")
            if offer.service.requires_room:
                required_rooms.add((branch.pk, offer.service_id))
            staff = by_service[branch.pk, offer.service_id]
            if not staff:
                gaps.add("specialists")
            elif not any((branch.pk, person) in scheduled for person in staff):
                gaps.add("shifts")
    alternatives = defaultdict(list)
    requirements = ServiceResourceRequirement.objects.filter(branch__in=branches).select_related("resource", "branch")
    for link in requirements:
        key = (link.branch_id, link.service_id)
        if key not in by_service:
            continue
        resource = link.resource
        usable = (resource.business_id == business.pk and resource.is_active and not resource.retired_at
                  and resource.resource_type != "staff" and (resource.branch_id == link.branch_id
                  or resource.branch_id is None and link.branch.uses_business_defaults))
        if link.is_alternative:
            alternatives[key].append(usable)
            if usable and resource.resource_type in ("room", "hall", "box"):
                required_rooms.discard(key)
        elif not usable:
            gaps.add("resources")
    if required_rooms or any(not any(options) for options in alternatives.values()):
        gaps.add("resources")
    return gaps


def clinic_booking_blocked(bot):
    """Legacy accounts without a managed branch retain the domain's original validation."""
    if bot.business.business_type != "dentistry" and (bot.settings_json or {}).get("branch_ids") is None:
        if not Branch.objects.filter(business=bot.business, uses_business_defaults=False).exists():
            return False
    return bool(clinic_gaps(bot))
