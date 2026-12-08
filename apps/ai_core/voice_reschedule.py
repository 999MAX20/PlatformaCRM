"""Resolve a reviewed voice move from the employee's wall-clock time."""
from datetime import date, datetime, time, timezone
import re

from apps.scheduling.availability import business_zone


RESCHEDULE_CONTRACT = (
    ' Moving a voice appointment uses tool="crm_transition" and action="reschedule".'
    ' For reschedule, values MUST contain date (YYYY-MM-DD), time (HH:MM),'
    ' time_text (one exact phrase from the employee giving the time), and time_basis (business or utc).'
    ' When both are supplied, never leave values empty or put the new date and time in reason.'
    ' Include resource only if requested. Do not return start_at or make any timezone conversion.'
    ' For explicit UTC, include the adjacent UTC marker in time_text and set time_basis to utc.'
    ' Copy enough of the phrase to preserve morning/afternoon/evening, AM or PM. Ask for an exact'
    ' date and time in HH:MM when either is missing or the hour is ambiguous.'
    ' Use the latest reply to resolve a pending question about the same appointment.'
)

TIME_PROOF = "_voice_reschedule_zone"
_HOURS = {
    word: index for words in (
        "one two three four five six seven eight nine ten eleven twelve",
        "один два три четыре пять шесть семь восемь девять десять одиннадцать двенадцать",
        "бір екі үш төрт бес алты жеті сегіз тоғыз он он_бір он_екі",
    ) for index, word in enumerate((word.replace("_", " ") for word in words.split()), 1)
}
_CLOCK = re.compile(r"([01]?\d|2[0-3]):([0-5]\d)", re.ASCII)
_HOUR = rf"(?P<hour>\d{{1,2}}|{'|'.join(sorted(_HOURS, key=len, reverse=True))})"
_PARTS = (
    rf"(?:at |to )?{_HOUR}(?::(?P<minute>[0-5]\d))? *(?P<part>am|pm|in the morning|in the afternoon|in the evening|at night)",
    rf"(?:в |на )?{_HOUR}(?: час(?:а|ов)?)? (?P<part>утра|дня|вечера|ночи)",
    rf"(?P<part>таңғы|түскі|түстен кейін(?:гі)?|кешкі|түнгі) сағат {_HOUR}(?: ?(?:ға|ге|қа|ке))?",
)
_PM = {"pm", "in the afternoon", "in the evening", "дня", "вечера", "түскі", "түстен кейін", "түстен кейінгі", "кешкі"}
_TIME_SUFFIX = re.compile(r"\s+(?:am|pm|in the (?:morning|afternoon|evening)|at night|утра|дня|вечера|ночи)\b")
_DATE_ONLY = re.compile(r"\d{4}-\d{2}-\d{2}|\d{2}\.\d{2}\.\d{4}")


def is_reschedule(tool, payload):
    return tool == "crm_transition" and payload.get("entity") == "appointments" and payload.get("action") == "reschedule"


def stale_reschedule(tool, payload, business):
    return is_reschedule(tool, payload) and payload.get(TIME_PROOF) != business.timezone


def _clock_from_phrase(phrase):
    if phrase in {"noon", "полдень", "тал түс"}:
        return time(12)
    if phrase in {"midnight", "полночь", "түн ортасы"}:
        return time(0)
    if match := _CLOCK.fullmatch(phrase):
        return time(int(match[1]), int(match[2]))
    for pattern in _PARTS:
        if match := re.fullmatch(pattern, phrase):
            parts = match.groupdict()
            word = parts["hour"]
            hour = int(word) if word.isascii() and word.isdecimal() else _HOURS.get(word)
            if hour and 1 <= hour <= 12:
                hour = hour % 12 + (12 if parts["part"] in _PM else 0)
                return time(hour, int(parts.get("minute") or 0))
    return None


def _pending_message(memory, target_id):
    pending = (memory or {}).get("pending", {})
    steps = pending.get("plan", {}).get("steps", [])
    if (not pending.get("question") or pending.get("state") not in {"clarifying", "superseded"} or len(steps) != 1
            or steps[0].get("entity") != "appointments" or steps[0].get("operation") != "transition"
            or steps[0].get("target_id") != target_id):
        return ""
    return next((entry["text"] for entry in memory.get("messages", [])
                 if entry.get("source_id") == f"TURN-{pending.get('turn_id')}"), "")


def resolve_reschedule(values, *, message, memory, target_id, business):
    required = {"date", "time", "time_text", "time_basis"}
    if not required <= values.keys() or values.keys() - required - {"resource"}:
        raise ValueError("Provide a wall-clock date and time")
    if any(not isinstance(values[field], str) or not values[field].strip() for field in required):
        raise ValueError("Date and time must be supplied")

    evidence = " ".join(values["time_text"].casefold().split())
    quote = rf"(?<![\w:]){re.escape(evidence)}(?![\w:]|\s*[+-]\d{{2}}:\d{{2}})"
    source = " ".join(message.casefold().split())
    reply_date = None
    match = re.search(quote, source)
    if not match:
        # A date-only reply may complete the same pending move. A new time
        # in the reply must never silently inherit the earlier clock.
        prior = " ".join(_pending_message(memory, target_id).casefold().split())
        match = re.search(quote, prior)
        if not _DATE_ONLY.fullmatch(source) or not match:
            raise ValueError("Time must be quoted from the request")
        reply_date = source
        source = prior
    if (_TIME_SUFFIX.match(source[match.end():]) or re.search(r"\b(?:не|not) (?:(?:в|на|at) )?$", source[:match.start()])
            or re.match(r"\s+емес\b", source[match.end():])):
        raise ValueError("Clarify the exact time")

    phrase = re.sub(r"\s+(?:(?:по|in) )?utc$", "", evidence)
    utc = phrase != evidence
    if values["time_basis"] != ("utc" if utc else "business") or (not utc and re.search(r"\butc\b", source)):
        raise ValueError("Clarify the timezone")
    if re.search(r"\b(?:не|not)\s+(?:(?:по|in)\s+)?utc\b", source):
        raise ValueError("Clarify the timezone")
    clock = _clock_from_phrase(phrase)
    if clock is None or clock.strftime("%H:%M") != values["time"]:
        raise ValueError("Clarify the exact time")

    if not re.fullmatch(r"\d{4}-\d{2}-\d{2}", values["date"]):
        raise ValueError("Clarify the date")
    day = date.fromisoformat(values["date"])
    if reply_date is not None and reply_date not in {day.isoformat(), day.strftime("%d.%m.%Y")}:
        raise ValueError("Date differs from the employee's reply")
    wall_clock = datetime.combine(day, clock)
    zone = timezone.utc if utc else business_zone(business)
    start = wall_clock.replace(tzinfo=zone)
    if start.utcoffset() != start.replace(fold=1).utcoffset():
        raise ValueError("Time is ambiguous or does not exist in the selected timezone")
    return {"start_at": start.isoformat(), **({"resource": values["resource"]} if "resource" in values else {})}
