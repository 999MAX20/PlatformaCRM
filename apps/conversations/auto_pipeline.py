from __future__ import annotations

from copy import copy
from dataclasses import dataclass
from typing import Any
from rest_framework.exceptions import PermissionDenied, ValidationError

from django.utils import timezone

from apps.activities.services import create_activity_event
from apps.ai_core.ai_client import AIClientError
from apps.bots.ai import get_agent_profile, suggest_bot_reply
from apps.bots.inbox_service import send_outbound_message, handoff_conversation
from apps.bots.lifecycle import conversation_ai_block_reason
from apps.bots.models import BotChannel, BotConversation, BotMessage
from apps.bots.runtime_configuration import agent_runtime_fingerprint
from apps.businesses.access import Resources
from apps.businesses.capabilities import resource_is_enabled
from apps.conversations.ai_qualification import ConversationQualification, qualify_conversation
from apps.conversations.booking import (
    BookingResult, _select_offered_slot, append_booking_offer, maybe_create_appointment_from_reply, store_offered_slots,
)
from apps.conversations.booking_contact import intake_fields, intake_pending, open_intake_message
from apps.conversations.pipeline import PIPELINE_META_KEY, run_conversation_pipeline
from apps.integrations.sanitization import sanitize_error_text
from apps.notifications.models import Notification
from apps.notifications.routing import MANAGER_ROLES, create_role_notification


AUTO_PIPELINE_META_KEY = "auto_crm_pipeline"

CONFIRMATION_SUGGEST_ONLY = "suggest_only"
CONFIRMATION_AUTO_LEAD_TASK = "auto_lead_task"
CONFIRMATION_DRAFT_DEAL = "draft_deal"
CONFIRMATION_APPOINTMENT_EXPLICIT = "appointment_explicit"
APPOINTMENT_CONFIRM_STAFF = "staff_booking_required"


@dataclass
class AutoPipelineConfig:
    enabled: bool = False
    mode: str = "off"
    confirmation_mode: str = CONFIRMATION_SUGGEST_ONLY
    min_lead_confidence: float = 0.7
    min_deal_confidence: float = 0.8
    allow_deal_intents: tuple[str, ...] = ("appointment_request", "purchase_interest", "price_question")
    require_review_on_fallback: bool = True
    create_appointment: bool = False
    appointment_confirmation_mode: str = APPOINTMENT_CONFIRM_STAFF
    auto_send_reply: bool = False
    max_auto_reply_chars: int = 900
    creation_policy: str = "staff_confirmation"
    task_creation_policy: str = "staff_confirmation"
    appointment_creation_policy: str = "staff_confirmation"


@dataclass
class AutoPipelineDecision:
    status: str
    reason: str
    qualification: ConversationQualification | None = None
    ai_log_id: int | None = None
    confirmation_policy: dict[str, Any] | None = None
    result: Any = None
    reply_message: BotMessage | None = None
    reply_error: str = ""
    booking: BookingResult | None = None
    runtime_fingerprint: str = ""


def maybe_run_auto_pipeline(*, conversation: BotConversation, message: BotMessage, channel: BotChannel | None = None) -> AutoPipelineDecision:
    from apps.bots.inbound_batching import queue_inbound
    queued = queue_inbound(conversation=conversation, message=message, channel=channel)
    if queued is not None:
        return queued
    from apps.ai_core.inbox_runtime import run_inbound_once
    return run_inbound_once(conversation=conversation, message=message, channel=channel, run=_run_auto_pipeline)


def _run_auto_pipeline(*, conversation: BotConversation, message: BotMessage, channel: BotChannel | None = None) -> AutoPipelineDecision:
    from apps.bots.handoff_notice import send_customer_handoff_notice
    conversation.refresh_from_db()
    was_handoff = conversation.handoff_required
    fingerprint = agent_runtime_fingerprint(conversation)
    decision = _evaluate_auto_pipeline(conversation=conversation, message=message, channel=channel)
    conversation.refresh_from_db()
    if (not was_handoff and conversation.handoff_required and not decision.reply_message
            and decision.status in {"safety_handoff", "needs_review", "blocked_low_confidence",
                                    "blocked_risky_intent", "blocked_fallback"}):
        key = f"booking-review:{message.pk}" if decision.booking else f"customer-handoff:{message.pk}"
        try:
            decision.reply_message = send_customer_handoff_notice(conversation=conversation,
                message=message, fingerprint=fingerprint, idempotency_key=key)
        except (PermissionDenied, ValidationError):
            # Handoff remains effective even if sending is denied (e.g. message quota).
            decision.reply_error = "Customer handoff notice could not be queued."
        conversation.refresh_from_db()
        channel = conversation.bot.channels.filter(channel=conversation.channel).first()
        _save_auto_pipeline_decision(conversation, message,
            resolve_auto_pipeline_config(conversation=conversation, channel=channel), decision)
    return decision


def _evaluate_auto_pipeline(*, conversation: BotConversation, message: BotMessage, channel: BotChannel | None = None) -> AutoPipelineDecision:
    conversation.refresh_from_db()
    channel = conversation.bot.channels.filter(channel=conversation.channel).first()
    fingerprint = agent_runtime_fingerprint(conversation)
    config = resolve_auto_pipeline_config(conversation=conversation, channel=channel)
    contact_pending = intake_pending(conversation)
    if not config.enabled or config.mode == "off":
        if contact_pending:
            _discard_contact_intake(conversation)
        decision = AutoPipelineDecision(status="skipped_disabled", reason="Auto CRM pipeline is disabled.")
        _save_auto_pipeline_decision(conversation, message, config, decision)
        return decision
    contact_intake_enabled = (conversation.channel == BotConversation.Channels.WHATSAPP
                              and bool(intake_fields(conversation)) and config.mode == "customer_actions"
                              and config.create_appointment and config.auto_send_reply
                              and config.appointment_creation_policy == "automatic"
                              and resource_is_enabled(conversation.business, Resources.APPOINTMENTS))
    state_decision = _guard_conversation_state(conversation)
    if state_decision is not None:
        state_decision.confirmation_policy = _confirmation_policy(config)
        _save_auto_pipeline_decision(conversation, message, config, state_decision)
        _write_decision_event(conversation, state_decision)
        return state_decision

    from apps.bots.customer_safety import before_inbound, qualification_boundary, safety_handoff
    from apps.bots.customer_intent import neutral_reply, resolve_customer_intent, turn_texts
    from apps.bots.safety_content import obvious_risk
    envelope = (message.payload_json or {}).get("booking_contact_encrypted")
    if envelope and contact_pending and contact_intake_enabled:
        message = copy(message)
        message.text = open_intake_message(conversation, envelope)
    texts = turn_texts(conversation, message)
    safety_reason = before_inbound(conversation, message) or next(
        (reason for text in texts[:-1] if (reason := obvious_risk(text))), "",
    )
    if safety_reason:
        decision = AutoPipelineDecision(status="skipped_duplicate_text" if safety_reason == "duplicate_text" else "safety_handoff", reason=safety_reason)
        if safety_reason != "duplicate_text":
            safety_handoff(conversation, safety_reason)
        _save_auto_pipeline_decision(conversation, message, config, decision)
        return decision
    language = _standalone_greeting_language(conversation, message)
    if language:
        return _reply_to_greeting(conversation, message, config, fingerprint, language)
    neutral = neutral_reply(message.text)
    if neutral and neutral[0] != "greeting" and all(neutral_reply(text) for text in texts[:-1]):
        code, reply_language = neutral
        return _reply_to_greeting(conversation, message, config, fingerprint, reply_language, reply_code=code)

    if (contact_pending or envelope) and (not contact_pending or not contact_intake_enabled):
        if contact_pending:
            _discard_contact_intake(conversation)
        return AutoPipelineDecision(status="skipped_configuration_changed", reason="Booking intake is no longer enabled.")
    if contact_intake_enabled and (contact_pending or _select_offered_slot(conversation=conversation, text=message.text)):
        booking = maybe_create_appointment_from_reply(conversation=conversation, message=message)
        if booking.status != "skipped":
            decision = AutoPipelineDecision(status=booking.status, reason=booking.reason,
                booking=booking, reply_message=booking.confirmation_message)
            if booking.status == "requires_staff":
                decision.status = "needs_review"
                conversation.refresh_from_db()
                if intake_pending(conversation):
                    _discard_contact_intake(conversation)
                handoff_conversation(conversation, reason=booking.reason)
            conversation.refresh_from_db()
            _save_auto_pipeline_decision(conversation, message, config, decision)
            _write_decision_event(conversation, decision)
            return decision
    try:
        qualification, ai_log = qualify_conversation(conversation=conversation, allow_mock=True)
    except AIClientError as exc:
        if exc.error_code in {"unsafe_customer_context", "unsafe_customer_output", "customer_call_limit"}:
            reason = {"unsafe_customer_context": "unsafe_context", "unsafe_customer_output": "unsafe_output", "customer_call_limit": "call_limit"}[exc.error_code]
            safety_handoff(conversation, reason)
            decision = AutoPipelineDecision(status="safety_handoff", reason=reason)
            _save_auto_pipeline_decision(conversation, message, config, decision)
            return decision
        state_decision = _guard_conversation_state(conversation)
        if state_decision is not None:
            return state_decision
        if exc.error_code == "invalid_qualification":
            decision = AutoPipelineDecision(status="qualified_only", reason="clarify_request", runtime_fingerprint=fingerprint)
            _send_fixed_customer_reply(conversation, message, config, decision, "clarify_request")
            _save_auto_pipeline_decision(conversation, message, config, decision)
            return decision
        decision = AutoPipelineDecision(status="blocked_fallback", reason="AI unavailable; manager review required.")
        if not conversation_ai_block_reason(conversation):
            handoff_conversation(conversation, reason=decision.reason)
        _save_auto_pipeline_decision(conversation, message, config, decision)
        _write_decision_event(conversation, decision)
        return decision
    # A provider call may outlive an owner pause, handoff or readiness change.
    state_decision = _guard_conversation_state(conversation)
    if state_decision is not None:
        state_decision.confirmation_policy = _confirmation_policy(config)
        _save_auto_pipeline_decision(conversation, message, config, state_decision)
        _write_decision_event(conversation, state_decision)
        return state_decision
    if agent_runtime_fingerprint(conversation) != fingerprint:
        decision = AutoPipelineDecision(status="skipped_configuration_changed", reason="Agent configuration changed during qualification.")
        _save_auto_pipeline_decision(conversation, message, config, decision)
        return decision
    qualification, boundary = resolve_customer_intent(conversation, qualification, texts)
    boundary = boundary or qualification_boundary(conversation, message, qualification)
    if boundary:
        decision = AutoPipelineDecision(status="qualified_only", reason=boundary, qualification=qualification,
            ai_log_id=ai_log.id if ai_log else None, runtime_fingerprint=fingerprint)
        if boundary in {"first_off_topic", "public_information"}:
            if config.auto_send_reply:
                _send_auto_reply(conversation=conversation, config=config, decision=decision)
        elif boundary in {"boundary_reply", "abuse_boundary", "clarify_request", "social_reply"}:
            _send_fixed_customer_reply(conversation, message, config, decision,
                                       {"boundary_reply": "boundary", "social_reply": "greeting"}.get(boundary, boundary))
        else:
            safety_handoff(conversation, boundary)
            decision.status = "safety_handoff"
        _save_auto_pipeline_decision(conversation, message, config, decision)
        _write_decision_event(conversation, decision)
        return decision
    decision = decide_qualified_pipeline(config=config, qualification=qualification, ai_log_id=ai_log.id if ai_log else None)
    decision.runtime_fingerprint = fingerprint
    decision.confirmation_policy = _confirmation_policy(config)
    if decision.status in {"needs_review", "blocked_low_confidence", "blocked_risky_intent", "blocked_fallback"}:
        decision.status = "qualified_only"
        decision.reason = "clarify_request"
        _send_fixed_customer_reply(conversation, message, config, decision, "clarify_request")
        _save_auto_pipeline_decision(conversation, message, config, decision)
        _write_decision_event(conversation, decision)
        return decision

    allowed_tools = _resolve_allowed_tools(conversation)
    if decision.status == "qualified_only":
        if _can_auto_reply(config=config, conversation=conversation, decision=decision):
            _send_auto_reply(conversation=conversation, config=config, decision=decision)
        _save_auto_pipeline_decision(conversation, message, config, decision)
        _write_decision_event(conversation, decision)
        return decision

    customer_actions = config.mode == "customer_actions"
    if contact_intake_enabled and not conversation.client_id:
        if _can_auto_reply(config=config, conversation=conversation, decision=decision):
            _send_auto_reply(conversation=conversation, config=config, decision=decision)
        _save_auto_pipeline_decision(conversation, message, config, decision)
        return decision
    if customer_actions and not config.create_appointment and not any(tool in allowed_tools for tool in ("create_client", "create_task", "create_appointment")):
        if _can_auto_reply(config=config, conversation=conversation, decision=decision):
            _send_auto_reply(conversation=conversation, config=config, decision=decision)
        _save_auto_pipeline_decision(conversation, message, config, decision)
        _write_decision_event(conversation, decision)
        return decision

    create_lead = not customer_actions and "create_lead" in allowed_tools and qualification.should_create_lead
    create_task = "create_task" in allowed_tools and qualification.should_create_task
    create_deal = decision.status == "proposed_draft_deal" and "create_deal" in allowed_tools and qualification.should_create_deal
    if create_deal and not resource_is_enabled(conversation.business, Resources.DEALS):
        create_deal = False
        decision.status = "proposed_lead_task"
        decision.reason = "Deal creation is disabled for this business."
    elif decision.status == "proposed_draft_deal" and not create_deal:
        decision.status = "proposed_lead_task"
        decision.reason = ("Deal creation is disabled by the active agent profile." if "create_deal" not in allowed_tools
                           else "Qualification does not propose a draft deal.")
    decision.confirmation_policy["requires_explicit_confirmation"] = [
        action for action, enabled in (("create_lead", create_lead), ("create_task", create_task), ("create_draft_deal", create_deal)) if enabled
    ]
    automatic = config.creation_policy == "automatic"
    automatic_task = automatic and (not customer_actions or config.task_creation_policy == "automatic")
    if automatic:
        create_lead = create_lead and qualification.intent in {"price_question", "purchase_interest", "appointment_request"}
        create_deal = create_deal and qualification.intent in {"purchase_interest", "appointment_request"}
        from apps.bots.automation_policy import automatic_creation_actor
        actions = {name for name, enabled in (("create_lead", create_lead), ("create_task", create_task and automatic_task), ("create_deal", create_deal)) if enabled}
        if not conversation.client_id:
            actions.add("create_client")
        try:
            automatic_creation_actor(conversation, actions, expected_fingerprint=fingerprint)
        except PermissionDenied:
            decision.status = "needs_review"
            decision.reason = "Automatic creation is no longer authorized."
            handoff_conversation(conversation, reason=decision.reason)
            _save_auto_pipeline_decision(conversation, message, config, decision)
            return decision
    # Legacy modes remain proposals until the business explicitly opts in.
    try:
        result = run_conversation_pipeline(
            conversation=conversation,
            create_lead=automatic and create_lead,
            create_deal=automatic and create_deal,
            create_task=automatic_task and create_task,
            use_ai_qualification=False,
            qualification_override=qualification,
            ai_log_id_override=ai_log.id if ai_log else None,
            source="auto_pipeline",
            automatic_creation=automatic,
            expected_runtime_fingerprint=fingerprint,
        )
    except (PermissionDenied, ValidationError):
        decision.status = "needs_review"
        decision.reason = "CRM creation needs staff review. No partial changes were saved."
        handoff_conversation(conversation, reason=decision.reason)
        _save_auto_pipeline_decision(conversation, message, config, decision)
        return decision
    decision.result = result
    if automatic:
        decision.confirmation_policy["requires_explicit_confirmation"] = ["create_task"] if customer_actions and create_task and not automatic_task else []
        decision.confirmation_policy["created"] = result.created
        decision.confirmation_policy["allowed_auto_actions"] = sorted(actions)
        decision.reason = "Enabled automatic CRM actions were processed; see created records for the outcome."
    if config.create_appointment:
        decision.booking = maybe_create_appointment_from_reply(conversation=result.conversation, message=message)
    if decision.booking is not None and decision.booking.status == "requires_staff":
        # The server has rejected autonomous booking (busy/stale slot or policy).
        # Another model reply must not reconfirm that same uncommittable option.
        decision.status = "needs_review"
        decision.reason = decision.booking.reason
        handoff_conversation(result.conversation, reason=decision.reason)
    elif decision.booking is None or decision.booking.status != "booked":
        if _can_auto_reply(config=config, conversation=result.conversation, decision=decision):
            _send_auto_reply(conversation=result.conversation, config=config, decision=decision)
    _notify_pipeline_result(result=result, decision=decision)
    _save_auto_pipeline_decision(result.conversation, message, config, decision)
    _write_decision_event(result.conversation, decision)
    return decision


def _standalone_greeting_language(conversation, message):
    from apps.ai_core.inbox_runtime import inbound_binding
    from apps.bots.safety_content import greeting_language

    def plain_greeting(text, payload):
        payload = payload or {}
        if payload.get("inbound_media") or payload.get("booking_contact_encrypted"):
            return None
        return greeting_language(text)

    language = plain_greeting(message.text, message.payload_json)
    if not language:
        return None
    binding = inbound_binding() or {}
    earlier_ids = set(binding.get("batch_message_ids", ())) - {message.pk}
    if earlier_ids:
        # A trailing greeting must not consume a substantive or unavailable fragment.
        earlier = list(conversation.messages.filter(
            pk__in=earlier_ids, direction=BotMessage.Directions.INBOUND,
        ).values_list("text", "payload_json"))
        if len(earlier) != len(earlier_ids) or any(not plain_greeting(text, payload) for text, payload in earlier):
            return None
    return language


def _reply_to_greeting(conversation, message, config, fingerprint, language, *, reply_code="greeting"):
    decision = AutoPipelineDecision(status="qualified_only", reason="social_reply", runtime_fingerprint=fingerprint)
    _send_fixed_customer_reply(conversation, message, config, decision, reply_code, language=language)
    _save_auto_pipeline_decision(conversation, message, config, decision)
    _write_decision_event(conversation, decision)
    return decision


def _send_fixed_customer_reply(conversation, message, config, decision, code, *, language=None):
    from apps.bots.safety_content import safety_text

    if config.enabled and config.mode != "off" and config.auto_send_reply and not conversation_ai_block_reason(conversation):
        try:
            decision.reply_message = send_outbound_message(
                conversation=conversation,
                text=safety_text(conversation, code, language=language),
                user=None,
                sender_type=BotMessage.SenderTypes.BOT,
                idempotency_key=f"ai-inbound:{message.pk}",
                runtime_fingerprint=decision.runtime_fingerprint,
            )
        except (PermissionDenied, ValidationError):
            decision.reply_error = "Customer reply could not be queued."


def _discard_contact_intake(conversation):
    metadata = dict(conversation.metadata_json or {})
    booking = dict(metadata.get("auto_booking") or {})
    booking.update(status="intake_stopped", offered_slots=[])
    metadata["auto_booking"] = booking
    conversation.metadata_json = metadata
    conversation.save(update_fields=["metadata_json", "updated_at"])


def resolve_auto_pipeline_config(*, conversation: BotConversation, channel: BotChannel | None = None) -> AutoPipelineConfig:
    raw = {}
    if conversation.bot and isinstance(conversation.bot.settings_json, dict):
        raw.update(conversation.bot.settings_json.get(AUTO_PIPELINE_META_KEY) or {})
    if raw.get("mode") != "customer_actions" and channel and isinstance(channel.config_json, dict):
        raw.update(channel.config_json.get(AUTO_PIPELINE_META_KEY) or {})
    own = (conversation.bot.settings_json or {}).get(AUTO_PIPELINE_META_KEY) or {}
    # Agent-level stop switches take precedence over legacy channel overrides.
    if "mode" in own:
        raw.pop("confirmation_mode", None)
        raw["mode"] = own["mode"]
    for switch in ("enabled", "auto_send_reply", "create_appointment"):
        if own.get(switch) is False:
            raw[switch] = False

    mode, confirmation_mode = _resolve_confirmation_mode(raw)
    enabled = bool(raw.get("enabled", mode != "off"))
    create_appointment = bool(raw.get("create_appointment", confirmation_mode == CONFIRMATION_APPOINTMENT_EXPLICIT))
    return AutoPipelineConfig(
        enabled=enabled,
        mode=mode if mode in {"off", "triage", "lead_task", "draft_deal", "customer_actions"} else "off",
        confirmation_mode=confirmation_mode,
        min_lead_confidence=_float(raw.get("min_lead_confidence"), 0.7),
        min_deal_confidence=_float(raw.get("min_deal_confidence"), 0.8),
        allow_deal_intents=tuple(raw.get("allow_deal_intents") or ("appointment_request", "purchase_interest", "price_question")),
        require_review_on_fallback=bool(raw.get("require_review_on_fallback", True)),
        create_appointment=create_appointment,
        appointment_confirmation_mode=APPOINTMENT_CONFIRM_STAFF,
        auto_send_reply=bool(raw.get("auto_send_reply", False)),
        max_auto_reply_chars=max(120, min(_int(raw.get("max_auto_reply_chars"), 900), 2000)),
        creation_policy=((conversation.bot.settings_json or {}).get(AUTO_PIPELINE_META_KEY) or {}).get("creation_policy", "staff_confirmation"),
        task_creation_policy=own.get("task_creation_policy", own.get("creation_policy", "staff_confirmation")),
        appointment_creation_policy=own.get("appointment_creation_policy", own.get("creation_policy", "staff_confirmation")),
    )


def decide_qualified_pipeline(
    *,
    config: AutoPipelineConfig,
    qualification: ConversationQualification,
    ai_log_id: int | None,
) -> AutoPipelineDecision:
    if qualification.intent in {"support", "complaint"}:
        return AutoPipelineDecision(status="blocked_risky_intent", reason=f"Manager review required: {qualification.intent}.", qualification=qualification, ai_log_id=ai_log_id)
    if config.mode == "customer_actions":
        if qualification.requires_human_review or _is_fallback(qualification):
            return AutoPipelineDecision(status="needs_review", reason="Human review is required.", qualification=qualification, ai_log_id=ai_log_id)
        if qualification.intent == "spam":
            return AutoPipelineDecision(status="blocked_risky_intent", reason="Spam requires human review.", qualification=qualification, ai_log_id=ai_log_id)
        if qualification.confidence < 0.7:
            return AutoPipelineDecision(status="blocked_low_confidence", reason="Classification requires human review.", qualification=qualification, ai_log_id=ai_log_id)
        return AutoPipelineDecision(status="proposed_actions", reason="Process permitted customer actions.", qualification=qualification, ai_log_id=ai_log_id)
    if qualification.requires_human_review and not _is_fallback(qualification) and not _can_continue_with_review_flag(config, qualification):
        return AutoPipelineDecision(status="needs_review", reason="AI marked the conversation for human review.", qualification=qualification, ai_log_id=ai_log_id)
    if config.mode == "triage":
        return AutoPipelineDecision(status="qualified_only", reason="Triage mode stores qualification without CRM mutations.", qualification=qualification, ai_log_id=ai_log_id)

    if _is_fallback(qualification) and config.require_review_on_fallback:
        return AutoPipelineDecision(status="blocked_fallback", reason="Fallback qualification requires manager review.", qualification=qualification, ai_log_id=ai_log_id)

    if qualification.intent in {"spam", "support", "complaint"}:
        return AutoPipelineDecision(status="blocked_risky_intent", reason=f"Risky/non-sales intent: {qualification.intent}.", qualification=qualification, ai_log_id=ai_log_id)

    if qualification.requires_human_review and not _can_continue_with_review_flag(config, qualification):
        return AutoPipelineDecision(status="needs_review", reason="AI marked the conversation for human review.", qualification=qualification, ai_log_id=ai_log_id)

    if qualification.confidence < config.min_lead_confidence:
        return AutoPipelineDecision(status="blocked_low_confidence", reason="Confidence is below lead/task threshold.", qualification=qualification, ai_log_id=ai_log_id)

    if config.mode == "draft_deal":
        if qualification.intent not in config.allow_deal_intents:
            return AutoPipelineDecision(status="proposed_lead_task", reason="Intent is not allowed for a draft deal proposal.", qualification=qualification, ai_log_id=ai_log_id)
        if qualification.confidence < config.min_deal_confidence:
            return AutoPipelineDecision(status="proposed_lead_task", reason="Confidence is below deal threshold; proposing lead/task only.", qualification=qualification, ai_log_id=ai_log_id)
        return AutoPipelineDecision(status="proposed_draft_deal", reason="Draft deal requires staff confirmation.", qualification=qualification, ai_log_id=ai_log_id)

    return AutoPipelineDecision(status="proposed_lead_task", reason="Lead/task creation requires staff confirmation.", qualification=qualification, ai_log_id=ai_log_id)


def _guard_conversation_state(conversation: BotConversation) -> AutoPipelineDecision | None:
    from apps.ai_core.inbox_runtime import is_current_inbound
    if not is_current_inbound(conversation):
        return AutoPipelineDecision(status="skipped_superseded", reason="A newer customer message replaced this request.")
    reason = conversation_ai_block_reason(conversation)
    descriptions = {
        "handoff": "Conversation is handed off to a manager.",
        "bot_paused": "Bot is paused for this conversation.",
        "inactive": "Conversation is not active.",
        "agent_unready": "AI agent is paused, draft or not ready.",
        "channel_inactive": "Conversation channel is not active.",
    }
    if reason:
        return AutoPipelineDecision(status=f"skipped_{reason}", reason=descriptions[reason])
    return None


def _save_auto_pipeline_decision(conversation: BotConversation, message: BotMessage, config: AutoPipelineConfig, decision: AutoPipelineDecision) -> None:
    from apps.ai_core.inbox_runtime import is_current_inbound
    if not is_current_inbound(conversation):
        return
    conversation.refresh_from_db(fields=["metadata_json"])
    metadata = dict(conversation.metadata_json or {})
    metadata[AUTO_PIPELINE_META_KEY] = {
        "status": decision.status,
        "reason": decision.reason,
        "mode": config.mode,
        "confirmation_policy": decision.confirmation_policy or _confirmation_policy(config),
        "message_id": message.id,
        "ai_log_id": decision.ai_log_id,
        "qualification": decision.qualification.to_dict() if decision.qualification else None,
        "pipeline": metadata.get(PIPELINE_META_KEY),
        "auto_reply": _auto_reply_meta(decision),
        "booking": _booking_meta(decision),
        "decided_at": timezone.now().isoformat(),
    }
    conversation.metadata_json = metadata
    conversation.save(update_fields=["metadata_json", "updated_at"])


def _write_decision_event(conversation: BotConversation, decision: AutoPipelineDecision) -> None:
    create_activity_event(
        business=conversation.business,
        instance=conversation,
        client=conversation.client,
        source="auto_pipeline",
        event_type=f"auto_pipeline_{decision.status}",
        text=f"Auto CRM pipeline: {decision.status}",
        metadata={
            "conversation_id": conversation.id,
            "status": decision.status,
            "reason": decision.reason,
            "confirmation_policy": decision.confirmation_policy,
            "qualification": decision.qualification.to_dict() if decision.qualification else None,
            "ai_log_id": decision.ai_log_id,
            "auto_reply_message_id": decision.reply_message.id if decision.reply_message else None,
            "auto_reply_error": decision.reply_error,
        },
    )


def _can_auto_reply(*, config: AutoPipelineConfig, conversation: BotConversation, decision: AutoPipelineDecision) -> bool:
    if conversation_ai_block_reason(conversation):
        return False
    return allows_automatic_reply(config=config, decision=decision)


def allows_automatic_reply(*, config: AutoPipelineConfig, decision: AutoPipelineDecision) -> bool:
    """Shared content policy; runtime additionally checks channel/lifecycle state."""
    if not config.enabled or config.mode == "off" or not config.auto_send_reply:
        return False
    if decision.status not in {"proposed_lead_task", "proposed_draft_deal", "proposed_actions", "qualified_only"}:
        return False
    qualification = decision.qualification
    if qualification and (
        qualification.intent in {"spam", "support", "complaint"}
        or (_is_fallback(qualification) and config.require_review_on_fallback)
        or (qualification.requires_human_review and not _can_continue_with_review_flag(config, qualification))
    ):
        return False
    return True


def _resolve_confirmation_mode(raw: dict[str, Any]) -> tuple[str, str]:
    confirmation_mode = str(raw.get("confirmation_mode") or "").strip()
    if confirmation_mode == CONFIRMATION_SUGGEST_ONLY:
        return "triage", confirmation_mode
    if confirmation_mode == CONFIRMATION_AUTO_LEAD_TASK:
        return "lead_task", confirmation_mode
    if confirmation_mode == CONFIRMATION_DRAFT_DEAL:
        return "draft_deal", confirmation_mode
    if confirmation_mode == CONFIRMATION_APPOINTMENT_EXPLICIT:
        return "lead_task", confirmation_mode

    mode = str(raw.get("mode") or "off")
    if mode == "customer_actions":
        return mode, "customer_actions"
    if mode == "triage":
        return mode, CONFIRMATION_SUGGEST_ONLY
    if mode == "lead_task":
        return mode, CONFIRMATION_AUTO_LEAD_TASK
    if mode == "draft_deal":
        return mode, CONFIRMATION_DRAFT_DEAL
    return "off", CONFIRMATION_SUGGEST_ONLY


def _confirmation_policy(config: AutoPipelineConfig) -> dict[str, Any]:
    return {
        "mode": config.creation_policy,
        "crm_mode": config.mode,
        "allowed_auto_actions": ["create_client"] if config.mode in {"lead_task", "draft_deal", "customer_actions"} else [],
        "requires_explicit_confirmation": [],
        "staff_only_actions": ["create_appointment", "reschedule_appointment", "cancel_appointment", "change_deal_result"],
        "appointment_confirmation_mode": config.appointment_confirmation_mode if config.create_appointment else "disabled",
    }



def _send_auto_reply(*, conversation: BotConversation, config: AutoPipelineConfig, decision: AutoPipelineDecision) -> None:
    try:
        from apps.ai_core.inbox_runtime import inbound_binding, is_current_inbound
        if not is_current_inbound(conversation):
            return
        fingerprint = decision.runtime_fingerprint or agent_runtime_fingerprint(conversation)
        if agent_runtime_fingerprint(conversation) != fingerprint:
            decision.reply_error = "Automatic reply stopped because agent configuration changed."
            return
        conversation.refresh_from_db()
        result, log, _message_context, _sources = suggest_bot_reply(conversation=conversation, user=None, auto_mode=True, qualification=decision.qualification)
        if conversation_ai_block_reason(conversation) or not is_current_inbound(conversation):
            decision.reply_error = "Automatic reply stopped because AI is no longer eligible."
            return
        if agent_runtime_fingerprint(conversation) != fingerprint:
            decision.reply_error = "Automatic reply stopped because agent configuration changed."
            return
        text = (result.output_text or "").strip()
        if not text:
            raise AIClientError(code="empty_customer_reply", retryable=False)
        scheduling_context = (log.input_json or {}).get("scheduling_context") if log else {}
        text, slots = append_booking_offer(conversation, scheduling_context or {}, text,
                                           max_chars=config.max_auto_reply_chars, enabled=config.create_appointment)
        binding = inbound_binding()
        message = send_outbound_message(conversation, text, user=None, sender_type=BotMessage.SenderTypes.BOT,
            runtime_fingerprint=fingerprint, idempotency_key=f"ai-inbound:{binding['message_id']}" if binding else "")
        payload = dict(message.payload_json or {})
        payload.update(
            {
                "auto_crm_pipeline": True,
                "auto_reply_ai_log_id": log.id if log else None,
                "auto_pipeline_status": decision.status,
            }
        )
        message.payload_json = payload
        message.save(update_fields=["payload_json"])
        decision.reply_message = message
        if scheduling_context:
            store_offered_slots(conversation=conversation, scheduling_context={"next_available_slots": slots}, ai_log_id=log.id if log else None,
                                runtime_fingerprint=fingerprint, offer_message_id=message.id)
    except Exception as exc:
        decision.reply_error = sanitize_error_text(exc)
        conversation.refresh_from_db()
        if (getattr(exc, "error_code", "") == "customer_call_limit"
                and is_current_inbound(conversation)
                and conversation.handoff_required
                and (conversation.ai_safety_state or {}).get("reason") == "call_limit"):
            # The provider admission guard already performed this handoff.
            decision.status = "safety_handoff"
            decision.reason = "call_limit"
            return
        if not conversation_ai_block_reason(conversation) and is_current_inbound(conversation):
            if getattr(exc, "error_code", "") in {"unsafe_customer_context", "unsafe_customer_output"}:
                from apps.bots.customer_safety import safety_handoff
                safety_handoff(conversation, "unsafe_context" if exc.error_code == "unsafe_customer_context" else "unsafe_output")
                decision.status = "safety_handoff"
            else:
                handoff_conversation(conversation, reason="AI reply unavailable; manager review required.")
                decision.status = "blocked_fallback"
            decision.reason = "AI reply unavailable; manager review required."


def _auto_reply_meta(decision: AutoPipelineDecision) -> dict[str, Any] | None:
    if not decision.reply_message and not decision.reply_error:
        return None
    return {
        "message_id": decision.reply_message.id if decision.reply_message else None,
        "status": decision.reply_message.status if decision.reply_message else "failed",
        "error": decision.reply_error or decision.reply_message.error_text,
    }


def _booking_meta(decision: AutoPipelineDecision) -> dict[str, Any] | None:
    if decision.booking is None:
        return None
    return {
        "status": decision.booking.status,
        "reason": decision.booking.reason,
        "appointment_id": decision.booking.appointment.id if decision.booking.appointment else None,
        "confirmation_message_id": decision.booking.confirmation_message.id if decision.booking.confirmation_message else None,
    }


def _notify_pipeline_result(*, result, decision: AutoPipelineDecision) -> None:
    proposed = (decision.confirmation_policy or {}).get("requires_explicit_confirmation", [])
    if not proposed or not result.created["client"]:
        return
    text = f"ИИ подготовил предложение для диалога. Требуется подтверждение сотрудника. Следующий шаг: {decision.qualification.next_action if decision.qualification else 'проверить диалог'}"
    create_role_notification(
        business=result.conversation.business,
        preferred_user=result.conversation.assigned_to or (result.lead.responsible_user if result.lead and result.lead.responsible_user_id else None),
        roles=MANAGER_ROLES,
        client=result.client,
        category=Notification.Categories.SALES,
        priority=Notification.Priorities.HIGH if result.deal else Notification.Priorities.NORMAL,
        text=text,
        action_url=f"/app/conversations?conversation={result.conversation.id}",
        action_label="Открыть чат",
    )


def _is_fallback(qualification: ConversationQualification) -> bool:
    return qualification.is_fallback


def _can_continue_with_review_flag(config: AutoPipelineConfig, qualification: ConversationQualification) -> bool:
    # High sales confidence is not permission to ignore an explicit review
    # decision, including a matched owner escalation rule.
    return _is_fallback(qualification) and not config.require_review_on_fallback


def _float(value, default: float) -> float:
    try:
        return float(value)
    except (TypeError, ValueError):
        return default


def _int(value, default: int) -> int:
    try:
        return int(value)
    except (TypeError, ValueError):
        return default


def _resolve_allowed_tools(conversation: BotConversation) -> set[str]:
    profile = get_agent_profile(conversation)
    if profile is None:
        return set()
    raw_tools = (profile.allowed_tools_json or {}).get("tools")
    if not isinstance(raw_tools, list):
        return set()
    return {str(tool) for tool in raw_tools}
