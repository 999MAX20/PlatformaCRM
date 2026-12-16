"""Local, language-aware boundaries for an outstanding booking, never sent to a model."""
import re
import unicodedata

from apps.bots.safety_content import _normalized, greeting_language, obvious_risk


_STOP = re.compile(
    r"\b(?:нет|не\s+(?:надо|нужно|буду|хочу|могу|запис\w*|подходит|подходят|сейчас|готов\w*)|"
    r"отмена|отмени\w*|отказываюсь|передумал[аи]?|стоп|позже|потом|подумаю|пока не|"
    r"no|nope|cancel\w*|stop|later|never mind|not now|do not|don['’]?t|"
    r"жоқ|жок|керек емес|бас тарт\w*|жазба\w*|жазылмай\w*|кейін|болдырма\w*)\b"
)
_CHANGE = re.compile(
    r"\b(?:лучше|друг(?:ой|ая|ое|ую|ие|ом|ого|ому)|вместо|поменя\w*|давайте|завтра|сегодня|"
    r"только\s+(?:после|до|к|в)|после обеда|не .{1,35}мне нуж\w*|другом филиале|перенес\w*|перенести|измен\w*|tomorrow|instead|rather|change|different|another|басқа|ертең|ауыстыр\w*)\b"
)
_NOT_NAME = re.compile(
    r"\b(?:выбираю|беру|подходит|устраивает|или|есть|будет|можете|подскажите|кто|принимает|"
    r"врач\w*|доктор(?:а|у|ом|е)?|специалист\w*|услуг\w*|филиал\w*|оператор\w*|администратор\w*|"
    r"утром|вечером|после|обеда|раньше|позднее|пораньше|попозже|свобод\w*|стоимост\w*|"
    r"option\w*|first|second|third|doctor|branch|service|human|operator|when|where|which|much|cost|"
    r"нұсқа\w*|бірінші|екінші|үшінші|дәрігер\w*|әкімші\w*|қызмет\w*|бөлімше\w*)\b|"
    r"\b(?:а|я|мы|мне|вы|вам|где|как|что|когда|это|почему|како\w+|можно|хочу|запис\w*|скажите|"
    r"сколько|стоит|цен\w*|спасибо|хорошо|понятно|да|окей|время|адрес|нуж\w+|жду|пожалуйста|привет|"
    r"здравствуйте|i|me|my|please|thank\w*|yes|how|what|can|appointment|price|book|"
    r"маған|қайда|қашан|қанша|баға\w*|жазыл\w+|рақмет|рахмет|иә|керек|болады)\b"
)
_NAME_PART = re.compile(r"[^\W\d_]+(?:[-'’][^\W\d_]+)*")

# Only explicit, single-option assent can authorize an action. A model suggestion
# can help narrow a search but is never used as the customer's signature.
_ORDINALS = ("первый", "второй", "третий", "четвертый", "пятый", "шестой", "седьмой", "восьмой")
_OPTION_WORD = re.compile(r"\b(?:" + "|".join(_ORDINALS) + r")\b")
_SELECTION = re.compile(
    r"(?:(?:отлично|хорошо|супер|спасибо|да|ок|окей|ладно|тогда)[,!]?\s+){0,2}"
    # "Запишите на 3" may describe a time or date. Require a marked option in that form.
    r"(?:(?:мне\s+)?(?:нужен|подходит|устраивает|выбираю|беру|давайте|запишите(?: меня)?(?: на(?! (?:тогда )?\d[.!]?$))?|"
    r"i choose|choose|book)\s+(?:тогда\s+)?)?"
    r"(?:(?:вариант|option|нұсқа)\s*)?(?:№\s*)?"
    r"(?P<choice>[1-8](?:-?й)?|" + "|".join(_ORDINALS) + r")"
    r"(?:\s*(?:вариант|нұсқа))?(?:,?\s+(?:подходит|пожалуйста|please))?[.!]?"
)


def explicit_option(text):
    match = _SELECTION.fullmatch(" ".join(text.casefold().replace("ё", "е").split()))
    if match:
        choice = match["choice"]
        return int(choice[0]) if choice[0].isdigit() else _ORDINALS.index(choice) + 1
    return None


def intake_option(text, slots):
    """Only an exact option from the original list can replace a pending choice."""
    number = explicit_option(text)
    return slots[number - 1] if number and number <= len(slots) else None


def ambiguous_option(text):
    value = _normalized(text).replace("ё", "е")
    return bool(_OPTION_WORD.search(value) or re.search(
        r"\b(?:вариант\w*|options?|нұсқа\w*|[1-8]\s*(?:или|or|немесе)\s*[1-8])\b", value,
    ))


_INTAKE_PRICE = re.compile(
    r"(?:(?:подскажите|скажите),? )?(?:а )?(?:сколько (?:это )?(?:будет стоить|стоит|выйдет)|"
    r"(?:какая )?(?:цена|стоимость)|how much(?: (?:is it|will it cost))?|(?:бағасы )?қанша(?: тұрады)?)[?!.]*"
)


def intake_price_question(text):
    return bool(_INTAKE_PRICE.fullmatch(" ".join(_normalized(text).split())))


def booking_interruption(text):
    value = " ".join(_normalized(text).split())
    if _STOP.search(value):
        return "declined"
    if _CHANGE.search(value):
        return "changed"
    return ""


def contact_name(line):
    """Only a structurally unambiguous name can complete a previously selected slot."""
    from apps.bots.customer_handoff_offer import medical_boundary

    line = unicodedata.normalize("NFC", line)
    parts = line.split()
    normalized = _normalized(line).replace("ё", "е")
    if (not 2 <= len(parts) <= 3 or booking_interruption(line) or _NOT_NAME.search(normalized)
            or explicit_option(line) or ambiguous_option(normalized) or greeting_language(line)
            or obvious_risk(line) or medical_boundary(line)):
        return None
    if any(len(part) > 80 or not _NAME_PART.fullmatch(part)
           or sum(c.isalpha() for c in part) < 2 for part in parts):
        return None
    # Ordinary sentence fragments must not be accepted as contact data.
    if any(not part[0].isupper() and part[0].lower() != part[0].upper() for part in parts):
        return None
    return " ".join(parts)


def interrupt_offer(text, *, pending):
    """A fresh negated booking and a reply to an outstanding offer cannot grant consent."""
    from apps.conversations.appointment_requests import appointment_request_kind

    if appointment_request_kind(text, allow_short=False):
        # This is a request about an existing visit. It has a separate
        # identity, authorisation and confirmation flow.
        return ""
    if pending:
        if explicit_option(text):
            return ""
        return booking_interruption(text)
    if re.search(r"\b(?:не хочу запис\w*|не записыва\w*|не записать|отказываюсь от записи|"
                 r"don['’]?t (?:want to )?book|жазылғым келмейді)\b", _normalized(text)):
        return "declined"
    return ""
