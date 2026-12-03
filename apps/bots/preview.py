"""Agent setup rehearsal: saved configuration, shared AI policy, no CRM writes."""
from rest_framework.exceptions import ValidationError

from apps.bots.ai import suggest_bot_reply
from apps.bots.customer_intent import neutral_reply, resolve_customer_intent
from apps.bots.customer_safety import abuse_boundary
from apps.bots.lifecycle import get_bot_readiness
from apps.bots.models import BotConversation
from apps.bots.safety_content import obvious_risk, safety_text
from apps.bots.safety_policy import safety_policy
from apps.conversations.ai_qualification import InvalidConversationQualification, qualify_conversation
from apps.conversations.auto_pipeline import (
    allows_automatic_reply, decide_qualified_pipeline, resolve_auto_pipeline_config,
)
from apps.conversations.booking import append_booking_offer


def preview_agent_dialogue(*, bot, user, messages):
    if bot.scenario != "inbox":
        raise ValidationError({"scenario": "Customer dialogue preview is only available for inbox agents."})
    readiness = get_bot_readiness(bot)
    if not readiness["profile_ready"]:
        raise ValidationError({"profile": "Save an active agent profile before testing."})
    # Deliberately unsaved. AI logs/usage are the only persisted preview effects.
    conversation = BotConversation(business=bot.business, bot=bot, channel="website")
    context = [{"id": None, **message} for message in messages]
    conversation._preview_messages = context
    policy = safety_policy(bot)
    latest = context[-1]["text"]
    reason = "message_too_long" if len(latest) > policy["max_message_chars"] else obvious_risk(latest)
    if reason:
        return _blocked_preview(conversation, readiness, reason)
    config = resolve_auto_pipeline_config(conversation=conversation)
    neutral = neutral_reply(latest)
    if neutral:
        code, language = neutral
        return _fixed_preview(conversation, readiness, config, code, language=language)
    try:
        qualification, qualification_log = qualify_conversation(
            conversation=conversation, user=user, message_context=context,
        )
    except InvalidConversationQualification as exc:
        return _fixed_preview(conversation, readiness, config, "clarify_request",
                              log=exc.log, decision="blocked_fallback")
    qualification, boundary = resolve_customer_intent(conversation, qualification, [latest])
    if boundary == "configured_handoff":
        return _blocked_preview(conversation, readiness, boundary, qualification_log)
    if boundary == "clarify_request":
        return _fixed_preview(conversation, readiness, config, boundary, log=qualification_log)
    if qualification.request_kind == "social":
        return _fixed_preview(conversation, readiness, config, "greeting", log=qualification_log)
    decision = decide_qualified_pipeline(
        config=config, qualification=qualification, ai_log_id=qualification_log.id if qualification_log else None,
    )
    if boundary != "public_information" and decision.status in {
        "needs_review", "blocked_low_confidence", "blocked_risky_intent", "blocked_fallback",
    }:
        return _fixed_preview(conversation, readiness, config, "clarify_request", log=qualification_log)
    abuse = abuse_boundary(conversation, qualification)
    if abuse == "directed_abuse":
        return _blocked_preview(conversation, readiness, abuse, qualification_log)
    if qualification.request_kind == "off_topic" and policy["off_topic_handoff_after"] == 1:
        return _blocked_preview(conversation, readiness, "off_topic", qualification_log)
    log = qualification_log
    reply = ""
    sources = []
    if abuse:
        reply = safety_text(conversation, abuse)
    elif qualification.request_kind == "off_topic" and not policy["allow_first_off_topic"]:
        reply = safety_text(conversation, "boundary")
    else:
        result, log, _, sources = suggest_bot_reply(
            conversation=conversation, user=user, auto_mode=True,
            qualification=qualification, message_context=context,
        )
        reply, _ = append_booking_offer(conversation, log.input_json.get("scheduling_context") or {},
                                        result.output_text, max_chars=config.max_auto_reply_chars,
                                        enabled=config.create_appointment)
    return {
        "reply": reply,
        "handoff_required": False,
        "decision": decision.status,
        "summary": qualification.summary,
        "automatic_reply_enabled": allows_automatic_reply(config=config, decision=decision),
        "automation_enabled": config.enabled and config.mode != "off",
        "readiness": readiness,
        "provider_state": log.input_json.get("provider_state", "mock"),
        "sources": sources,
        "log_id": log.id,
        "model": log.model,
        "provider": log.input_json.get("ai_provider", ""),
    }


def _fixed_preview(conversation, readiness, config, code, *, language=None, log=None, decision="qualified_only"):
    return {
        **_blocked_preview(conversation, readiness, code, log),
        "reply": safety_text(conversation, code, language=language), "handoff_required": False,
        "decision": decision, "summary": "",
        "automatic_reply_enabled": config.enabled and config.auto_send_reply and config.mode != "off",
        "automation_enabled": config.enabled and config.mode != "off",
    }


def _blocked_preview(conversation, readiness, reason, log=None):
    # Rehearsal reports a decision; it never claims an actual operator notification.
    return {
        "reply": "", "handoff_required": True, "decision": "safety_handoff",
        "summary": safety_text(conversation, reason), "automatic_reply_enabled": False,
        "automation_enabled": False, "readiness": readiness, "sources": [],
        "provider_state": log.input_json.get("provider_state", "mock") if log else "not_called",
        "log_id": log.id if log else None, "model": log.model if log else "",
        "provider": log.input_json.get("ai_provider", "") if log else "",
    }
