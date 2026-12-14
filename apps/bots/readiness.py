"""Scenario preflight supplements, but never replaces, write-time authorization."""
from django.contrib.auth import get_user_model
from rest_framework.exceptions import ValidationError

from apps.businesses.access import Actions, Resources, can
from apps.businesses.booking_settings import validate_booking_responsible
from apps.core.domain_errors import AssigneeUnavailable


def _covers_booking_locations(bot, user):
    from apps.branches.access import accessible_branches
    from apps.branches.models import Branch

    if user.pk == bot.business.owner_id:
        return True
    locations = Branch.objects.filter(business_id=bot.business_id, is_active=True, archived_at__isnull=True)
    scope = (bot.settings_json or {}).get("branch_ids")
    if scope is not None:
        locations = locations.filter(pk__in=scope)
    allowed = accessible_branches(user, bot.business, active_only=True)
    return not locations.exclude(pk__in=allowed).exists()


def may_publish_times(actor, business):
    from apps.businesses.models import RolePermission

    access = can(actor, business, Resources.APPOINTMENTS, Actions.VIEW)
    return (access.allowed and access.scope == RolePermission.Scopes.BUSINESS
            and can(actor, business, Resources.AI_AUTOMATION, Actions.MANAGE).allowed)


def availability_enabled(bot, viewer=None):
    """Public free times only, scoped by the same branch grant at save and use."""
    from apps.businesses.capabilities import resource_is_enabled

    settings = bot.settings_json or {}
    if (settings.get("view_availability") is not True or not settings.get("use_management_data", True)
            or not resource_is_enabled(bot.business, Resources.APPOINTMENTS)):
        return False
    actor = get_user_model().objects.filter(pk=settings.get("_availability_actor_id"), is_active=True).first()
    return bool(actor and may_publish_times(actor, bot.business) and _covers_booking_locations(bot, actor)
                and (viewer is None or may_publish_times(viewer, bot.business)))


def booking_readiness(bot, profile, *, cache=None):
    from apps.conversations.auto_pipeline import resolve_auto_pipeline_config
    from apps.bots.lifecycle import _branch_scope
    from apps.bots.models import BotConversation

    config = resolve_auto_pipeline_config(conversation=BotConversation(bot=bot, business=bot.business))
    tools = (profile.allowed_tools_json or {}).get("tools", []) if profile else []
    enabled = (config.enabled and config.mode in {"lead_task", "draft_deal", "customer_actions"}
               and config.appointment_creation_policy == "automatic" and config.create_appointment
               and "create_appointment" in tools)
    cache = {} if cache is None else cache
    key = ("booking", bot.business_id, _branch_scope(bot), bot.business.ai_booking_responsible_user_id,
           (bot.settings_json or {}).get("_automatic_actor_id"), enabled)
    if key in cache:
        return cache[key]
    missing = []
    if enabled:
        responsible = bot.business.ai_booking_responsible_user
        try:
            if (validate_booking_responsible(bot.business, responsible) is None
                    or not _covers_booking_locations(bot, responsible)):
                missing.append("responsible")
        except (ValidationError, AssigneeUnavailable):
            missing.append("responsible")
        actor = get_user_model().objects.filter(
            pk=(bot.settings_json or {}).get("_automatic_actor_id"), is_active=True,
        ).first()
        required = (
            (Resources.AI_AUTOMATION, Actions.MANAGE),
            (Resources.CONVERSATIONS, Actions.UPDATE),
            (Resources.APPOINTMENTS, Actions.CREATE),
        )
        if (actor is None or not _covers_booking_locations(bot, actor)
                or not all(can(actor, bot.business, res, action).allowed for res, action in required)):
            missing.append("authorization")
    cache[key] = {"enabled": enabled, "setup_ready": enabled and not missing, "missing": missing}
    return cache[key]


def automatic_booking_unavailable(conversation, config):
    if config.appointment_creation_policy != "automatic":
        return False
    from apps.bots.ai import get_agent_profile
    from apps.bots.clinic_readiness import clinic_booking_blocked
    return (not booking_readiness(conversation.bot, get_agent_profile(conversation))["setup_ready"]
            or clinic_booking_blocked(conversation.bot))
