"""Bounded CRM replies when the language model cannot complete a routine turn."""
import re
from types import SimpleNamespace

from apps.ai_core.ai_client import AIClientResult
from apps.ai_core.conversation_memory import inbox_memory
from apps.bots.customer_facts import (
    BOOKING_COPY, catalog_price_reply, price_explanation, priced_service, render_booking_reply, with_price_next_step,
)
from apps.bots.customer_intent import (
    DIRECT_PRICE_QUESTION, NEGATED_REQUEST, NEW_BOOKING_REQUEST, REFERENTIAL_PRICE, preceding_customer_text,
)
from apps.bots.customer_language import customer_reply_language
from apps.bots.safety_content import _normalized, greeting_language, safety_text
from apps.bots.scheduling_context import DATE_ISO, DATE_RELATIVE, DATE_TEXT, TIME_TEXT, build_bot_scheduling_context
from apps.businesses.access import Resources
from apps.businesses.capabilities import resource_is_enabled
from apps.conversations.booking import append_booking_offer, format_booking_offer


def _new_booking_request(text):
    return any(NEW_BOOKING_REQUEST.fullmatch(clause.strip())
               for clause in re.split(r"[!?;\n]+|\.(?!\d)", TIME_TEXT.sub(r"\g<hour>:\g<minute>", text)))


def _branch_follow_up(conversation, messages, latest):
    from apps.branches.bot_context import public_branches, selection_from_text

    previous = next((message for message in reversed(messages[:-1]) if message["direction"] == "outbound"), None)
    if not previous or previous["text"].casefold() not in {copy["branch"].casefold() for copy in BOOKING_COPY.values()}:
        return False
    return selection_from_text(latest, list(public_branches(conversation))) not in {None, "choose"}


def grounded_fallback(conversation, config, qualification=None):
    messages = inbox_memory(conversation=conversation)["messages"]
    inbound = [_normalized(item["text"]).strip() for item in messages if item["direction"] == "inbound"]
    if not inbound:
        return None
    latest = inbound[-1]
    parts = re.split(r"[,.!?…\n]+", latest, maxsplit=1)
    if len(parts) == 2 and greeting_language(parts[0]):
        latest = parts[1].strip()
    language = customer_reply_language(conversation, messages=messages)
    from apps.bots.customer_social import is_check_in, social_reply
    if is_check_in(latest):
        return social_reply("", latest, language, messages), [], None, ""
    if DIRECT_PRICE_QUESTION.fullmatch(latest) or REFERENTIAL_PRICE.fullmatch(latest):
        if conversation.bot.settings_json.get("use_management_data", True):
            context = build_bot_scheduling_context(conversation, message_context=messages, booking_only=True,
                                                  qualification=SimpleNamespace(intent="price_question", service_name=""))
            previous = preceding_customer_text(messages)
            source = priced_service(latest, context, previous_text=previous)
            reply = catalog_price_reply(latest, context, language, previous_text=previous)
            if source and len(reply) <= config.max_auto_reply_chars:
                reply, _ = price_explanation(reply, conversation, language, config.max_auto_reply_chars)
                reply = with_price_next_step(reply, conversation=conversation, config=config, messages=messages, language=language)
                return reply, [], {"id": source["id"], "label": source["name"]}, ""
        code = "missing_public_fact"
        return safety_text(conversation, code, language=language), [], None, code

    if NEGATED_REQUEST.search(latest):
        return None
    requested = _new_booking_request(latest)
    temporal = any(pattern.search(latest) for pattern in (DATE_ISO, DATE_TEXT, DATE_RELATIVE, TIME_TEXT))
    continuing = any(_new_booking_request(text) for text in inbound[-5:-1]) and (
        temporal or _branch_follow_up(conversation, messages, latest))
    classified = (qualification and qualification.intent == "appointment_request"
                  and qualification.request_kind == "business" and not qualification.requires_human_review)
    if not (requested or continuing or classified):
        return None
    from apps.bots.readiness import automatic_booking_unavailable
    if config.mode == "customer_actions" and not config.create_appointment:
        from apps.bots.readiness import availability_enabled
        from apps.bots.clinic_readiness import clinic_booking_blocked
        if (availability_enabled(conversation.bot, getattr(conversation, "_preview_actor", None))
                and not clinic_booking_blocked(conversation.bot)):
            context = build_bot_scheduling_context(conversation, message_context=messages, booking_only=True,
                                                  qualification=SimpleNamespace(intent="appointment_request", service_name=""))
            slots = context.get("next_available_slots", [])[:3]
            if not slots:
                reply = render_booking_reply(AIClientResult("", ""), context=context, language=language, show_slots=True)
                return reply.output_text, [], None, "availability_info"
            while slots:
                reply = format_booking_offer(conversation, slots, information_only=True)
                if len(reply) <= config.max_auto_reply_chars:
                    # An informational answer issues neither a selection token nor an actionable offer.
                    return reply, [], None, "availability_info"
                slots = slots[:-1]
    if config.mode == "customer_actions" and (not config.create_appointment or automatic_booking_unavailable(conversation, config)):
        code = "booking_staff_offer"
        return safety_text(conversation, code, language=language), [], None, code
    if not (config.create_appointment and resource_is_enabled(conversation.business, Resources.APPOINTMENTS)):
        return None
    booking = SimpleNamespace(intent="appointment_request", service_name="")
    context = build_bot_scheduling_context(conversation, message_context=messages, booking_only=True, qualification=booking)
    body = render_booking_reply(AIClientResult("", ""), context=context, language=language, show_slots=True)
    reply, slots = append_booking_offer(conversation, context, body.output_text, max_chars=config.max_auto_reply_chars, enabled=True)
    return reply, slots, None, ""
