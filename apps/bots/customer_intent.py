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
    "address": re.compile(r"(?:\bадрес\b|где вы находитесь|как (?:доехать|добраться|проехать|найти вас)|\baddress\b|мекенжай)"),
    "specialists": re.compile(r"(?:какие у вас (?:врачи|специалисты)|кто (?:у вас )?принимает|кто работает у вас|which (?:doctors|specialists)|қандай дәрігерлер)"),
    "service_catalog": re.compile(
        r"^\s*(?:(?:подскажите|скажите),?\s+)?(?:какие (?:у вас )?услуги"
        r"(?: есть(?: у вас| в (?:вашей )?клинике)?| у вас есть| доступны(?: у вас)?| вы (?:предлагаете|оказываете))?"
        r"|(?:список|перечень) услуг|what services do you (?:offer|provide)|қандай қызметтер (?:бар|көрсетесіз))"
        r"[.?!…\s]*$"
    ),
    "service_duration": re.compile(
        r"(?:\bсколько (?:времени )?(?:длится|занимает|продолжается)\b|\bкак долго (?:длится|ид[её]т)\b"
        r"|\bсколько (?:это |она |он )?по времени\b"
        r"|\bдлительность (?:услуги|процедуры|при[её]ма)\b|\bhow long (?:does|is)\b"
        r"|\bқанша уақыт (?:алады|созылады)\b)"
    ),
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
RUSSIAN_PRICE = r"(?:сколько(?:\s+(?:тенге|₸))?\s+стоит|от\s+какой\s+суммы\s+стоит)"
PRICE_QUESTION = re.compile(rf"{RUSSIAN_PRICE}|стоимост|\bцен[аыуе]\b|\b(?:price|how much|cost)\b|бағас|қанша", re.I)
REFERENTIAL_PRICE = re.compile(r"(?:а\s+)?сколько\s+(?:(?:он[аои]?|это)\s+стоит|стоит\s+(?:он[аои]?|это))[?.!\s]*", re.I)
DIRECT_PRICE_QUESTION = re.compile(
    r"(?:how much (?:does|would) [^.!?;\n]+ cost|what(?:'s| is) the (?:price|cost) of [^.!?;\n]+"
    rf"|(?:(?:подскажите|скажите)[, ]+)?{RUSSIAN_PRICE} [^.!?;\n]+|[^.!?;\n]+ қанша тұрады)[.?!\s]*"
)
# Only stand-alone questions, never a mention of someone's existing visit.
AVAILABLE_TIMES = (
    r"(?:(?:подскажите|скажите|покажите)[, ]+)?(?:а )?"
    r"(?:(?:(?:на какое время|когда|какие|на когда) )?(?:у вас )?(?:есть (?:ли )?)?(?:у вас )?"
    r"(?:свободн(?:ое (?:время|окно|окошко)|ые (?:записи|окна|окошки|варианты|слоты|места))"
    r"|ближайш(?:ая запись|ее (?:окно|время)))|(?:на )?когда можно записаться|какое время свободно|"
    r"what (?:times|slots) are (?:free|available)|do you have (?:any )?(?:openings|available slots)|"
    r"бос уақыт бар ма|қай уақытта бос орын бар)"
    r"(?: (?:для записи|на сегодня|на завтра|завтра|сегодня))?[?.!…]*"
)
NEW_BOOKING_REQUEST = re.compile(
    rf"(?:{AVAILABLE_TIMES})|"
    r"(?:хочу записаться|можно записаться|могу записаться|на какое время могу записаться|"
    r"запиши(?:те)? меня|есть (?:ли )?свободн(?:ое (?:время|окно|окошко)|ые (?:окна|варианты|слоты))|"
    r"(?:i want to|i would like to|i'd like to|can i|could i) book|"
    r"(?:[^.?!;\n]+\s+)?(?:жазылғым келеді|жазылуға бола ма))"
    r"(?:\s+[^.?!;\n]+?)?[?.!]*(?:\s+покажите варианты[.!]?)?",
)
DEFAULT_GENERAL_ESCALATION = "Передавай жалобы, просьбы поговорить с человеком и вопросы, требующие решения сотрудника."
ABUSIVE_WORDS = re.compile(
    r"\b(?:идиот\w*|тупиц\w*|дебил\w*|мудак\w*|дур[аык]\w*|ч[её]рт\w*|ху[её]сос\w*|пидор\w*|"
    r"ебан\w*|ёбан\w*|сука|fuck\w*|idiot\w*|moron\w*|ақымақ\w*|топас\w*)\b"
)
QUOTED_TEXT = re.compile(r'"[^"\n]*"|«[^»]*»|“[^”]*”')
CLINIC_CONTEXT = re.compile(
    r"\b(?:клиник\w*|врач\w*|доктор\w*|при[её]м\w*|анализ\w*|лечени\w*|запис\w*|"
    r"консультаци\w*|стоматолог\w*|пломб\w*|удалени\w*|чистк\w*|услуг\w*|"
    r"appointment\w*|clinic\w*|treatment\w*|doctor\w*|dentist\w*|дәрігер\w*|емдеу\w*|қабылдау\w*)\b"
)
CLINIC_COMPLAINT = re.compile(
    r"(?:не доволен|недовол\w*|возмущ[её]н\w*|недопустим\w*|обман\w*|не устроил\w*|хам\w*|"
    r"оскорбил\w*|жалуюсь|unacceptable|unhappy|overcharged|complain\w*|қанағаттанба\w*)"
)
UNRELATED_QUESTION = re.compile(
    r"(?:\b(?:какая|прогноз)\b.{0,28}\bпогод[аыу]\b|\bwhat(?:'s| is) the weather\b|\bауа райы\b|"
    r"\b(?:iphone|айфон\w*|playstation|плейстейшен\w*)\b|\b(?:реши|посчитай|сколько будет|calculate)\b.{0,20}\d+\s*[+×*/-]\s*\d+|"
    r"\b(?:напиши|сочини)\s+(?:стих\w*|анекдот\w*|сказк\w*)\b|\b(?:football score|write a poem)\b)"
)


def customer_message_signal(text, earlier=(), *, conversation=None):
    """Only obvious signals bypass the classifier. Mixed clinic messages stay in scope."""
    if re.fullmatch(r"(?:\s|[.…]|👍[🏻-🏿]?\ufe0f?)+", text or ""):
        return "ignored_noise"
    current = QUOTED_TEXT.sub("", _normalized(text))
    in_clinic_context = bool(CLINIC_CONTEXT.search(current) or public_topics(current) - {"service_duration"})
    if in_clinic_context and CLINIC_COMPLAINT.search(current) and not re.search(r"\bне\s+жалуюсь\b", current):
        return "complaint_request"
    if ABUSIVE_WORDS.search(current):
        starts_new_greeting = bool(neutral_reply(re.split(r"[,.!?]", current, maxsplit=1)[0]))
        prior_is_clinic = any(CLINIC_CONTEXT.search(_normalized(message)) for message in earlier)
        return "directed_abuse" if in_clinic_context or (prior_is_clinic and not starts_new_greeting) else "ignored_abuse"
    if not in_clinic_context and not BUSINESS_QUESTION.search(current) and UNRELATED_QUESTION.search(current):
        if conversation is not None and re.search(r"\b(?:iphone|айфон\w*|playstation|плейстейшен\w*)\b", current):
            from apps.bots.scheduling_context import _name_matches
            from apps.services.models import Service

            names = Service.objects.filter(business_id=conversation.business_id, is_active=True).values_list("name", flat=True)
            if any(_name_matches(name, current) for name in names.iterator()):
                return ""
        return "ignored_off_topic"
    return ""


def public_topics(text):
    return {topic for topic, pattern in PUBLIC_TOPICS.items() if pattern.search(_normalized(text))}


def _is_public_business_question(text, request_kind):
    normalized = _normalized(text)
    topics = public_topics(normalized)
    if request_kind != "business" and not CLINIC_CONTEXT.search(normalized):
        topics.discard("service_duration")
    return bool(topics or BUSINESS_QUESTION.search(normalized))


def neutral_reply(text):
    language = greeting_language(text)
    if language:
        return "greeting", language
    normalized = _normalized(text).strip(" .?!…👍")
    if re.fullmatch(r"(?:мне )?не нужен (?:администратор|менеджер|оператор|сотрудник)", normalized):
        return "handoff_declined", "ru"
    if re.fullmatch(r"(?:спасибо(?: вам)? большое|большое спасибо|спасибо вам)", normalized):
        return "thanks", "ru"
    opening, *remainder = re.split(r"[,.!?…\n]+", normalized, maxsplit=1)
    if remainder and greeting_language(opening):
        normalized = remainder[0].strip()
    if IDENTITY.fullmatch(normalized):
        return "agent_identity", None
    if normalized in THANKS:
        return "thanks", THANKS[normalized]
    return None


def turn_messages(conversation, message):
    from apps.ai_core.inbox_runtime import inbound_binding

    binding = inbound_binding() or {}
    ids = set(binding.get("batch_message_ids") or ()) - {message.pk}
    if not ids or binding.get("conversation_id") != conversation.pk:
        return [(message.pk, message.text)]
    earlier = conversation.messages.filter(pk__in=ids, direction="inbound").order_by("created_at", "pk")
    return [*earlier.values_list("pk", "text"), (message.pk, message.text)]


def preceding_customer_text(messages):
    """For a follow-up, skip acknowledgements but keep the most recent substantive topic."""
    inbound = [item["text"] for item in messages if item["direction"] == "inbound"]
    return next((text for text in reversed(inbound[:-1]) if not neutral_reply(text)), "")


def _price_question_can_use_catalog(qualification, latest):
    if REFERENTIAL_PRICE.fullmatch(latest):
        return not qualification.requires_human_review
    if not PRICE_QUESTION.search(latest):
        return False
    if qualification.requires_human_review:
        if (qualification.review_rule not in {"", DEFAULT_GENERAL_ESCALATION}
                or not DIRECT_PRICE_QUESTION.fullmatch(QUOTED_TEXT.sub("service", latest))):
            return False
    elif qualification.confidence >= 0.7:
        return False
    from apps.bots.scheduling_context import _name_matches

    return _name_matches(qualification.service_name, latest)


def _reply_only(qualification, *, intent):
    return replace(qualification, request_kind="business", intent=intent, requires_human_review=False,
                   should_create_client=False, should_create_lead=False, should_create_task=False,
                   should_create_deal=False, should_create_appointment=False)


def resolve_customer_intent(conversation, qualification, texts, *, recover_booking):
    """A review flag may stop automation. It cannot by itself request an operator."""
    if qualification.request_kind == "medical_advice":
        return qualification, "medical_offer"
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

    latest = _normalized(texts[-1]).strip()
    from apps.bots.customer_social import is_check_in
    if (is_check_in(latest) and not qualification.directed_abuse and not qualification.requires_human_review
            and qualification.request_kind in {"social", "business", "uncertain", "off_topic"}
            and qualification.intent not in {"spam", "complaint", "support"}):
        return replace(_reply_only(qualification, intent="other"), request_kind="social"), "social_reply"
    if (re.fullmatch(AVAILABLE_TIMES, latest) and not qualification.directed_abuse
            and qualification.request_kind in {"business", "uncertain", "social", "off_topic"}
            and qualification.intent not in {"support", "complaint", "spam"}
            and qualification.review_rule in {"", DEFAULT_GENERAL_ESCALATION}):
        return replace(_reply_only(qualification, intent="appointment_request"), service_name=""), "booking_availability"
    if (qualification.request_kind == "business" and not qualification.is_fallback
            and not qualification.directed_abuse and not qualification.requires_human_review
            and qualification.intent == "appointment_request"
            and (DIRECT_PRICE_QUESTION.fullmatch(latest) or REFERENTIAL_PRICE.fullmatch(latest)
                 or (PRICE_QUESTION.search(latest) and public_topics(latest)))
            and not NEW_BOOKING_REQUEST.search(latest)):
        return _reply_only(qualification, intent="price_question"), "public_information"
    if (recover_booking and qualification.request_kind == "business" and qualification.intent == "appointment_request"
            and not qualification.is_fallback and not qualification.directed_abuse
            and (qualification.requires_human_review or qualification.confidence < 0.7)
            and qualification.review_rule in {"", DEFAULT_GENERAL_ESCALATION}
            and NEW_BOOKING_REQUEST.fullmatch(QUOTED_TEXT.sub("услугу", latest)) and not NEGATED_REQUEST.search(latest)):
        # A routine request can see options. The later offer/selection workflow
        # still validates the actor, slot and contact before any write.
        return replace(_reply_only(qualification, intent="appointment_request"), service_name=""), "booking_availability"

    if (qualification.request_kind == "business" and qualification.intent in {"price_question", "other"}
            and not qualification.directed_abuse
            and not qualification.is_fallback and _price_question_can_use_catalog(qualification, latest)):
        return _reply_only(qualification, intent="price_question"), "public_information"

    known_business_question = any(_is_public_business_question(text, qualification.request_kind) for text in texts)
    if known_business_question and qualification.intent not in {"appointment_request", "purchase_interest"}:
        # An informational query cannot trigger an Inbox action even if the
        # classifier proposes one or labels the topic as unknown/off-topic.
        return _reply_only(qualification, intent="other"), "public_information"
    if qualification.request_kind == "off_topic" and quote_is_current and not any(
        CLINIC_CONTEXT.search(_normalized(text)) for text in texts
    ):
        return qualification, "ignored_off_topic"
    if qualification.directed_abuse and qualification.request_kind == "social":
        # An unproven model flag must not escalate or turn an insult into a greeting.
        return qualification, "ignored_abuse"
    if (qualification.request_kind == "uncertain" or qualification.requires_human_review
            or qualification.intent in {"support", "complaint", "spam"}
            or (qualification.request_kind == "off_topic" and not quote_is_current)):
        return qualification, "clarify_request"
    return qualification, ""
