"""Recognize explicit appointment changes without inferring consent or availability."""
import re
from datetime import date


APPOINTMENT_REQUESTS = {
    "reschedule": re.compile(
        r"^(?:(?:я\s+)?хочу\s+|можно\s+|пожалуйста,?\s+)?перенес(?:ти|ите)\s+(?:мою\s+)?(?:запись|при[её]м)\b"
        r"|^(?:please\s+|(?:can|could)\s+you\s+|i\s+want\s+to\s+)?reschedule\s+my\s+appointment\b"
        r"|^қабылдауды\s+(?:басқа\s+(?:күнге|уақытқа)\s+)?ауыстыр(?:у|ыңыз)\b",
    ),
    "cancel": re.compile(
        r"^(?:(?:я\s+)?хочу\s+|можно\s+|пожалуйста,?\s+)?отмен(?:ить|ите)\s+(?:мою\s+)?(?:запись|при[её]м)\b"
        r"|^(?:please\s+|(?:can|could)\s+you\s+|i\s+want\s+to\s+)?cancel\s+my\s+appointment\b"
        r"|^қабылдаудан\s+бас\s+тарт(?:у|амын)\b",
    ),
}
SHORT_REQUESTS = {
    "отмена": "cancel", "отменить": "cancel", "не приду": "cancel", "cancel": "cancel",
    "перенести": "reschedule", "перенос": "reschedule", "другое время": "reschedule",
    "другой день": "reschedule", "reschedule": "reschedule",
}
RU_MONTHS = (
    "января", "февраля", "марта", "апреля", "мая", "июня",
    "июля", "августа", "сентября", "октября", "ноября", "декабря",
)
REQUESTED_SLOT = re.compile(
    rf"\s(?:на|to)\s+(?:(?P<iso>\d{{4}}-\d{{2}}-\d{{2}})|"
    rf"(?P<day>\d{{1,2}})\s+(?P<month>{'|'.join(RU_MONTHS)})(?:\s+(?P<year>\d{{4}}))?)"
    r"\s+(?:(?:в|at)\s+)?(?P<time>(?:[01]\d|2[0-3]):[0-5]\d)[.!?]?$",
)


def original_slot(message, today):
    parts = re.split(r"\s(?:с|from)\s+", message.strip().casefold(), maxsplit=1)
    if len(parts) != 2:
        return None
    original = re.split(r"\s(?:на|to)\s+", parts[1], maxsplit=1)[0]
    return requested_slot(f" на {original}", today)


def requested_slot(message, today):
    match = REQUESTED_SLOT.search(message)
    if not match:
        return None
    try:
        if match["iso"]:
            requested = date.fromisoformat(match["iso"])
        else:
            month, day = RU_MONTHS.index(match["month"]) + 1, int(match["day"])
            year = int(match["year"]) if match["year"] else today.year + ((month, day) < (today.month, today.day))
            requested = date(year, month, day)
    except ValueError:
        return None
    return (requested.isoformat(), match["time"]) if requested >= today else None


def appointment_request_kind(text, *, allow_short=False):
    message = text.strip().casefold()
    short = SHORT_REQUESTS.get(message.rstrip(".!?")) if allow_short else None
    if short:
        return short
    matches = [kind for kind, pattern in APPOINTMENT_REQUESTS.items() if pattern.search(message)]
    return matches[0] if len(matches) == 1 else None


def has_appointment_preference(text, kind):
    normalized = text.strip().casefold().rstrip(".!?")
    return normalized not in SHORT_REQUESTS and APPOINTMENT_REQUESTS[kind].fullmatch(normalized) is None
