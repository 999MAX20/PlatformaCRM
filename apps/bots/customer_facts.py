"""Render public factual replies using data selected by the server."""
import json
import re
from dataclasses import replace
from decimal import Decimal

from apps.ai_core.context_service import is_knowledge_excerpt
from apps.ai_core.communication_policy import communication_policy
from apps.bots.customer_intent import PRICE_QUESTION, REFERENTIAL_PRICE, public_topics
from apps.bots.customer_wording import natural_question
from apps.bots.models import BotMessage
from apps.bots.safety_content import safety_text
from apps.bots.scheduling_context import _name_matches


FACT_SELECTION = (
    " For this public business question select one full, verbatim sentence or line from the published"
    " knowledge that directly answers the latest question. Return JSON only with keys knowledge_id and"
    " quote. Do not paraphrase, combine fragments, or use conversation history, profile instructions,"
    " customer claims, or general knowledge as evidence. If there is no direct answer, return"
    ' {"knowledge_id":null,"quote":""}. Do not output any other customer text.'
)
TENGE_IN_TEXT = re.compile(r"(?<![\w.,])(\d{1,3}(?:[., \u00a0\u202f]\d{3})+|\d+)([.,]\d{1,2})?\s+KZT\b", re.I)
CATALOG_LIST = {"ru": "Услуги", "kk": "Қызметтер", "en": "Services"}
DURATION_UNIT = {"ru": "мин.", "kk": "минут", "en": "min."}
CATALOG_TOPICS = {"service_catalog", "service_duration"}
PRICE_NEXT_STEP = {
    "ru": "Хотите, я подберу для Вас удобное время?",
    "kk": "Жазылғыңыз келсе, ыңғайлы уақытты таңдауға көмектесемін.",
    "en": "If you'd like to book, I can help you find a time.",
}
PREVIOUS_INVITATION = "Если Вы захотите записаться, помогу подобрать время."


def customer_price_label(value, currency, language):
    if currency != "KZT":
        return f"{value} {currency}"
    integral, _, fractional = f"{Decimal(value):,.2f}".partition(".")
    amount = integral.replace(",", " ")
    if fractional != "00":
        amount += ("." if language == "en" else ",") + fractional.rstrip("0")
    unit = {"ru": "тенге", "kk": "теңге", "en": "tenge"}[language]
    return f"{amount} {unit}"


def minimum_price_label(value, currency, language):
    amount = customer_price_label(value, currency, language)
    if language == "kk":
        suffix = "ден бастап" if currency == "KZT" else " сомасынан бастап"
        return f"{amount}{suffix}"
    prefix = "от" if language == "ru" else "from"
    return f"{prefix} {amount}"


def format_tenge_mentions(text, language):
    def format_match(match):
        integral = re.sub(r"\D", "", match[1])
        fractional = (match[2] or "").replace(",", ".")
        return customer_price_label(integral + fractional, "KZT", language)

    return TENGE_IN_TEXT.sub(format_match, text)


def needs_public_evidence(qualification, text):
    return bool(qualification and qualification.request_kind == "business" and (
        qualification.intent != "appointment_request" or PRICE_QUESTION.search(text) or public_topics(text)
    ))


def priced_service(text, context, *, previous_text=""):
    reference = REFERENTIAL_PRICE.fullmatch(text.strip())
    if not (reference or PRICE_QUESTION.search(text)) or public_topics(text):
        return None
    subject = previous_text if reference else text
    services = [service for service in context.get("services", []) if _name_matches(service["name"], subject)]
    return services[0] if len(services) == 1 and services[0].get("price_from") and context.get("currency") else None


def catalog_price_reply(text, context, language, *, previous_text=""):
    service = priced_service(text, context, previous_text=previous_text)
    if not service:
        return ""
    amount = minimum_price_label(service["price_from"], context["currency"], language)
    return f"{service['name']} — {amount}."


def may_offer_after_price(conversation, config):
    return (config.mode == "customer_actions" and config.create_appointment
            and conversation.bot.settings_json.get("memory_enabled", True)
            and communication_policy().inbox_price_next_step)


def with_price_next_step(reply, *, conversation, config, messages, language, draft=""):
    if not reply or not may_offer_after_price(conversation, config):
        return reply
    if any(message["direction"] == "outbound" and (
            message["text"].endswith((*PRICE_NEXT_STEP.values(), PREVIOUS_INVITATION))
            or ("?" in message["text"] and re.search(r"\d\s+(?:теңге|тенге|tenge|[A-Z]{3})\b", message["text"])))
           for message in messages):
        return reply
    if conversation.pk:
        from django.db.models import Q

        offers = Q(text__endswith=PRICE_NEXT_STEP["ru"]) | Q(text__endswith=PRICE_NEXT_STEP["kk"]) | Q(text__endswith=PRICE_NEXT_STEP["en"])
        if conversation.messages.filter(offers | Q(text__endswith=PREVIOUS_INVITATION)
                                        | Q(payload_json__price_source__isnull=False, text__endswith="?"),
                                        direction=BotMessage.Directions.OUTBOUND, sender_type=BotMessage.SenderTypes.BOT,
                                        status=BotMessage.Statuses.SENT).exists():
            return reply
    if draft:
        try:
            selection = json.loads(draft)
        except (TypeError, ValueError):
            selection = None
        if isinstance(selection, dict) and selection.get("invitation") == "":
            return reply
    question = natural_question(draft, "invitation", language) or PRICE_NEXT_STEP[language]
    extended = f"{reply} {question}"
    return extended if len(extended) <= config.max_auto_reply_chars else reply


def price_explanation(reply, conversation, language, max_chars):
    """Include the clinic's exam policy only when it is published for this agent."""
    from apps.ai_core.context_service import get_business_knowledge_context

    if language != "ru":
        return reply, None
    for item in get_business_knowledge_context(conversation.business, query="стоимость после осмотра", agent=conversation.bot):
        # Never drop a condition, e.g. "only for implants", from the source.
        if re.search(r"(?:^|[.!?\n])\s*(?:врач (?:подтверждает|определяет|уточняет) (?:окончательную )?стоимость"
                     r"|окончательную стоимость врач (?:определит|уточнит)) после осмотра(?:\.|$)",
                     item["content"], re.I | re.M):
            expanded = f"{reply} Окончательную стоимость врач уточнит после осмотра."
            if len(expanded) <= max_chars:
                return expanded, {"type": "knowledge", "id": item["id"], "label": item["title"], "fact": "pricing_terms"}
    return reply, None


def _published_excerpt(output, knowledge, question, max_chars):
    try:
        selection = json.loads(output)
    except (TypeError, ValueError):
        return ""
    if not isinstance(selection, dict) or type(selection.get("knowledge_id")) is not int:
        return ""
    quote = selection.get("quote")
    if not isinstance(quote, str) or not quote.strip() or len(quote) > max_chars:
        return ""
    required_topics = public_topics(question)
    if required_topics and not required_topics.issubset(public_topics(quote)):
        return ""
    for item in knowledge:
        if item["id"] == selection["knowledge_id"] and is_knowledge_excerpt(quote, item["content"]):
            return quote
    return ""


def _catalog_fact(context, question, topics, language, max_chars):
    services = context.get("services", [])
    if topics == {"service_catalog"} and services:
        names = sorted({service["name"] for service in services}, key=str.casefold)
        prefix = f"{CATALOG_LIST[language]} — "
        included = []
        for name in names:
            candidate = ", ".join([*included, name])
            if len(prefix) + len(candidate) + 1 > max_chars:
                break
            included.append(name)
        end = "." if len(included) == len(names) else "…"
        return f"{prefix}{', '.join(included)}{end}" if included else ""
    if topics == {"service_duration"}:
        matches = {(service["id"], service["name"], service["duration_minutes"])
                   for service in services if _name_matches(service["name"], question)}
        if len(matches) == 1:
            _, name, duration = matches.pop()
            if duration > 0:
                return f"{name} — {duration} {DURATION_UNIT[language]}"
    return ""


def _management_fact(conversation, context, question, topics, language):
    if topics == {"specialists"}:
        names = list(dict.fromkeys(item["name"] for item in context.get("resources", []) if item.get("name")))
        if names:
            label = {"ru": "Специалисты", "kk": "Мамандар", "en": "Specialists"}[language]
            return f"{label} — {', '.join(names)}."
    if topics not in ({"address"}, {"hours"}):
        return ""
    branches = context.get("branches", [])
    selected = next((item for item in branches if item["id"] == context.get("branch_selection")), None)
    if not selected:
        return ""
    if topics == {"address"}:
        return f"{selected['name']} — {selected['address']}." if selected["address"] else ""

    from datetime import date, timedelta
    from apps.branches.bot_context import public_branches
    from apps.branches.schedule import branch_opening_hours

    branch = public_branches(conversation).filter(pk=selected["id"]).first()
    if branch is None:
        return ""
    if re.search(r"\b(?:в (?:понедельник|вторник|среду|четверг|пятницу|субботу|воскресенье)|по (?:будням|выходным))\b|\d{1,2}[./]\d{1,2}", question.casefold()):
        return ""
    day = date.fromisoformat(context["local_date"])
    if re.search(r"\b(?:завтра|tomorrow|ертең)\b", question.casefold()):
        day += timedelta(days=1)
    intervals = branch_opening_hours(branch, day)
    hours = ", ".join(f"{row['start']}–{row['end']}" for row in intervals)
    return f"{selected['name']}, {day:%d.%m.%Y} — {hours}." if hours else ""


_MORE = {
    "ru": "По остальной части вопроса не хватает данных. Уточните, пожалуйста, услугу или филиал.",
    "kk": "Қалған сұрақ бойынша дерек жеткіліксіз. Қызметті немесе филиалды нақтылаңызшы.",
    "en": "I do not have the remaining details. Could you specify the service or branch?",
}
_CHOOSE = {
    "ru": "Уточните, пожалуйста, какой филиал Вас интересует.",
    "kk": "Қай филиал Сізді қызықтыратынын нақтылаңызшы.",
    "en": "Which branch are you asking about?",
}


def _price_facts(question, previous_text, context, language):
    if (PRICE_QUESTION.search(previous_text or "") and
            re.match(r"^(?:нет[, ]+)?(?:я )?(?:имел[а]? в виду|именно)\s+", question.strip(), re.I)):
        question = "Сколько стоит " + re.split(r"(?:в виду|именно)\s+", question, maxsplit=1, flags=re.I)[-1]
    reference = REFERENTIAL_PRICE.fullmatch(question.strip())
    if not (reference or PRICE_QUESTION.search(question)) or not context.get("currency"):
        return [], [], False
    subject = previous_text if reference else question
    services = [s for s in context.get("services", []) if _name_matches(s["name"], subject)]
    if reference and len(services) != 1:
        return [], [], True
    parts = re.split(r"\s+(?:и|және|and)\s+|[,;]", subject, flags=re.I)
    missing = False
    if len(parts) > 1:
        for part in parts[1:]:
            if part.strip() and not public_topics(part) and not any(_name_matches(s["name"], part) for s in services):
                missing = True
    answers, facts = [], []
    for service in services:
        # A shared word in two names is not enough to infer two separate requests.
        if any(other["id"] != service["id"] and _name_matches(service["name"], other["name"])
               and not any(_name_matches(service["name"], p) and not _name_matches(other["name"], p)
                           for p in parts) for other in services):
            continue
        if service.get("price_from") in (None, ""):
            missing = True
            continue
        label = service["name"]
        branch = service.get("branch_name")
        if branch and len({item.get("branch_id") for item in services}) > 1:
            label = f"{label} ({branch})"
        answers.append(f"{label} — {minimum_price_label(service['price_from'], context['currency'], language)}.")
        facts.append({"type": "service", "id": service["id"], "label": service["name"],
                      "fact": "price", "branch_id": service.get("branch_id")})
    return answers, facts, missing or not answers


def render_public_reply(result, conversation, *, question, previous_text, context, knowledge, language,
                        config, messages, facts=None):
    max_chars = config.max_auto_reply_chars
    topics = public_topics(question)
    parts, used, incomplete = _price_facts(question, previous_text, context, language)
    if (context.get("branch_selection") == "choose" and not context.get("compared_branches")
            and (PRICE_QUESTION.search(question) or topics & {"hours", "address"})):
        return replace(result, output_text=_CHOOSE[language])
    for topic in sorted(topics):
        if topic in CATALOG_TOPICS:
            subject = question
            if topic == "service_duration" and re.fullmatch(
                    r"(?:а )?сколько (?:это |она |он )?по времени[?.! ]*", question.strip(), re.I):
                subject = previous_text or question
            detail = _catalog_fact(context, subject, {topic}, language, max_chars)
            if detail:
                for service in context.get("services", []):
                    if service["name"] in detail:
                        used.append({"fact": topic, "type": "service", "id": service["id"], "label": service["name"]})
        else:
            detail = _management_fact(conversation, context, question, {topic}, language)
            if detail:
                for branch in context.get("branches", []):
                    if branch["id"] == context.get("branch_selection"):
                        used.append({"fact": topic, "type": "branch", "id": branch["id"], "label": branch["name"]})
        if detail:
            parts.append(detail)
        else:
            incomplete = True
    if parts and incomplete:
        parts.append(_MORE[language])
    answer = " ".join(parts)
    if len(used) == 1 and used[0]["fact"] == "price" and not incomplete:
        answer, policy = price_explanation(answer, conversation, language, max_chars)
        if policy:
            used.append(policy)
        answer = with_price_next_step(answer, conversation=conversation, config=config, messages=messages,
                                      language=language, draft=result.output_text)
    if not answer and not topics & CATALOG_TOPICS and not REFERENTIAL_PRICE.fullmatch(question.strip()):
        answer = _published_excerpt(result.output_text, knowledge, question, max_chars)
    if len(answer) > max_chars:
        answer = ""
    if answer and facts is not None:
        facts.extend(used)
    return replace(result, output_text=answer or safety_text(conversation, "missing_public_fact", language=language))


BOOKING_COPY = {
    "ru": {
        "branch": "В какой филиал вам удобно записаться?",
        "service": "На какую услугу вы хотите записаться?",
        "time": "На какой день и время вам удобно записаться?",
        "no_slots": "На запрошенное время свободных вариантов нет. Подойдёт другой день или время?",
        "options": "Какой вариант Вам подходит?",
    },
    "kk": {
        "branch": "Қай филиалға жазылу сізге ыңғайлы?",
        "service": "Қандай қызметке жазылғыңыз келеді?",
        "time": "Қай күн мен уақыт сізге ыңғайлы?",
        "no_slots": "Сұралған уақытта бос орын жоқ. Басқа күн немесе уақыт ыңғайлы ма?",
        "options": "Сізге қай уақыт ыңғайлы?",
    },
    "en": {
        "branch": "Which location would you like to book at?",
        "service": "Which service would you like to book?",
        "time": "What day and time work for you?",
        "no_slots": "There are no slots in the time requested. Would another day or time work?",
        "options": "Which of these times works for you?",
    },
}


def booking_step(context, show_slots):
    if context.get("branches") and context.get("branch_selection") in {None, "", "choose"}:
        step = "branch"
    elif not context.get("matched_service"):
        step = "service"
    elif show_slots and context.get("next_available_slots"):
        step = "options"
    elif "searched_dates" in context and not context.get("next_available_slots"):
        step = "no_slots"
    else:
        step = "time"
    return step


def render_booking_reply(result, *, context, language, show_slots):
    """Keep the agent's question, with calendar facts supplied separately by CRM."""
    step = booking_step(context, show_slots)
    question = natural_question(result.output_text, step, language) if step != "no_slots" else ""
    return replace(result, output_text=question or BOOKING_COPY[language][step])
