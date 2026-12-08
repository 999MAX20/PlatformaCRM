"""Deterministic appointment reports for private Formy chats."""
import re
from datetime import date, datetime, time, timedelta

from django.utils import timezone
from rest_framework.exceptions import PermissionDenied

from apps.ai_core.crm_tools import scoped_entities
from apps.ai_core.voice_policy import voice_branch
from apps.ai_core.workflows import assert_employee_tool
from apps.businesses.profiles import profile_spec
from apps.scheduling.availability import business_zone
from apps.scheduling.record_workspace import overlap_interval, record_workspace


REPORT_PAGE_SIZE = 20
PATTERNS = (
    r"(?:собери(?:те)?|покажи(?:те)?|подготовь(?:те)?|сделай(?:те)?) (?:отч[её]т по|аналитику по|аналитику) (?:при[её]мам|при[её]мов|записям|записей) за прошлый месяц",
    r"өткен айдағы қабылдаулар (?:бойынша есепті көрсет(?:іңіз)?|есебін жаса(?:ңыз)?)",
    r"(?:show|prepare|build) (?:me )?(?:the |an? )?appointment report for last month",
)
RESPONSES = {
    "ru": ("Приёмы за прошлый месяц: {total}", "За прошлый месяц доступных приёмов нет."),
    "kk": ("Өткен айдағы қабылдаулар: {total}", "Өткен айда қолжетімді қабылдаулар жоқ."),
    "en": ("Appointments last month: {total}", "No accessible appointments last month."),
}

INTERVAL_PREFIX = re.compile(
    r"^(?:(?:покажи|собери|подготовь|сделай)(?:те)? )?отч[её]т по (?:при[её]мам|записям)\b|"
    r"^(?:(?:show|build|prepare) (?:me )?(?:the |an? )?)?appointment report\b|"
    r"^қабылдаулар бойынша есеп\b"
)
REPORT_DATE = r"(?:\d{4}-\d{2}-\d{2}|\d{2}\.\d{2}\.\d{4})"
REPORT_TIME = r"(?:[01]\d|2[0-3]):[0-5]\d"
REPORT_PERIOD = re.compile(
    rf"(?:(?:за (?:период )?)?(?:с )?|(?:for |from )?)(?P<first>{REPORT_DATE})"
    rf"(?:(?:\s*(?:–|—|\.\.)\s*|\s+(?:по|до|to|through)\s+)(?P<last>{REPORT_DATE}))?"
    rf"(?:\s*(?:,\s*)?(?:с |from )?(?P<start>{REPORT_TIME})"
    rf"\s*(?:по|до|to|–|—|-)\s*(?P<stop>{REPORT_TIME}))?"
)
INTERVAL_COPY = {
    "ru": ("Приёмы за выбранный интервал: {total}", "За выбранный интервал доступных приёмов нет.",
           "Укажите дату или период. Например, «02.12.2026 с 08:00 до 12:00» или «с 01.12.2026 по 07.12.2026». Время можно указать для одного дня.",
           "Отчёт за указанный интервал доступен в профиле стоматологии."),
    "kk": ("Таңдалған аралықтағы қабылдаулар: {total}", "Таңдалған аралықта қолжетімді қабылдаулар жоқ.",
           "Күнді немесе кезеңді көрсетіңіз. Мысалы, «2026-12-02 08:00–12:00» немесе «2026-12-01–2026-12-07». Уақытты бір күнге көрсетуге болады.",
           "Таңдалған аралық есебі стоматология профилінде қолжетімді."),
    "en": ("Appointments in the selected interval: {total}", "No accessible appointments in the selected interval.",
           "Enter a date or range, such as ‘2026-12-02 from 08:00 to 12:00’ or ‘2026-12-01 to 2026-12-07’. Times can be set for a single day.",
           "Reports for a specified interval are available for the dentistry profile."),
}


def is_visit_report(turn):
    if turn.conversation.kind != "voice" or turn.mode != "work":
        return False
    message = " ".join(turn.message.casefold().split()).rstrip(".!?…")
    return any(re.fullmatch(pattern, message) for pattern in PATTERNS)


def _dental_report_enabled(turn):
    profile = profile_spec(turn.conversation.business)
    return profile is not None and profile.key == "dentistry"


def _date(value):
    return datetime.strptime(value, "%d.%m.%Y").date() if "." in value else date.fromisoformat(value)


def _parse_period(text, zone):
    today = timezone.localdate(timezone=zone)
    relative = {"сегодня": today, "today": today, "бүгін": today,
                "вчера": today - timedelta(days=1), "yesterday": today - timedelta(days=1),
                "кеше": today - timedelta(days=1)}
    for word, day in relative.items():
        text = re.sub(rf"\b{word}\b", day.isoformat(), text)
    match = REPORT_PERIOD.fullmatch(text)
    if not match:
        return None
    try:
        first = _date(match["first"])
        last = _date(match["last"]) if match["last"] else first
    except ValueError:
        return None
    window = (match["start"], match["stop"]) if match["start"] else None
    if not (1901 <= first.year <= last.year <= 9998) or not 0 <= (last - first).days <= 3660:
        return None
    if window and (first != last or window[0] >= window[1]):
        return None
    return first, last, window


def interval_visit_report(turn, language):
    if turn.conversation.kind != "voice" or turn.mode != "work":
        return None
    text = " ".join(turn.message.casefold().split()).strip(" .?!…")
    prefix = INTERVAL_PREFIX.match(text)
    zone = business_zone(turn.conversation.business)
    original_branch_id = None
    if prefix:
        period = _parse_period(text[prefix.end():].lstrip(" :"), zone)
    else:
        period = _parse_period(text, zone)
        if period is None:
            return None
        pending = turn.conversation.turns.filter(
                sequence=turn.sequence - 1, memory_epoch=turn.memory_epoch,
                access_fingerprint=turn.access_fingerprint, context_json__visit_interval_pending=True,
        ).values_list("context_json", flat=True).first()
        if pending is None:
            return None
        original_branch_id = pending.get("current_branch")
    heading, empty, ask, unavailable = INTERVAL_COPY.get(language, INTERVAL_COPY["ru"])
    if not _dental_report_enabled(turn):
        return {"response": unavailable, "context": {"provider_state": "no_data"}}
    queryset, branch = report_scope(turn, turn.conversation.owner, pinned_branch_id=original_branch_id)
    if period is None:
        return {"response": ask, "question": ask, "status": "clarifying",
                "context": {"visit_interval_pending": True}}
    first, last, window = period
    return _build_report(turn, queryset, branch, zone, first, last, window, heading, empty, interval=True)


def report_scope(turn, user, *, pinned_branch_id=None):
    business = turn.conversation.business
    assert_employee_tool(business, "crm_read")
    queryset = scoped_entities(business, user, "appointments")
    branch_id = pinned_branch_id or turn.context_json.get("current_branch")
    branch = voice_branch(turn.conversation, user, branch_id) if branch_id else None
    return (queryset.filter(branch=branch) if branch else queryset), branch


def period_rows(queryset, first, stop, zone, window=None):
    starts = datetime.combine(first, time.fromisoformat(window[0]) if window else time.min, tzinfo=zone)
    ends = datetime.combine(first if window else stop, time.fromisoformat(window[1]) if window else time.min, tzinfo=zone)
    return overlap_interval(queryset, starts, ends)


def can_read_report(turn, user, report):
    try:
        if report.get("kind") == "interval" and not _dental_report_enabled(turn):
            return False
        original_branch = report.get("branch") if report.get("kind") == "interval" else None
        queryset, _ = report_scope(turn, user, pinned_branch_id=original_branch["id"] if original_branch else None)
    except PermissionDenied:
        return False
    zone = business_zone(turn.conversation.business)
    if report["timezone"] != str(zone):
        return False
    # Counts include rows beyond the visible sample. Reproject to avoid exposing
    # an old aggregate after assignments or scope changed.
    first = date.fromisoformat(report["from"])
    stop = date.fromisoformat(report["to"]) + timedelta(days=1)
    _, counts = record_workspace(period_rows(queryset, first, stop, zone, report.get("window")),
        actor=user, filters={"ordering": "start_at"})
    return counts == report["counts"]


def previous_month_report(turn, language):
    queryset, branch = report_scope(turn, turn.conversation.owner)
    zone = business_zone(turn.conversation.business)
    stop = timezone.localtime(timezone.now(), zone).date().replace(day=1)
    last = stop - timedelta(days=1)
    first = last.replace(day=1)
    heading, empty = RESPONSES.get(language, RESPONSES["ru"])
    return _build_report(turn, queryset, branch, zone, first, last, None, heading, empty)


def _build_report(turn, queryset, branch, zone, first, last, window, heading, empty, *, interval=False):
    queryset, counts = record_workspace(period_rows(queryset, first, last + timedelta(days=1), zone, window),
        actor=turn.conversation.owner, filters={"ordering": "start_at"})
    total = sum(counts.values())
    visits = list(queryset.values("pk", "start_at", "status", "service__name")[:REPORT_PAGE_SIZE])
    result = {
        "from": first.isoformat(), "to": last.isoformat(), "timezone": str(zone),
        "branch": {"id": branch.pk, "name": branch.name} if branch else None,
        "total": total, "counts": counts,
        "visits": [{"id": row["pk"], "start_at": row["start_at"].isoformat(),
                    "status": row["status"], "service": row["service__name"]} for row in visits],
    }
    if interval:
        result.update(kind="interval", window=window)
    return {"response": heading.format(total=total) if total else empty,
            "references": [{"entity": "appointments", "id": row["pk"]} for row in visits],
            "context": {"visit_report": result, "provider_state": "ready" if total else "no_data"}}
