"""Evaluate test messages with Inbox policy and render only simulated effects."""
import logging

from django.utils import timezone
from django.utils.dateparse import parse_datetime
from rest_framework.exceptions import APIException, PermissionDenied, ValidationError

from apps.ai_core.ai_client import AIClientError
from apps.bots.ai import suggest_bot_reply
from apps.bots.automation_policy import verify_automatic_creation_consent
from apps.bots.customer_handoff_offer import OFFER_CODES, medical_boundary, offer_response
from apps.bots.customer_intent import customer_message_signal, neutral_reply
from apps.bots.customer_safety import admission_outcome
from apps.bots.handoff_notice import handoff_notice_text
from apps.bots.runtime_configuration import agent_runtime_fingerprint
from apps.bots.lifecycle import get_bot_readiness
from apps.bots.models import Bot, BotConversation, BotMessage
from apps.bots.preview_booking import continue_preview_booking, create_preview_offer, read_preview_offer
from apps.bots.preview_state import PreviewState
from apps.bots.safety_content import obvious_risk, safety_text
from apps.businesses.access import Resources
from apps.businesses.capabilities import assert_resource_enabled, resource_is_enabled
from apps.conversations.ai_qualification import qualify_conversation
from apps.conversations.appointment_change import is_change_confirmation
from apps.conversations.appointment_requests import appointment_request_kind
from apps.conversations.auto_pipeline import (
    APPOINTMENT_CHANGE_REVIEW, AUTOMATIC_CREATION_DENIED, CRM_CREATION_REVIEW, REPLY_ONLY_REASONS,
    allows_automatic_reply, contact_intake_is_enabled,
    plan_automatic_actions, prepare_automatic_reply, qualification_failure, reply_failure,
    resolve_auto_pipeline_config, resolve_qualified_turn, uses_crm_pipeline, _resolve_allowed_tools,
)
from apps.conversations.pipeline import assert_pipeline_can_create_client


logger = logging.getLogger(__name__)


def preview_agent_dialogue(*, bot, user, messages, booking_offer_token="", session_token=""):
    if bot.scenario != "inbox":
        raise ValidationError({"scenario": "Customer dialogue preview is only available for inbox agents."})
    readiness = get_bot_readiness(bot)
    if not readiness["profile_ready"]:
        raise ValidationError({"profile": "Save an active agent profile before testing."})

    channels = list(bot.channels.filter(status="active").order_by("pk"))
    whatsapp = next((channel for channel in channels if channel.channel == "whatsapp"), None)
    channel = whatsapp or (channels[0] if channels else None)
    channel_name = channel.channel if channel else "whatsapp" if bot.settings_json.get("booking_contact_fields") else "website"
    conversation = BotConversation(business=bot.business, bot=bot, channel=channel_name)
    conversation._preview_actor = user
    conversation._preview_messages = [
        {"id": None, **message, "status": BotMessage.Statuses.SENT if message["direction"] == "outbound"
         else BotMessage.Statuses.RECEIVED}
        for message in messages
    ]
    state = PreviewState(conversation, user, session_token)
    conversation._reserve_preview_call = state.reserve_call
    config = resolve_auto_pipeline_config(conversation=conversation, channel=channel)
    result = _evaluate(conversation, user, config, state, booking_offer_token)
    from apps.ai_core.communication_policy import apply_formal_address
    if result.get("reply"):
        result["reply"] = apply_formal_address(result["reply"])
    state.handoff = state.handoff or result.get("handoff_required", False)
    offer = result.pop("_handoff_offer", None)
    state.handoff_offer = [offer, timezone.now().isoformat()] if offer else None
    return {
        "reply": "", "summary": "", "sources": [], "model": "", "provider": "", "log_id": None,
        "provider_state": "not_called", "automatic_reply_enabled": False, "handoff_required": False,
        "memory_enabled": bot.settings_json.get("memory_enabled", True), "readiness": readiness,
        "automation_enabled": config.enabled and config.mode != "off", **result, "session_token": state.token(),
    }


def _evaluate(conversation, user, config, state, booking_token):
    if state.handoff:
        urgent = medical_boundary(conversation._preview_messages[-1]["text"]) == "medical_urgent"
        return {"outcome": "paused", "decision": "skipped_handoff",
                "reason": "medical_urgent" if urgent else "handoff", "handoff_required": True}

    processing = config.enabled and config.mode != "off"
    draft_sample = not processing and conversation.bot.status == Bot.Statuses.DRAFT
    if not processing and not draft_sample:
        return {"outcome": "no_reply", "decision": "skipped_disabled"}

    messages = conversation._preview_messages
    latest = messages[-1]["text"]
    medical = medical_boundary(latest)
    safety_reason = state.admit(latest) or obvious_risk(latest)
    previous = (item["text"] for item in reversed(messages[:-1]) if item["direction"] == "inbound")
    previous_meaningful = next((text for _, text in zip(range(6), previous)
                                if not customer_message_signal(text).startswith("ignored_")), "")
    signal = customer_message_signal(latest, conversation=conversation)
    if signal == "ignored_abuse":
        signal = customer_message_signal(latest, [previous_meaningful])
    safety_reason, ignored = admission_outcome(safety_reason, [signal])
    if medical == "medical_urgent":
        return _handoff(conversation, config, "safety_handoff", medical)
    if ignored:
        return {"outcome": "ignored", "decision": "qualified_only", "reason": ignored}
    if safety_reason == "duplicate_text":
        return {"outcome": "ignored", "decision": "skipped_duplicate_text", "reason": safety_reason}
    if safety_reason:
        return _handoff(conversation, config, "safety_handoff", safety_reason)
    if medical:
        return _fixed_reply(conversation, config, medical, reason=medical)
    if state.handoff_offer:
        code, offered_at = state.handoff_offer
        consent = offer_response(latest, code, parse_datetime(offered_at))
        if consent == "handoff_declined":
            return _fixed_reply(conversation, config, consent, reason=consent)
        if consent:
            return {**_handoff(conversation, config, "safety_handoff", consent), "source_reason": code}

    from apps.bots.booking_dialogue import follow_up, interpreted_search
    offer = read_preview_offer(conversation, user, booking_token) if booking_token else None
    collecting = bool(offer and offer.get("selected_slot"))
    fingerprint = agent_runtime_fingerprint(conversation) if offer else ""
    interruption, updated = follow_up(conversation, config, offer, fingerprint, latest,
                                      pending=bool(offer), collecting=collecting)
    if updated:
        return _grounded_result(conversation, user, config, updated, "not_called")
    if interruption and (not booking_token or offer and offer.get("configuration") == fingerprint):
        reason = "booking_declined" if interruption == "declined" else "booking_changed"
        return {"decision": "intake_cancelled", "outcome": "booking_selection", "reason": reason,
                "reply": safety_text(conversation, reason), "automatic_reply_enabled": config.auto_send_reply}
    if neutral := neutral_reply(latest):
        code, language = neutral
        return _fixed_reply(conversation, config, code, reason="social_reply", language=language)

    is_whatsapp = conversation.channel == BotConversation.Channels.WHATSAPP
    # The signed booking token can represent new-booking intake. An existing
    # visit requires a verified Inbox identity, which this test customer has not supplied.
    if resource_is_enabled(conversation.business, Resources.APPOINTMENTS) and (
        appointment_request_kind(latest, allow_short=is_whatsapp and not collecting)
        or (is_whatsapp and is_change_confirmation(latest))
    ):
        return _handoff(conversation, config, "needs_review", APPOINTMENT_CHANGE_REVIEW, label="appointment_change_review")

    if booking_token and (booking := continue_preview_booking(conversation, config, offer, booking_token, latest)):
        if booking.pop("handoff_required", False):
            return _handoff(conversation, config, "needs_review", booking["reason"], label="staff_booking_required")
        return {"decision": "qualified_only", **booking, "automatic_reply_enabled": config.auto_send_reply}

    try:
        qualification, log = qualify_conversation(conversation=conversation, user=user)
    except AIClientError as error:
        decision = qualification_failure(error)
        if decision.fixed_reply_code:
            error_log = getattr(error, "log", None)
            provider_state = _model_details(error_log).get("provider_state", "unavailable")
            recovered = _recover_grounded(conversation, user, config, provider_state=provider_state)
            if recovered:
                return recovered
            return _fixed_reply(conversation, config, decision.fixed_reply_code, reason=decision.reason,
                                log=error_log) | {"provider_state": provider_state}
        return _failure(conversation, config, decision, stage="qualification")

    decision = resolve_qualified_turn(conversation, config, qualification, log, [latest])
    if updated := interpreted_search(conversation, config, decision, latest):
        return {**_model_details(log), **_grounded_result(conversation, user, config, updated,
                _model_details(log).get("provider_state", "not_called"))}
    if decision.reason in {"ignored_off_topic", "ignored_abuse"}:
        return {**_model_details(log), "outcome": "ignored", "decision": decision.status, "reason": decision.reason}
    if decision.status == "safety_handoff":
        return _handoff(conversation, config, decision.status, decision.reason, log=log)
    if decision.fixed_reply_code:
        if (decision.reason == "clarify_request" and qualification.request_kind in {"business", "uncertain"}
                or decision.reason == "booking_staff_offer" and not config.create_appointment
                and conversation.bot.settings_json.get("view_availability")):
            recovered = _recover_grounded(conversation, user, config, qualification=decision.qualification,
                                          provider_state=_model_details(log).get("provider_state", "not_called"))
            if recovered:
                return recovered
        return _fixed_reply(conversation, config, decision.fixed_reply_code, reason=decision.reason, log=log)

    actions = []
    tools = _resolve_allowed_tools(conversation)
    if config.enabled and config.mode != "off" and decision.status != "qualified_only" and uses_crm_pipeline(
        conversation, config, tools, contact_intake_is_enabled(conversation, config),
    ):
        planned = plan_automatic_actions(conversation, config, decision, tools)
        if config.creation_policy == "automatic":
            try:
                verify_automatic_creation_consent(conversation, config, planned)
            except PermissionDenied:
                return _handoff(conversation, config, "needs_review", AUTOMATIC_CREATION_DENIED,
                                label="action_not_authorized", log=log)
        try:
            assert_resource_enabled(conversation.business, Resources.CLIENTS)
            for tool, resource in (("create_task", Resources.TASKS), ("create_lead", Resources.LEADS),
                                   ("create_deal", Resources.DEALS)):
                if tool in planned:
                    assert_resource_enabled(conversation.business, resource)
            assert_pipeline_can_create_client(conversation, "auto_pipeline")
        except APIException:
            return _handoff(conversation, config, "needs_review", CRM_CREATION_REVIEW,
                            label="action_not_authorized", log=log)
        actions = sorted(planned | {"create_client"})

    automatic = config.auto_send_reply if decision.reason in REPLY_ONLY_REASONS else allows_automatic_reply(config=config, decision=decision)
    automatic = automatic and processing
    if not automatic and not draft_sample:
        return {**_model_details(log), "outcome": "no_reply", "decision": decision.status,
                "summary": decision.qualification.summary, "simulated_actions": actions}

    try:
        result, reply_log, message_context, sources = suggest_bot_reply(
            conversation=conversation, user=user, auto_mode=True, qualification=decision.qualification,
        )
        reply, slots = prepare_automatic_reply(conversation, config, result, reply_log)
    except (AIClientError, APIException) as error:
        failure = reply_failure(error)
        recovered = _recover_grounded(conversation, user, config, qualification=decision.qualification,
                                      provider_state="unavailable") if failure.fixed_reply_code else None
        return {**(recovered or _failure(conversation, config, failure, stage="reply")), "simulated_actions": actions}

    price = next((source for source in sources if source.get("fact") == "price"), None)
    missing_data = reply == safety_text(conversation, "missing_public_fact")
    offer = create_preview_offer(conversation, user, config, slots, reply) if slots and user and automatic else None
    return {
        **_model_details(reply_log), "reply": reply,
        "outcome": "booking_offer" if offer else "missing_data" if missing_data else "reply",
        "decision": decision.status, "reason": decision.reason, "summary": decision.qualification.summary,
        "automatic_reply_enabled": automatic, "sources": sources, "simulated_actions": actions,
        "price_source": {"id": price["id"], "label": price["label"]} if price and not missing_data else None,
        "booking_offer": offer,
        "_handoff_offer": "missing_public_fact" if missing_data else None,
    }


def _failure(conversation, config, decision, *, stage):
    logger.warning("Preview decision after AI failure: bot=%s stage=%s status=%s", conversation.bot_id, stage, decision.status)
    if decision.fixed_reply_code:
        return {**_fixed_reply(conversation, config, decision.fixed_reply_code, reason=decision.reason),
                "provider_state": "unavailable"}
    unavailable = decision.status == "blocked_fallback"
    return {**_handoff(conversation, config, decision.status, decision.reason,
                       label="model_unavailable" if unavailable else None),
            "provider_state": "unavailable" if unavailable else "not_called"}


def _recover_grounded(conversation, user, config, *, qualification=None, provider_state="not_called"):
    from apps.bots.customer_fallback import grounded_fallback

    if not config.auto_send_reply:
        return None
    fallback = grounded_fallback(conversation, config, qualification)
    if fallback is None:
        return None
    return _grounded_result(conversation, user, config, fallback, provider_state)


def _grounded_result(conversation, user, config, fallback, provider_state):
    reply, slots, price, code = fallback
    offer = create_preview_offer(conversation, user, config, slots, reply) if slots and user else None
    return {"reply": reply, "outcome": "booking_offer" if offer else "missing_data" if code in OFFER_CODES else "reply",
            "decision": "qualified_only", "reason": code or "grounded_fallback", "booking_offer": offer,
            "automatic_reply_enabled": True, "price_source": price, "provider_state": provider_state,
            "_handoff_offer": code if code in OFFER_CODES else None}


def _fixed_reply(conversation, config, code, *, reason, language=None, log=None):
    automatic = config.enabled and config.mode != "off" and config.auto_send_reply
    if not automatic and (config.enabled or conversation.bot.status != Bot.Statuses.DRAFT):
        return {**_model_details(log), "outcome": "no_reply", "decision": "qualified_only", "reason": reason}
    return {
        **_model_details(log), "reply": safety_text(conversation, code, language=language),
        "outcome": "clarification" if code == "clarify_request" else "reply",
        "decision": "qualified_only", "reason": reason,
        "automatic_reply_enabled": automatic,
        "_handoff_offer": code if code in OFFER_CODES else None,
    }


def _handoff(conversation, config, decision, reason, *, label=None, log=None):
    notice = handoff_notice_text(conversation) if config.enabled and config.mode != "off" and config.auto_send_reply else ""
    if notice and reason == "medical_urgent":
        notice = safety_text(conversation, "medical_urgent_reply")
    return {**_model_details(log), "outcome": "handoff", "handoff_required": True, "decision": decision,
            "reason": reason, "summary": safety_text(conversation, label or reason), "customer_notice": notice}


def _model_details(log):
    if not log:
        return {}
    return {"provider_state": log.input_json.get("provider_state", "mock"),
            "log_id": log.id, "model": log.model, "provider": log.input_json.get("ai_provider", "")}
