"""Clinic shift handoff from the same read scope and statuses as CRM."""
from datetime import date, datetime, time, timedelta
from hashlib import sha256
import json
import re

from django.db.models import Count, F, Q
from django.utils import timezone
from rest_framework.exceptions import PermissionDenied

from apps.ai_core.crm_tools import scoped_entities
from apps.ai_core.voice_clinic_facts import clinic_facts_available
from apps.ai_core.workflows import assert_employee_tool
from apps.core.domain_errors import ModuleDisabled
from apps.scheduling.availability import business_zone
from apps.scheduling.record_workspace import PLANNED_STATUSES, overlap_interval
from apps.tasks.selectors import ACTIVE_TASK_STATUSES


COMMAND = re.compile(
    r"(?:что нужно передать следующей смене|(?:покажи )?сводк[ау] (?:для )?передачи смены|передача смены|"
    r"ауысымды тапсыру қорытындысы|келесі ауысымға не беру керек|(?:show )?shift handoff(?: summary)?)"
    r"(?: (?:за |на |for )?(?P<day>сегодня|вчера|завтра|бүгін|кеше|ертең|today|yesterday|tomorrow|\d{2}\.\d{2}\.\d{4}))?"
)
DAY_OFFSETS = {"вчера": -1, "кеше": -1, "yesterday": -1, "завтра": 1, "ертең": 1, "tomorrow": 1}
COPY = {
    "ru": ("Передача смены за {day}", "Укажите дату в формате ДД.ММ.ГГГГ.", "Сводка передачи смены недоступна с вашими текущими правами."),
    "kk": ("{day} күнгі ауысымды тапсыру", "Күнді КК.АА.ЖЖЖЖ пішімінде көрсетіңіз.", "Ағымдағы рұқсаттарыңыз ауысым қорытындысын көруге мүмкіндік бермейді."),
    "en": ("Shift handoff for {day}", "Enter a date in DD.MM.YYYY format.", "Your current permissions do not allow access to the shift handoff."),
}
PREVIEW_LIMIT = 5
APPOINTMENT_GROUPS = {
    "cancelled": Q(status="cancelled"),
    "no_show": Q(status="no_show"),
    "awaiting_confirmation": Q(status__in=PLANNED_STATUSES) & ~Q(status="confirmed"),
}


def shift_handoff_command(turn):
    if turn.conversation.kind != "voice" or turn.mode != "work" or not clinic_facts_available(turn.conversation.business):
        return None
    return COMMAND.fullmatch(" ".join(turn.message.casefold().strip(" ?!.,").split()))


def _permitted_rows(business, user, entity):
    try:
        return scoped_entities(business, user, entity).distinct()
    except (PermissionDenied, ModuleDisabled):
        return None


def _appointment_sections(appointments, day, zone):
    if appointments is None:
        return dict.fromkeys(APPOINTMENT_GROUPS)

    start = datetime.combine(day, time.min, tzinfo=zone)
    end = datetime.combine(day + timedelta(days=1), time.min, tzinfo=zone)
    visits = overlap_interval(appointments, start, end)
    counts = visits.aggregate(**{
        name: Count("pk", filter=condition, distinct=True) for name, condition in APPOINTMENT_GROUPS.items()
    })
    sections = {}
    for name, condition in APPOINTMENT_GROUPS.items():
        preview = visits.filter(condition).order_by("start_at", "pk").values_list("pk", "start_at", "branch__name")
        sections[name] = {
            "count": counts[name],
            "items": [{"id": pk, "at": start_at.isoformat(), "label": branch or ""}
                      for pk, start_at, branch in preview[:PREVIEW_LIMIT]] if counts[name] else [],
        }
    return sections


def _task_section(tasks, appointments):
    if tasks is None:
        return None
    # Standalone tasks follow their normal CRM grants. Linked tasks also require a visible visit.
    allowed = Q(appointment__isnull=True)
    if appointments is not None:
        allowed |= Q(appointment_id__in=appointments.order_by().values("pk"))
    active = tasks.filter(allowed, status__in=ACTIVE_TASK_STATUSES)
    preview = active.order_by(F("due_at").asc(nulls_last=True), "pk").values_list("pk", "due_at", "title")
    return {"count": active.count(), "items": [
        {"id": pk, "at": due_at.isoformat() if due_at else None, "label": title}
        for pk, due_at, title in preview[:PREVIEW_LIMIT]
    ]}


def _snapshot(business, user, day):
    if not clinic_facts_available(business) or not user.is_merchant_user:
        raise PermissionDenied()
    assert_employee_tool(business, "crm_read")
    appointments = _permitted_rows(business, user, "appointments")
    tasks = _permitted_rows(business, user, "tasks")
    if appointments is None and tasks is None:
        raise PermissionDenied()
    zone = business_zone(business)
    sections = _appointment_sections(appointments, day, zone)
    sections["open_tasks"] = _task_section(tasks, appointments)
    return {"day": day.isoformat(), "timezone": str(zone), "sections": sections}


def _digest(snapshot):
    return sha256(json.dumps(snapshot, sort_keys=True).encode()).hexdigest()


def visible_shift_handoff(thread, user, proof):
    try:
        snapshot = _snapshot(thread.business, user, date.fromisoformat(proof["day"]))
    except (PermissionDenied, ModuleDisabled):
        return None
    return snapshot if _digest(snapshot) == proof["digest"] else None


def prepare_shift_handoff(thread, language, requested_day):
    heading, invalid_date, denied = COPY.get(language, COPY["ru"])
    business = thread.business
    try:
        if requested_day and "." in requested_day:
            day = datetime.strptime(requested_day, "%d.%m.%Y").date()
        else:
            today = timezone.localdate(timezone.now(), business_zone(business))
            day = today + timedelta(days=DAY_OFFSETS.get(requested_day, 0))
        if day == date.max:
            raise ValueError
    except ValueError:
        return {"response": invalid_date, "context": {"provider_state": "no_data"}}

    try:
        snapshot = _snapshot(business, thread.owner, day)
    except (PermissionDenied, ModuleDisabled):
        return {"response": denied, "context": {"provider_state": "no_data"}}
    return {
        "response": heading.format(day=day.strftime("%d.%m.%Y")),
        "context": {"shift_handoff": {"day": day.isoformat(), "digest": _digest(snapshot)},
                    "provider_state": "ready" if any(section and section["count"] for section in snapshot["sections"].values()) else "no_data"},
    }
