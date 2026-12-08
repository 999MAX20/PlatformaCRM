"""Business-local calendar reads over the assistant's existing access boundary."""
from datetime import datetime, time, timedelta

from django.utils import timezone

from apps.ai_core.crm_tools import scoped_entities
from apps.ai_core.voice_policy import voice_branch
from apps.ai_core.workflows import assert_employee_tool
from apps.core.client_projection import client_label
from apps.scheduling.availability import business_zone


COPY = {
    "heading": ("Доступные вам записи на {date} ({zone})", "{date} күнгі сізге қолжетімді жазбалар ({zone})", "Appointments you can access on {date} ({zone})"),
    "all_branches": ("Все филиалы", "Барлық филиалдар", "All branches"),
    "count": ("Всего: {count}. Показано: {shown}.", "Барлығы: {count}. Көрсетілгені: {shown}.", "Total: {count}. Shown: {shown}."),
    "empty": ("На этот день доступных записей нет.", "Бұл күнге қолжетімді жазбалар жоқ.", "No accessible appointments for this day."),
    "more": ("Остальные записи доступны в календаре за этот день.", "Қалған жазбалар осы күннің күнтізбесінде қолжетімді.", "See the calendar for the remaining appointments on this day."),
    "created": ("Создана", "Құрылды", "Created"),
    "confirmed": ("Подтверждена", "Расталды", "Confirmed"),
    "cancelled": ("Отменена", "Бас тартылды", "Cancelled"),
    "rescheduled": ("Перенесена", "Ауыстырылды", "Rescheduled"),
    "completed": ("Завершена", "Аяқталды", "Completed"),
    "no_show": ("Не пришёл", "Келмеді", "No show"),
}
MAX_SHOWN = 100


def today_schedule_answer(turn, language):
    thread, actor = turn.conversation, turn.conversation.owner
    business = thread.business
    assert_employee_tool(business, "crm_read")
    zone = business_zone(business)
    day = timezone.localtime(timezone.now(), zone).date()
    start = datetime.combine(day, time.min, tzinfo=zone)
    end = datetime.combine(day + timedelta(days=1), time.min, tzinfo=zone)
    rows = scoped_entities(business, actor, "appointments").filter(end_at__gt=start, start_at__lt=end)
    branch_id = turn.context_json.get("current_branch")
    branch = voice_branch(thread, actor, branch_id) if branch_id else None
    if branch:
        rows = rows.filter(branch=branch)
    count = rows.count()
    appointments = list(rows.select_related("client", "service", "resource", "branch").order_by("start_at", "pk")[:MAX_SHOWN])
    index = {"ru": 0, "kk": 1, "en": 2}.get(language, 0)

    def text(key, **values):
        return COPY[key][index].format(**values)

    lines = [text("heading", date=day.strftime("%d.%m.%Y"), zone=str(zone)), branch.name if branch else text("all_branches"),
             text("count", count=count, shown=len(appointments))]
    sources, references = [], []
    for row in appointments:
        begins = timezone.localtime(row.start_at, zone).strftime("%H:%M %d.%m.%Y")
        ends = timezone.localtime(row.end_at, zone).strftime("%H:%M %d.%m.%Y")
        label = " · ".join(str(value) for value in (
            f"#{row.pk} {begins}–{ends}", text(row.status),
            client_label(row.client, actor=actor, business=business), row.service.name,
            row.resource.name if row.resource else "", row.branch_name or (row.branch.name if row.branch else ""),
        ) if value)
        lines.append(label)
        sources.append({"id": f"APPOINTMENT-{row.pk}", "label": label})
        references.append({"entity": "appointments", "id": row.pk})
    if not count:
        lines.append(text("empty"))
    elif count > len(appointments):
        lines.append(text("more"))
    return {"response": "\n".join(lines), "sources": sources, "references": references,
            "context": {"provider_state": "no_data" if not count else "ready",
                        "schedule": {"date": day.isoformat(), "timezone": str(zone), "branch": branch_id,
                                     "count": count, "shown": len(appointments)}}}
