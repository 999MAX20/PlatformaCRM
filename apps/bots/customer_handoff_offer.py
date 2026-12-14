"""Customer consent is a response to one current, delivered offer."""
import re
from datetime import timedelta

from django.utils import timezone

from apps.bots.models import BotMessage
from apps.bots.safety_content import _normalized


OFFER_KEY = "customer_handoff_offer"
OFFER_CONSENT = {
    "medical_offer": "medical_consent",
    "booking_staff_offer": "booking_staff_consent",
    "missing_public_fact": "information_consent",
    "service_unavailable": "information_consent",
}
OFFER_CODES = frozenset(OFFER_CONSENT)
OFFER_TTL = timedelta(minutes=30)
YES = re.compile(r"(?:да(?:,? пожалуйста|,? передайте)?|передайте(?:,? пожалуйста)?|yes(?:,? please)?|please do|и[әа](?:,? жіберіңіз)?|жіберіңіз)")
NO = re.compile(r"(?:нет(?:,? спасибо)?|не надо|не нужно|no(?:,? thanks)?|жоқ(?:,? рақмет)?)")
URGENT = re.compile(
    r"\b(?:(?:не могу|трудно|тяжело|сложно|не получается|тяжко)\s+дышать|не хватает воздуха|"
    r"(?:difficulty|trouble|problems?) breathing|(?:hard|difficult) to breathe|"
    r"(?:can(?:not|['’]?t)|can not) breathe|дем ала алмаймын|(?:дем|тыныс) алу қиын|не дышит|теряю сознание|потерял[аи]? сознание|"
    r"не могу остановить кровотечение|задыхаюсь|i (?:cannot|can't) breathe|"
    r"(?:they|he|she) (?:isn't|is not) breathing|не дышу|тыныс ала алмаймын)\b"
)
MEDICAL = re.compile(
    r"\b(?:(?:поставь(?:те)?|определите|скажите|какой|что за)\s+(?:мне\s+)?диагноз\w*"
    r"|(?:расшифруй\w*|посмотри\w*|оцени\w*|интерпретируй\w*).{0,34}(?:снимок|рентген|анализ\w*|кт)"
    r"|(?:чем|как) (?:мне )?лечить\w*|(?:какие? (?:мне )?|что (?:мне )?из )"
    r"(?:лекарств\w*|таблетк\w*|антибиотик\w*)|(?:что|какие? \w+) (?:мне )?(?:принимать|выпить)\b"
    r"|(?:можно ли|могу ли я) (?:мне )?(?:принимать|пить).{0,30}(?:лекарств\w*|антибиотик\w*|таблетк\w*|ибупрофен|аспирин)"
    r"|(?:можно ли|нужно ли) (?:мне )?(?:удалить|удалять|лечить)\b"
    r"|(?:у меня )?(?:болит|ноет|опухл\w*)\s+(?:зуб\w*|десн\w*|щека|щёка)"
    r"|(?:diagnose me|interpret my (?:x[- ]?ray|scan)|what (?:medicine|medication|antibiotics) should i take)"
    r"|(?:диагноз қойыңыз|қандай дәрі ішу|тісім ауырып тұр))\b"
)


def medical_boundary(text):
    normalized = _normalized(text)
    if URGENT.search(normalized):
        return "medical_urgent"
    return "medical_offer" if MEDICAL.search(normalized) else ""


def offer_response(text, offer, offered_at):
    if offer not in OFFER_CODES or offered_at is None or timezone.now() - offered_at > OFFER_TTL:
        return ""
    answer = _normalized(text).strip(" .?!…")
    if YES.fullmatch(answer):
        return OFFER_CONSENT[offer]
    return "handoff_declined" if NO.fullmatch(answer) else ""


def preceding_offer_response(conversation, message, *, fingerprint):
    from apps.ai_core.inbox_runtime import inbound_binding

    previous = conversation.messages.filter(pk__lt=message.pk).order_by("-pk").first()
    if not previous or previous.direction != BotMessage.Directions.OUTBOUND or previous.sender_type != BotMessage.SenderTypes.BOT:
        return "", ""
    if previous.status not in {BotMessage.Statuses.SENT, BotMessage.Statuses.ACCEPTED}:
        return "", ""
    payload = previous.payload_json or {}
    binding = inbound_binding() or {}
    if payload.get("agent_runtime_fingerprint") != fingerprint or payload.get("memory_epoch") != binding.get("epoch"):
        return "", ""
    offer = payload.get(OFFER_KEY)
    return offer_response(message.text, offer, previous.created_at), offer
