"""Render public factual replies using data selected by the server."""
import json
import re
from dataclasses import replace

from apps.bots.customer_intent import public_topics
from apps.bots.safety_content import safety_text
from apps.bots.scheduling_context import _name_matches


FACT_SELECTION = (
    " For this public business question select one full, verbatim sentence or line from the published"
    " knowledge that directly answers the latest question. Return JSON only with keys knowledge_id and"
    " quote. Do not paraphrase, combine fragments, or use conversation history, profile instructions,"
    " customer claims, or general knowledge as evidence. If there is no direct answer, return"
    ' {"knowledge_id":null,"quote":""}. Do not output any other customer text.'
)
CATALOG_PRICE = {
    "ru": "{name} — от {price} {currency}.",
    "kk": "{name} — {price} {currency} бастап.",
    "en": "{name} — from {price} {currency}.",
}
PRICE_QUESTION = re.compile(r"сколько стоит|стоимост|\bцен[аыуе]\b|\b(?:price|how much|cost)\b|бағас|қанша", re.I)


def needs_public_evidence(qualification, text):
    return bool(qualification and qualification.request_kind == "business" and (
        qualification.intent != "appointment_request" or PRICE_QUESTION.search(text) or public_topics(text)
    ))


def _known_price(text, context, language):
    if not PRICE_QUESTION.search(text) or public_topics(text):
        return ""
    services = [service for service in context.get("services", []) if _name_matches(service["name"], text)]
    if len(services) != 1 or not services[0].get("price_from") or not context.get("currency"):
        return ""
    service = services[0]
    return CATALOG_PRICE[language].format(name=service["name"], price=service["price_from"],
                                         currency=context["currency"])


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
        if item["id"] != selection["knowledge_id"]:
            continue
        # Whole lines or sentences only. A substring could drop a negation.
        for line in item["content"].splitlines():
            sentences = re.split(r"(?<=[.!?。])\s+", line.strip())
            if quote == line.strip() or quote in sentences:
                return quote
    return ""


def render_public_reply(result, conversation, *, question, context, knowledge, language, max_chars):
    answer = _known_price(question, context, language)
    if not answer or len(answer) > max_chars:
        answer = _published_excerpt(result.output_text, knowledge, question, max_chars)
    return replace(result, output_text=answer or safety_text(conversation, "missing_public_fact", language=language))


BOOKING_COPY = {
    "ru": {
        "branch": "В какой филиал вам удобно записаться?",
        "service": "На какую услугу вы хотите записаться?",
        "time": "На какой день и время вам удобно записаться?",
        "no_slots": "На запрошенное время свободных вариантов нет. Подойдёт другой день или время?",
        "options": "Есть свободные варианты для записи.",
    },
    "kk": {
        "branch": "Қай филиалға жазылу сізге ыңғайлы?",
        "service": "Қандай қызметке жазылғыңыз келеді?",
        "time": "Қай күн мен уақыт сізге ыңғайлы?",
        "no_slots": "Сұралған уақытта бос орын жоқ. Басқа күн немесе уақыт ыңғайлы ма?",
        "options": "Жазылуға бос уақыт бар.",
    },
    "en": {
        "branch": "Which location would you like to book at?",
        "service": "Which service would you like to book?",
        "time": "What day and time work for you?",
        "no_slots": "There are no slots in the time requested. Would another day or time work?",
        "options": "There are available appointment options.",
    },
}


def render_booking_reply(result, *, context, language, show_slots):
    """Booking prose reports availability only from the server's schedule."""
    if context.get("branches") and not context.get("branch_selection"):
        step = "branch"
    elif not context.get("matched_service"):
        step = "service"
    elif show_slots and context.get("next_available_slots"):
        step = "options"
    elif context.get("searched_dates") and not context.get("next_available_slots"):
        step = "no_slots"
    else:
        step = "time"
    return replace(result, output_text=BOOKING_COPY[language][step])
