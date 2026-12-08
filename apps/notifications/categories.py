"""Presentation topics preserve existing rows and explicit legacy preferences."""
from django.db.models import Case, F, Q, Value, When, CharField

from .module_sources import notification_sources


LEGACY_CATEGORY = {
    "appointments": "sales", "messages": "sales",
    "reception": "system", "participation": "system",
}


def category_expression():
    cases = [When(kind="announcement", then=Value("announcements"))]
    for source in notification_sources():
        for category, condition in getattr(source, "category_filters", {}).items():
            cases.append(When(condition, then=Value(category)))
    cases.extend([
        When(Q(appointment__isnull=False) | Q(action_url__regex=r"^(/app)?/(appointments|calendar)(/|\?|$)"), then=Value("appointments")),
        When(action_url__regex=r"^(/app)?/conversations(/|\?|$)", then=Value("messages")),
    ])
    return Case(*cases, default=F("category"), output_field=CharField())


def available_categories(actor, business):
    from apps.businesses.access import can
    from apps.businesses.capabilities import resource_is_enabled
    result = ["system", "announcements"]
    for category, resources in {
        "appointments": ("appointments",), "tasks": ("tasks",), "messages": ("conversations",),
        "sales": ("leads", "deals"), "finance": ("billing",),
        "outreach": ("notifications",), "ai_alerts": ("ai_analyst",),
    }.items():
        if any(resource_is_enabled(business, resource) and can(actor, business, resource, "view").allowed for resource in resources):
            result.append(category)
    for source in notification_sources():
        result.extend(getattr(source, "available_categories", lambda *_: [])(actor, business))
    return list(dict.fromkeys(result))
