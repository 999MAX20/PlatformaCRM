"""Ground optional task links and explicitly spoken Kazakh calendar years."""
import re
from datetime import datetime

from apps.scheduling.availability import business_zone


def correction_fields(message):
    if re.search(r"\b(?:созда\w*|нов\w*\s+задач\w*|create|new task|жаңа|пациент\w*|клиент\w*)\b", message, re.I):
        return set()
    patterns = {"due_at": r"срок\w*|дедлайн\w*|мерзім\w*|deadline|due",
                "reminder_at": r"напом\w*|еске\s+сал\w*|remind\w*",
                "title": r"названи\w*|назови\w*|атау\w*|title"}
    return {k for k, pattern in patterns.items() if re.search(r"\b(?:" + pattern + r")\b", message, re.I)}


def pending_task_request(message, memory):
    pending = (memory or {}).get("pending", {})
    steps = pending.get("plan", {}).get("steps", [])
    new_task = (re.search(r"\b(?:create|add|new|созда\w*|добав\w*|нов\w*|жаңа|жаса\w*|құр\w*)\b", message, re.I)
                and re.search(r"\b(?:tasks?|задач\w*|тапсырма)\b", message, re.I))
    if (new_task or not pending.get("question") or pending.get("state") not in {"clarifying", "superseded"}
            or len(steps) != 1 or steps[0].get("entity") != "tasks" or steps[0].get("operation") != "create"):
        return message
    previous = next((entry["text"] for entry in (memory or {}).get("messages", [])
                     if entry.get("source_id") == f"TURN-{pending.get('turn_id')}"), "")
    return previous + "\n" + message if previous else message


def task_clients(choices, message, current):
    from apps.ai_core.conversation_router import explicit_target_ids

    ids = explicit_target_ids(message, "clients")
    named = [row for row in choices if row["label"].strip()
             and re.search(r"(?<!\w)" + re.escape(row["label"]) + r"(?!\w)", message, re.I)]
    ids.update(row["id"] for row in named)
    refers_to_client = re.search(
        r"\b(?:this (?:client|patient)|that client|for him|for her|(?:для )?(?:этому|этого) (?:клиент|пациент)\w*|для него|для неё|для нее|осы клиент\w*|оған)\b",
        message, re.I)
    if current and current.get("entity") == "clients" and refers_to_client:
        ids.add(current["id"])
    requested = bool(ids or re.search(r"\b(?:client\w*|patient\w*|клиент\w*|пациент\w*)\b", message, re.I))
    return [row for row in choices if row["id"] in ids], requested


_KK_TENS = {
    "он": 10, "оныншы": 10, "жиырма": 20, "жиырмасыншы": 20,
    "отыз": 30, "отызыншы": 30, "қырық": 40, "қырқыншы": 40,
    "елу": 50, "елуінші": 50, "алпыс": 60, "алпысыншы": 60,
    "жетпіс": 70, "жетпісінші": 70, "сексен": 80, "сексенінші": 80,
    "тоқсан": 90, "тоқсаныншы": 90,
}
_KK_UNITS = dict(zip("бірінші екінші үшінші төртінші бесінші алтыншы жетінші сегізінші тоғызыншы".split(), range(1, 10)))


def explicit_task_year(message):
    # Only a calendar-year phrase is evidence; bare numbers and relative dates
    # must retain their normal planner semantics.
    message = re.sub(r'[«“"][^»”"]*[»”"]', "", message)
    if re.search(r"\b(?:ертең|бүгін|бүрсігүні|tomorrow|today|завтра|сегодня|послезавтра)\b", message, re.I):
        return None
    month = r"(?:қаңтар|ақпан|наурыз|сәуір|мамыр|маусым|шілде|тамыз|қыркүйек|қазан|қараша|желтоқсан)\w*"
    calendar_date = rf"(?=\s+(?:[\w-]+\s+){{0,3}}{month}\b)"
    years = {int(value) for value in re.findall(r"\b((?:19|20)\d{2})\s*[- ]?\s*жыл\w*\b" + calendar_date, message, re.I)}
    for match in re.finditer(r"\bекі\s+мың\s+([а-яәіңғүұқөһ]+(?:\s+[а-яәіңғүұқөһ]+)?)\s+жыл\w*\b" + calendar_date, message, re.I):
        words = match[1].casefold().split()
        if len(words) == 1 and words[0] in _KK_TENS | _KK_UNITS:
            years.add(2000 + (_KK_TENS | _KK_UNITS)[words[0]])
        elif len(words) == 2 and words[0] in _KK_TENS and words[1] in _KK_UNITS:
            years.add(2000 + _KK_TENS[words[0]] + _KK_UNITS[words[1]])
    return next(iter(years)) if len(years) == 1 else None


def preserve_task_year(values, year, business):
    if year is None:
        return
    dates = {}
    for field in ("due_at", "reminder_at"):
        value = values.get(field)
        if value:
            if not isinstance(value, str):
                raise ValueError("Invalid task date")
            parsed = datetime.fromisoformat(value.replace("Z", "+00:00"))
            if parsed.tzinfo is None:
                return  # Existing serializer owns invalid/naive date handling.
            dates[field] = parsed.astimezone(business_zone(business))
    # Different years may describe a legitimate New Year boundary. Do not infer
    # which of those dates a lone spoken year belongs to.
    if len({value.year for value in dates.values()}) == 1:
        for field, value in dates.items():
            if value.year != year:
                values[field] = value.replace(year=year).isoformat()
