from apps.ai_core.models import AIRequestLog, AgentProfile
from apps.ai_core.services import run_ai_request
from apps.bots.models import BotMessage
from apps.bots.sales_playbooks import build_sales_playbook_context
from apps.bots.scheduling_context import build_bot_scheduling_context
from apps.bots.ai_settings import validate_ai_settings
from apps.bots.customer_generation import customer_generation
from apps.bots.customer_language import customer_reply_language
from rest_framework.exceptions import PermissionDenied


def build_bot_conversation_context(conversation, limit=12):
    from apps.ai_core.conversation_memory import inbox_memory
    return inbox_memory(conversation=conversation, limit=limit)["messages"]


def get_agent_profile(conversation):
    if conversation.bot.is_deleted or conversation.bot.scenario != "inbox" or conversation.bot.business_id != conversation.business_id:
        raise PermissionDenied("Customer conversations require an inbox agent from the same business.")
    return (
        AgentProfile.objects.filter(business=conversation.business, bot=conversation.bot, is_active=True).order_by("-updated_at").first()
    )


def suggest_bot_reply(*, conversation, user=None, auto_mode=False, qualification=None, message_context=None):
    from dataclasses import replace
    from apps.bots.customer_facts import (
        FACT_SELECTION, booking_step, format_tenge_mentions, may_offer_after_price, needs_public_evidence,
        priced_service, render_booking_reply, render_public_reply,
    )
    from apps.bots.customer_wording import question_contract, reuse_question
    from apps.bots.customer_intent import preceding_customer_text

    agent_profile = get_agent_profile(conversation)
    memory = {}
    if message_context is None:
        from apps.ai_core.conversation_memory import inbox_memory
        memory = inbox_memory(conversation=conversation)
        message_context = memory["messages"]
    from apps.bots.customer_social import SOCIAL_INSTRUCTION, social_reply
    social = auto_mode and getattr(qualification, "request_kind", "") == "social"
    scheduling_context = {} if social else build_bot_scheduling_context(
        conversation, qualification=qualification, message_context=message_context, booking_only=True,
    )
    sales_playbook = build_sales_playbook_context(conversation.business) if auto_mode and scheduling_context.get("booking_intent") else {}
    bot_settings = validate_ai_settings(conversation.bot.settings_json)
    if not social and not scheduling_context.get("booking_intent") and not bot_settings.get("use_management_data", True):
        scheduling_context = {key: scheduling_context[key] for key in ("currency", "timezone", "local_date")}
    model = bot_settings.get("model") if isinstance(bot_settings.get("model"), str) else None
    model_tier = bot_settings.get("model_tier") if isinstance(bot_settings.get("model_tier"), str) else None
    temperature = _float_or_none(bot_settings.get("temperature"))
    last_inbound = next(
        (message for message in reversed(message_context) if message["direction"] == BotMessage.Directions.INBOUND),
        None,
    )
    question = last_inbound["text"] if last_inbound else ""
    language = customer_reply_language(conversation, messages=message_context)
    public_facts = auto_mode and needs_public_evidence(qualification, question)
    agent_instruction = ""
    agent_payload = None
    if agent_profile:
        agent_payload = {
            "id": agent_profile.id,
            "name": agent_profile.name,
            "tone": agent_profile.tone,
            "language": agent_profile.language,
            "role_description": agent_profile.role_description,
            "rules_json": agent_profile.rules_json,
            "allowed_tools_json": agent_profile.allowed_tools_json,
            "escalation_rules_json": agent_profile.escalation_rules_json,
        }
        agent_instruction = (
            f"Agent profile: {agent_profile.name}. "
            f"Role: {agent_profile.role_description or 'CRM assistant'}. "
            f"Tone: {agent_profile.tone}. "
            f"System prompt: {agent_profile.system_prompt or 'Use concise helpful replies.'} "
            f"Allowed tools: {agent_profile.allowed_tools_json or {}}. "
            f"Escalation rules: {agent_profile.escalation_rules_json or {}}. "
        )
    if auto_mode:
        reply_instruction = (
            "Generate a short, helpful bot reply answering the latest customer request in the saved tone. "
            "Do not diagnose, interpret personal medical results, or recommend medicines or treatments. "
            "For medical advice, explain that a clinician can advise and offer help arranging a consultation. "
            "The reply may be sent automatically, so do not promise discounts, final booking, delivery, payment, or availability unless it is explicitly confirmed in context. "
            "When booking is requested, follow the supplied sales_playbook for this business type. "
            "Use available scheduling context when present. Offer only real slots from next_available_slots. "
            "Use service prices from services.price_from and describe them as minimum prices in the resolved customer language when price_from is present. "
            "For a booking request, if service, preferred specialist/resource, day, or exact slot is missing, ask one clear next question instead of inventing details. "
        )
    else:
        reply_instruction = "Generate a short, helpful CRM manager reply for this bot conversation. Do not send it automatically. "

    user_input = agent_instruction + reply_instruction + f"Last inbound message: {last_inbound['text'] if last_inbound else 'No inbound message'}"
    user_input += " Only prices explicitly supplied as price_from are minimum prices: use the resolved customer language (for example, 'from' in English), not a guaranteed final price. Other supplied prices retain their stated meaning. Never claim you booked, cancelled or transferred anything unless a completed action is explicitly supplied by the server."
    user_input += " Use scheduling_context.currency for every price; never infer currency from the message language. Interpret relative dates using scheduling_context.local_date and timezone. next_available_slots are confirmed free slots on their stated dates; do not say a requested date is unavailable when those slots include it."
    # Linking a staff CRM card is not customer authentication. Only the current
    # customer dialogue and public business materials belong in this prompt.
    crm_context = {}
    if social:
        user_input = f"Reply to this check-in from the customer: {question}"
    if scheduling_context:
        user_input += f" Scheduling context: {scheduling_context}"
    if sales_playbook:
        user_input += f" Sales playbook: {sales_playbook}"
    contract = SOCIAL_INSTRUCTION if social else FACT_SELECTION if public_facts else None
    price_invitation = False
    step = ""
    if public_facts or (auto_mode and scheduling_context.get("booking_intent")):
        from apps.conversations.auto_pipeline import resolve_auto_pipeline_config

        channel = conversation.bot.channels.filter(channel=conversation.channel).first()
        config = resolve_auto_pipeline_config(conversation=conversation, channel=channel)
        if public_facts:
            if (priced_service(question, scheduling_context, previous_text=preceding_customer_text(message_context))
                    and may_offer_after_price(conversation, config)):
                price_invitation = True
                step = "invitation"
                contract = question_contract("invitation", language)
        else:
            step = booking_step(scheduling_context, config.create_appointment)
            if step != "no_slots":
                contract = question_contract(step, language)
    result, log = (reuse_question(conversation, step, language, scheduling_context) if auto_mode else None) or customer_generation(
        run_ai_request, conversation=conversation,
        business=conversation.business,
        user=user,
        source=AIRequestLog.Sources.BOT,
        prompt_type="bot_suggest_reply",
        user_input=user_input,
        input_json={
            "bot_id": conversation.bot_id,
            "conversation_id": conversation.id,
            "is_preview": conversation.pk is None,
            "public_fact_selection": public_facts,
            **({"price_invitation": True} if price_invitation else {}),
            "channel": conversation.channel,
            "messages": message_context,
            "conversation_memory": memory,
            "agent_profile": agent_payload,
            "crm_context": crm_context,
            "scheduling_context": scheduling_context,
            "sales_playbook": sales_playbook,
            "bot_settings": {
                "model": model,
                "model_tier": model_tier,
                "temperature": temperature,
            },
        },
        allow_mock=True,
        model=model,
        model_tier=model_tier,
        temperature=temperature,
        response_language=language,
        response_contract=contract,
        reserve_preview_call=getattr(conversation, "_reserve_preview_call", None),
    )
    facts = []
    if social:
        result = replace(result, output_text=social_reply(result.output_text, question, language, message_context))
    elif public_facts:
        result = render_public_reply(result, conversation, question=question, previous_text=preceding_customer_text(message_context),
                                     context=scheduling_context,
                                     knowledge=log.input_json.get("context", []), language=language,
                                     config=config, messages=message_context, facts=facts)
    elif auto_mode and scheduling_context.get("booking_intent"):
        result = render_booking_reply(result, context=scheduling_context, language=language,
                                      show_slots=config.create_appointment)
    result = replace(result, output_text=format_tenge_mentions(result.output_text, language))
    sources = [
        {
            "type": "message",
            "id": message["id"],
            "label": f"Message #{message['id']}",
        }
        for message in message_context
        if message["direction"] == BotMessage.Directions.INBOUND and message.get("id") is not None
    ]
    if agent_payload:
        sources.append(
            {
                "type": "agent_profile",
                "id": agent_payload["id"],
                "label": agent_payload["name"],
            }
        )
    sources.extend(facts)
    if not public_facts:
        sources.extend({"type": "service", "id": service["id"], "label": service["name"]} for service in scheduling_context.get("services", []))
    sources.extend(
        {
            "type": "knowledge",
            "id": item["id"],
            "label": item["title"],
        }
        for item in log.input_json.get("context", [])
        if item.get("id") is not None
    )
    return result, log, message_context, sources


def _float_or_none(value):
    try:
        if value is None:
            return None
        return float(value)
    except (TypeError, ValueError):
        return None
