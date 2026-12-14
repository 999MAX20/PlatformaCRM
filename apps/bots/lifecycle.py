from django.db import transaction
from rest_framework.exceptions import PermissionDenied

from apps.bots.models import Bot, BotChannel, BotConversation
from apps.businesses.models import Business
from apps.core.domain_errors import InvalidTransition, OwnershipConflict
from apps.integrations.models import BusinessConnector
from apps.integrations.channel_boundary import lock_channel_for_setup, validate_channel_public_write


READINESS_PROFILE = "profile"
READINESS_CHANNEL = "channel"
READINESS_KNOWLEDGE = "knowledge"


def lock_agent_owner(*, business_id, actor):
    """Check the current owner under the same lock as agent creation or retirement."""
    from apps.businesses.access import user_is_business_owner

    business = Business.objects.select_for_update().get(pk=business_id)
    if not user_is_business_owner(actor, business) or not actor.is_active:
        raise PermissionDenied("Only the business owner can create or delete an agent.")
    return business


def _branch_scope(bot):
    ids = (bot.settings_json or {}).get("branch_ids")
    return tuple(sorted(ids)) if isinstance(ids, list) else None


def get_bot_readiness(bot: Bot, *, include_diagnostics=False, cache=None, for_runtime=False) -> dict:
    from apps.ai_core.availability import generation_readiness

    # The optional cache lives only for one list serializer, never for writes or execution.
    cache = {} if cache is None else cache
    profiles = list(bot.agent_profiles.all())
    profile = max(profiles, key=lambda item: (item.is_active, item.updated_at, item.pk), default=None)
    provider = generation_readiness(bot)
    profile_ready = any(profile.is_active for profile in profiles)
    if bot.scenario == Bot.Scenarios.CRM:
        channel_ready = knowledge_ready = True
    else:
        channels = list(bot.channels.all())
        from apps.ai_core.knowledge import agent_knowledge
        channel_ready = any(channel.status == BotChannel.Statuses.ACTIVE for channel in channels)
        knowledge_ready = getattr(bot, "_public_knowledge", None)
        if knowledge_ready is None:
            knowledge_ready = agent_knowledge(business=bot.business, agent=bot).filter(is_active=True).exists()
        if not knowledge_ready and (bot.settings_json or {}).get("use_management_data", True):
            from apps.branches.bot_context import public_branches
            from apps.branches.models import Branch
            from apps.services.models import Service

            scope = BotConversation(business=bot.business, bot=bot)
            key = ("public", bot.business_id, _branch_scope(bot))
            if key not in cache:
                if Branch.objects.filter(business=bot.business).exists():
                    cache[key] = public_branches(scope).exists()
                else:
                    cache[key] = Service.objects.filter(business=bot.business, is_active=True, is_archived=False).exists()
            knowledge_ready = cache[key]
    missing = [
        key
        for key, ready in (
            (READINESS_PROFILE, profile_ready),
            (READINESS_CHANNEL, channel_ready),
            (READINESS_KNOWLEDGE, knowledge_ready),
        )
        if not ready
    ]
    gaps = []
    booking = None
    if not for_runtime and bot.scenario == Bot.Scenarios.INBOX:
        from apps.bots.clinic_readiness import clinic_gaps
        from apps.bots.readiness import booking_readiness
        opts = bot.settings_json or {}
        pipeline = opts.get("auto_crm_pipeline") or {}
        key = ("clinic", bot.business_id, _branch_scope(bot), pipeline.get("mode"))
        if key not in cache:
            cache[key] = sorted(clinic_gaps(bot))
        gaps = cache[key]
        booking = booking_readiness(bot, profile, cache=cache)
        if gaps:
            missing.append("clinic")
        if pipeline.get("mode") == "customer_actions" and booking["enabled"] and not booking["setup_ready"]:
            missing.append("booking")
    result = {
        "clinic_missing": gaps,
        "is_ready": not missing and provider["configuration_ready"],
        "configured_ready": not missing,
        "provider": provider,
        "analytics_enabled": bool(profile and profile.is_active and (profile.rules_json or {}).get("analyst_enabled", True)),
        "profile_ready": profile_ready,
        "channel_ready": channel_ready,
        "knowledge_ready": knowledge_ready,
        "missing": missing,
    }
    if include_diagnostics and booking is not None:
        result["booking"] = booking
        eligible = channel_ready and profile_ready and knowledge_ready and provider["configuration_ready"]
        replying = bool(eligible and pipeline.get("enabled") and pipeline.get("mode") != "off"
                        and pipeline.get("auto_send_reply"))
        from apps.bots.readiness import availability_enabled
        result["capabilities"] = {
            "reply": replying,
            "offer_slots": bool(replying and not gaps and (
                (not booking["enabled"] or booking["setup_ready"]) if pipeline.get("create_appointment")
                else availability_enabled(bot))),
            "automatic_booking": bool(replying and not gaps and booking["setup_ready"]),
            "handoff": channel_ready,
        }
        result["legacy_channel_actions"] = any(
            (channel.config_json or {}).get("auto_crm_pipeline") for channel in channels
        )
    return result


def is_bot_runtime_ready(bot: Bot) -> bool:
    return not bot.is_deleted and bot.status == Bot.Statuses.ACTIVE and get_bot_readiness(bot, for_runtime=True)["is_ready"]


def lock_available_bot(bot):
    current = Bot.all_objects.select_for_update().get(pk=bot.pk)
    if current.is_deleted:
        raise InvalidTransition(detail="This AI agent has been deleted.")
    bot.refresh_from_db()
    return bot


def conversation_ai_block_reason(conversation: BotConversation) -> str:
    """Recheck persisted state at autonomous-work boundaries, not transport lookup."""
    current = BotConversation.objects.select_related("bot", "bot__business").get(pk=conversation.pk)
    if current.handoff_required:
        return "handoff"
    if not current.bot_enabled:
        return "bot_paused"
    if current.status != BotConversation.Statuses.OPEN or current.is_archived:
        return "inactive"
    if current.bot.scenario != Bot.Scenarios.INBOX or current.business_id != current.bot.business_id or (
        current.bot.is_deleted or current.bot.status != Bot.Statuses.ACTIVE
        or not get_bot_readiness(current.bot, for_runtime=True)["is_ready"]
    ):
        return "agent_unready"
    if not current.bot.channels.filter(channel=current.channel, status=BotChannel.Statuses.ACTIVE).exists():
        return "channel_inactive"
    return ""


def assert_bot_can_activate(bot: Bot) -> dict:
    readiness = get_bot_readiness(bot)
    if not readiness["is_ready"]:
        raise InvalidTransition(
            detail="The AI agent is not ready to be activated.",
            errors={"readiness": readiness},
        )
    return readiness


@transaction.atomic
def create_bot(*, validated_data: dict, starter_profile: dict | None = None) -> Bot:
    from apps.bots.scenarios import prepare_creation
    validated_data = prepare_creation(validated_data)
    requested_status = validated_data.get("status", Bot.Statuses.DRAFT)
    if requested_status == Bot.Statuses.ACTIVE:
        raise InvalidTransition(
            detail="Create the AI agent as a draft and complete its launch requirements before activation.",
            errors={
                "readiness": {
                    "is_ready": False,
                    "profile_ready": False,
                    "channel_ready": False,
                    "knowledge_ready": False,
                    "missing": [READINESS_PROFILE, READINESS_CHANNEL, READINESS_KNOWLEDGE],
                }
            },
        )
    bot = Bot.objects.create(**validated_data)
    if bot.scenario == Bot.Scenarios.CRM:
        from apps.ai_core.models import AgentProfile
        from apps.ai_core.workflows import SOURCES
        AgentProfile.objects.create(business=bot.business, bot=bot, name=bot.name,
            language=bot.default_language, tone="expert", rules_json={"sources": sorted(SOURCES), "analyst_enabled": True},
            allowed_tools_json={"tools": ["crm_read"]})
    elif starter_profile is not None:
        from apps.ai_core.models import AgentProfile

        AgentProfile.objects.create(
            business=bot.business, bot=bot, name=bot.name, language=bot.default_language,
            role_description=starter_profile["role_description"], system_prompt=starter_profile["system_prompt"],
            rules_json={"items": starter_profile["rules"]}, escalation_rules_json={"items": starter_profile["handoff"]},
            allowed_tools_json={"tools": ["handoff_to_manager"]},
        )
    return bot


@transaction.atomic
def update_bot(*, bot: Bot, validated_data: dict) -> Bot:
    from apps.bots.scenarios import prepare_update
    bot = lock_available_bot(bot)
    validated_data = prepare_update(bot, validated_data)
    if "status" in validated_data:
        raise InvalidTransition(detail="Use the activate or pause action to change AI agent status.")

    update_fields = []
    for field, value in validated_data.items():
        setattr(bot, field, value)
        update_fields.append(field)
    if update_fields:
        bot.save(update_fields=[*update_fields, "updated_at"])
    return bot


@transaction.atomic
def activate_bot(*, bot: Bot) -> tuple[Bot, bool]:
    bot = lock_available_bot(bot)
    if bot.status == Bot.Statuses.ACTIVE:
        return bot, False
    assert_bot_can_activate(bot)
    bot.status = Bot.Statuses.ACTIVE
    bot.save(update_fields=["status", "updated_at"])
    return bot, True


@transaction.atomic
def pause_bot(*, bot: Bot) -> tuple[Bot, bool]:
    bot = lock_available_bot(bot)
    if bot.status == Bot.Statuses.PAUSED:
        return bot, False
    if bot.status != Bot.Statuses.ACTIVE:
        raise InvalidTransition(detail="Only an active AI agent can be paused.")
    bot.status = Bot.Statuses.PAUSED
    bot.save(update_fields=["status", "updated_at"])
    return bot, True


@transaction.atomic
def ensure_bot_channel(*, bot: Bot, channel_type: str) -> tuple[BotChannel, bool]:
    if bot.scenario != Bot.Scenarios.INBOX:
        raise InvalidTransition(detail="Only customer agents can connect messaging channels.")
    Business.objects.select_for_update().get(pk=bot.business_id)
    bot = lock_available_bot(bot)
    existing = BotChannel.objects.filter(bot=bot, channel=channel_type).first()
    if existing:
        return existing, False

    if channel_type in {
        BotChannel.Channels.TELEGRAM,
        BotChannel.Channels.WHATSAPP,
        BotChannel.Channels.INSTAGRAM,
    }:
        owner = BotChannel.objects.select_related("bot").filter(
            bot__business_id=bot.business_id,
            channel=channel_type,
        ).exclude(bot__settings_json__has_key="_deleted_at").first()
        if owner:
            raise OwnershipConflict(
                detail="This messenger channel is already assigned to another AI agent.",
                errors={"channel": channel_type, "bot_id": owner.bot_id},
            )

    config = {}
    if channel_type == BotChannel.Channels.WHATSAPP:
        config = {"provider_mode": "meta_cloud"}
    elif channel_type == BotChannel.Channels.INSTAGRAM:
        config = {"provider_mode": "meta_graph"}
    return BotChannel.objects.create(
        bot=bot,
        channel=channel_type,
        status=BotChannel.Statuses.DRAFT,
        external_id="",
        config_json=config,
    ), True


def assert_channel_can_activate(channel: BotChannel) -> None:
    if channel.channel == BotChannel.Channels.WEBSITE:
        return
    if channel.channel == BotChannel.Channels.TELEGRAM:
        from apps.integrations.bot_channel_credentials import get_telegram_bot_token, get_telegram_webhook_secret

        config = channel.config_json or {}
        if config.get("token_verified") is True and config.get("webhook_configured") is True and get_telegram_bot_token(channel) and get_telegram_webhook_secret(channel):
            return
    else:
        connector = BusinessConnector.objects.filter(
            business=channel.bot.business,
            provider=channel.channel,
            status=BusinessConnector.Statuses.CONNECTED,
            config_json__bot_channel_id=channel.id,
        ).first()
        if connector and (channel.config_json or {}).get("connection_verified") is True:
            return
    raise InvalidTransition(
        detail="Validate the provider connection before enabling this channel.",
        errors={"channel": channel.channel, "status": channel.status},
    )


@transaction.atomic
def update_bot_channel(*, channel: BotChannel, validated_data: dict) -> BotChannel:
    channel = lock_channel_for_setup(channel)
    lock_available_bot(channel.bot)
    validated_data = validate_channel_public_write(dict(validated_data), channel)
    requested_status = validated_data.get("status", channel.status)
    if requested_status == BotChannel.Statuses.ACTIVE and channel.status != BotChannel.Statuses.ACTIVE:
        assert_channel_can_activate(channel)
    update_fields = []
    for field, value in validated_data.items():
        setattr(channel, field, value)
        update_fields.append(field)
    if update_fields:
        channel.save(update_fields=[*update_fields, "updated_at"])
    return channel


@transaction.atomic
def create_bot_channel(*, validated_data: dict) -> BotChannel:
    data = validate_channel_public_write(dict(validated_data))
    bot = data["bot"]
    if data.get("status") == BotChannel.Statuses.ACTIVE:
        raise InvalidTransition(detail="Create the channel as a draft and validate it before activation.")
    # Recheck under the same Business lock used by ensure/OAuth; serializers
    # may both have validated before either concurrent request saves.
    channel, created = ensure_bot_channel(bot=bot, channel_type=data["channel"])
    if not created:
        raise OwnershipConflict(detail="This channel already exists. Configure the existing channel.")
    for field, value in data.items():
        setattr(channel, field, value)
    channel.save(update_fields=[*data, "updated_at"])
    return channel
