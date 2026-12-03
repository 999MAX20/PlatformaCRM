"""Resolve customer-facing decisions against evidence from the current inbound turn."""
import re
from dataclasses import replace

from apps.bots.safety_content import _normalized, greeting_language, obvious_risk


IDENTITY = re.compile(r"(?:кто (?:вы|ты)|вы (?:бот|робот)|ты бот|who are you|are you a (?:bot|robot)|сіз кімсіз|сен кімсің)")
THANKS = {"спасибо": "ru", "благодарю": "ru", "рақмет": "kk", "рахмет": "kk", "thanks": "en", "thank you": "en"}
PUBLIC_TOPICS = {
    "receipt": re.compile(r"\b(?:чек[аиуые]?|квитанци\w*|receipt\w*|түбіртек\w*)\b"),
    "parking": re.compile(r"\b(?:парков\w*|паркинг\w*|parking|тұрақ\w*)\b"),
    "hours": re.compile(r"(?:график работы|режим работы|до скольки.{0,18}работ|во сколько.{0,18}(?:откры|закры)|opening hours|жұмыс уақыты)"),
    "address": re.compile(r"(?:\bадрес\b|где вы находитесь|как (?:доехать|добраться|найти вас)|\baddress\b|мекенжай)"),
}
BUSINESS_QUESTION = re.compile(
    r"(?:\b(?:у вас|ваша клиника|вы)\b.{0,75}(?:есть|делае|оказыва|предоставля|принимае|можно|услуг)"
    r"|(?:есть ли|оказываете|предоставляете|делаете).{0,55}(?:у вас|услуг)"
    r"|\b(?:do you offer|does your clinic|do you provide|do you perform|сіздерде)\b)"
)
RULE_WORD = re.compile(r"[^\W\d_]{4,}")
RULE_INSTRUCTIONS = {"перед", "менед", "опера", "клиен", "обращ", "вопро", "прави", "эскал", "когда",
                     "escal", "manag", "opera", "custo", "quest", "reque", "staff", "needs", "asks"}
NEGATED_REQUEST = re.compile(r"\b(?:не (?:хочу|нужен|нужна|нужно|надо|передавайте)|no need|do not want|don't want)\b")
ABUSIVE_WORDS = re.compile(r"\b(?:идиот\w*|тупиц\w*|дебил\w*|мудак\w*|дур[аык]\w*|idiot\w*|moron\w*|ақымақ\w*|топас\w*)\b")
QUOTED_TEXT = re.compile(r'"[^"\n]*"|«[^»]*»|“[^”]*”')


def public_topics(text):
    return {topic for topic, pattern in PUBLIC_TOPICS.items() if pattern.search(_normalized(text))}


def neutral_reply(text):
    language = greeting_language(text)
    if language:
        return "greeting", language
    normalized = _normalized(text).strip(" .?!…")
    opening, separator, rest = normalized.partition(",")
    if separator and greeting_language(opening):
        normalized = rest.strip()
    if IDENTITY.fullmatch(normalized):
        return "agent_identity", None
    if normalized in THANKS:
        return "thanks", THANKS[normalized]
    return None


def turn_texts(conversation, message):
    from apps.ai_core.inbox_runtime import inbound_binding

    binding = inbound_binding() or {}
    ids = set(binding.get("batch_message_ids") or ()) - {message.pk}
    if not ids or binding.get("conversation_id") != conversation.pk:
        return [message.text]
    earlier = conversation.messages.filter(pk__in=ids, direction="inbound").order_by("created_at", "pk")
    return [*earlier.values_list("text", flat=True), message.text]


def resolve_customer_intent(conversation, qualification, texts):
    """A review flag may stop automation. It cannot by itself request an operator."""
    evidence = _normalized(qualification.review_evidence).strip()
    matching_turns = [_normalized(text) for text in texts if evidence and evidence in _normalized(text)]
    quote_is_current = bool(matching_turns)
    if quote_is_current and qualification.review_rule and qualification.requires_human_review:
        from apps.bots.ai import get_agent_profile

        profile = get_agent_profile(conversation)
        rules = (profile.escalation_rules_json or {}).get("items", []) if profile else []
        rule_words = {word[:5] for word in RULE_WORD.findall(_normalized(qualification.review_rule))} - RULE_INSTRUCTIONS
        if (qualification.review_rule in rules and any(word in evidence for word in rule_words)
                and any(not NEGATED_REQUEST.search(text) for text in matching_turns)):
            return qualification, "configured_handoff"

    # An ambiguous privacy/safety label stops generation and writes. Explicit
    # requests have already been handled by deterministic admission.
    if qualification.request_kind in {"security", "private_record"}:
        return qualification, "clarify_request"

    if qualification.directed_abuse and not (
        ABUSIVE_WORDS.search(evidence) and any(evidence in QUOTED_TEXT.sub("", text) for text in matching_turns)
    ):
        qualification = replace(qualification, directed_abuse=False)
    if qualification.directed_abuse:
        # Apply the configured abuse policy from a current quote, independently
        # of the model's generic review flag or support label.
        return replace(qualification, requires_human_review=False, intent="other"), ""

    known_business_question = any(public_topics(text) or BUSINESS_QUESTION.search(_normalized(text)) for text in texts)
    if known_business_question and qualification.intent not in {"appointment_request", "purchase_interest"}:
        # An informational query cannot trigger an Inbox action even if the
        # classifier proposes one or labels the topic as unknown/off-topic.
        return replace(qualification, request_kind="business", intent="other", requires_human_review=False,
                       should_create_client=False, should_create_lead=False, should_create_task=False,
                       should_create_deal=False, should_create_appointment=False), "public_information"
    if (qualification.request_kind == "uncertain" or qualification.requires_human_review
            or qualification.intent in {"support", "complaint", "spam"}
            or (qualification.request_kind == "off_topic" and not quote_is_current)):
        return qualification, "clarify_request"
    return qualification, ""
