"""Business-local calendar reads over the assistant's existing access boundary."""
import hashlib
import re
from datetime import date, datetime, time, timedelta

from django.utils import timezone
from rest_framework.exceptions import PermissionDenied

from apps.ai_core.crm_tools import scoped_entities
from apps.ai_core.voice_policy import voice_branch
from apps.ai_core.workflows import assert_employee_tool
from apps.core.domain_errors import ModuleDisabled
from apps.scheduling.availability import business_zone


COPY = {
    "heading": ("Приёмы за {date} · {count}", "Қабылдаулар · {date} · {count}", "Appointments · {date} · {count}"),
    "all_branches": ("Все доступные филиалы", "Барлық қолжетімді филиалдар", "All accessible branches"),
    "empty": ("На этот день доступных записей нет.", "Бұл күнге қолжетімді жазбалар жоқ.", "No accessible appointments for this day."),
    "more": ("Остальные записи можно открыть в списке.", "Қалған жазбаларды тізімнен ашуға болады.", "Open the list for more appointments."),
    "changed": ("Расписание изменилось. Запросите его заново.", "Кесте өзгерді. Қайта сұраңыз.", "Schedule changed. Request it again."),
}
MAX_SHOWN = 100


def is_today_request(message):
    value = " ".join(message.casefold().replace("ё", "е").split()).strip(" .!?")
    return bool(re.fullmatch(
        r"(?:(?:покажи|выведи|какие|какие есть|что)(?: мне)? )?(?:у меня )?(?:записи|приемы|расписание|визиты)"
        r"(?: у меня)? (?:на )?сегодня|что у меня (?:на )?сегодня|"
        r"(?:менің )?бүгінгі (?:қабылдаулар(?:ды|ым)?|жазбалар(?:ды|ым)?|кесте(?:ні|м)?)"
        r"(?: қандай| көрсет(?:ші|іңіз)?)?|бүгін қандай қабылдаулар(?:ым)? бар|"
        r"(?:show (?:me )?|what are )?(?:today'?s (?:appointments|schedule)|(?:appointments|schedule) (?:for )?today)", value))


def _selection(thread, day, branch_id):
    business, actor = thread.business, thread.owner
    assert_employee_tool(business, "crm_read")
    zone = business_zone(business)
    start = datetime.combine(day, time.min, tzinfo=zone)
    end = datetime.combine(day + timedelta(days=1), time.min, tzinfo=zone)
    rows = scoped_entities(business, actor, "appointments").filter(end_at__gt=start, start_at__lt=end)
    branch = voice_branch(thread, actor, branch_id) if branch_id else None
    if branch:
        rows = rows.filter(branch=branch)
    return rows.order_by("start_at", "pk"), branch, zone


def _selection_key(rows):
    # Detect a reordered, relinked or changed visit even outside the currently loaded page.
    items = list(rows.values_list("pk", "updated_at", "client_id", "branch_id", "start_at", "end_at", "status"))
    return items, hashlib.sha256(repr(items).encode()).hexdigest()


def today_schedule_answer(turn, language):
    thread = turn.conversation
    day = timezone.localdate(timezone=business_zone(thread.business))
    branch_id = turn.context_json.get("current_branch")
    rows, branch, zone = _selection(thread, day, branch_id)
    items, revision = _selection_key(rows)
    count = len(items)
    index = {"ru": 0, "kk": 1, "en": 2}.get(language, 0)
    lines = [COPY["heading"][index].format(date=day.strftime("%d.%m.%Y"), count=count),
             branch.name if branch else COPY["all_branches"][index]]
    if not count:
        lines.append(COPY["empty"][index])
    elif count > MAX_SHOWN:
        lines.append(COPY["more"][index])
    return {"response": "\n".join(lines), "sources": [],
            "references": [{"entity": "appointments", "id": item[0]} for item in items[:MAX_SHOWN]],
            "context": {"provider_state": "no_data" if not count else "ready",
                        "schedule": {"date": day.isoformat(), "timezone": str(zone), "branch": branch_id,
                                     "revision": revision, "count": count, "shown": min(count, MAX_SHOWN)}}}


def schedule_page(turn, user, offset=0):
    """Re-project the saved day through current access, including client card rights."""
    proof = turn.context_json["schedule"]
    thread = turn.conversation
    if thread.owner_id != user.pk:
        raise PermissionDenied()
    day = date.fromisoformat(proof["date"])
    rows, branch, zone = _selection(thread, day, proof.get("branch"))
    items, revision = _selection_key(rows)
    # Legacy turns contained formatted names in the response. Never replay that text.
    if proof.get("revision") != revision or str(zone) != proof["timezone"]:
        return {"changed": True}
    expected = items[offset:offset + MAX_SHOWN]
    visits = list(rows.select_related("service", "resource", "branch")[offset:offset + MAX_SHOWN])
    if [(v.pk, v.updated_at, v.client_id, v.branch_id, v.start_at, v.end_at, v.status) for v in visits] != expected:
        return {"changed": True}
    try:
        clients = dict(scoped_entities(thread.business, user, "clients").filter(
            pk__in={row.client_id for row in visits}).values_list("pk", "full_name")) if visits else {}
    except (PermissionDenied, ModuleDisabled):
        clients = {}
    results = [{
        "id": row.pk, "start": row.start_at.astimezone(zone).isoformat(), "end": row.end_at.astimezone(zone).isoformat(),
        "status": row.status, "service": row.service.name if row.service_id else "",
        "specialist": row.resource.name if row.resource_id else "",
        "branch": row.branch_name or (row.branch.name if row.branch_id else ""),
        "patient": {"id": row.client_id, "name": clients[row.client_id]} if clients.get(row.client_id) else None,
    } for row in visits]
    after = offset + len(visits)
    return {"date": proof["date"], "branch": branch.name if branch else None, "count": len(items),
            "offset": offset, "next_offset": after if after < len(items) else None, "rows": results}
