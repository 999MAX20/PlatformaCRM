"""Deterministic, permission-scoped Inbox reads for Formy."""

from datetime import date, datetime, time, timedelta
from hashlib import sha256
import json
import re

from django.db.models import Case, CharField, Count, Exists, F, OuterRef, Q, Value, When
from django.db.models.functions import Cast
from django.utils import timezone
from rest_framework.exceptions import PermissionDenied

from apps.activities.models import ActivityEvent
from apps.activities.taxonomy import ActivityEvents
from apps.ai_core.voice_clinic_facts import clinic_facts_available
from apps.ai_core.crm_tools import scoped_entities
from apps.ai_core.workflows import assert_employee_tool
from apps.bots.models import BotConversation, BotMessage
from apps.businesses.access import Actions, Resources, assert_can
from apps.businesses.capabilities import assert_resource_enabled
from apps.conversations.inbox_helpers import inbox_attention_aggregates, inbox_attention_filters, scope_inbox_conversations
from apps.core.domain_errors import ModuleDisabled
from apps.scheduling.availability import business_zone


QUESTIONS = {
    "что требует моего внимания", "что требует внимания", "покажи сводку inbox",
    "покажи сводку сообщений", "покажи сводку по сообщениям", "сводка сообщений",
    "неге назар аударуым керек", "назарымды не қажет етеді",
    "хабарламалар қорытындысын көрсетіңіз", "хабарламалар бойынша қорытындыны көрсетіңіз",
    "what needs my attention", "show inbox summary",
}
MORNING_QUESTIONS = {
    "утренняя сводка inbox", "сводка работы ботов за вчера", "что сделали боты вчера",
    "утренняя сводка сообщений", "утренняя сводка по сообщениям", "покажи утреннюю сводку сообщений",
    "inbox таңғы қорытындысы", "morning inbox brief", "show yesterday's bot activity",
    "хабарламалардың таңғы қорытындысы", "хабарламалардың таңғы қорытындысын көрсетіңіз",
}
MORNING_COPY = {
    "ru": ("Сводка сообщений за {day}", "Диалогов с входящими: {inbound} · С ответами ботов: {replied} · С передачей оператору: {handed_off}",
           "Ещё требуют внимания из этой сводки: {remaining}",
           "Записи из диалогов: создано {booked}, перенесено {rescheduled}, отменено {cancelled}",
           "Открыть диалог"),
    "kk": ("{day} күнгі хабарламалар қорытындысы", "Кіріс хабарламалары бар диалогтар: {inbound} · Бот жауап бергендер: {replied} · Операторға берілгендер: {handed_off}",
           "Әлі назар қажет: {remaining}",
           "Диалогтардағы жазбалар: жасалғаны {booked}, ауыстырылғаны {rescheduled}, бас тартылғаны {cancelled}", "Диалогты ашу"),
    "en": ("Inbox for {day}", "Conversations with incoming messages: {inbound} · Bot replies: {replied} · Operator handoffs: {handed_off}",
           "Still need attention: {remaining}",
           "Appointments linked to conversations: {booked} created, {rescheduled} moved, {cancelled} cancelled", "Open conversation"),
}
COPY = {
    "ru": {
        "counts": "Непрочитанные диалоги: {unread} (просрочено: {unread_sla_overdue}).\n"
                  "Нужен оператор: {handoff_required} (просрочено: {handoff_sla_overdue}).",
        "empty": "В доступных вам сообщениях нет непрочитанных диалогов и передач оператору.",
        "denied": "Сводка сообщений недоступна с вашими текущими правами.",
        "queue": "Открыть сообщения",
        "links": "Открыть диалог · {reason}",
        "reason": ("Просрочено", "Нужен оператор", "Непрочитанное"),
    },
    "kk": {
        "counts": "Оқылмаған диалогтар: {unread} (мерзімі өткен: {unread_sla_overdue}).\n"
                  "Оператор қажет: {handoff_required} (мерзімі өткен: {handoff_sla_overdue}).",
        "empty": "Сізге қолжетімді хабарламаларда оқылмаған немесе операторға берілген диалогтар жоқ.",
        "denied": "Ағымдағы рұқсаттарыңыз хабарламалар қорытындысын көруге мүмкіндік бермейді.",
        "queue": "Хабарламаларды ашу",
        "links": "Диалогты ашу · {reason}",
        "reason": ("Мерзімі өткен", "Оператор қажет", "Оқылмаған"),
    },
    "en": {
        "counts": "Unread conversations: {unread} (overdue: {unread_sla_overdue}).\n"
                  "Needs an operator: {handoff_required} (overdue: {handoff_sla_overdue}).",
        "empty": "Your Inbox queue has no unread conversations or operator handoffs.",
        "denied": "Your current permissions do not allow access to the Inbox summary.",
        "queue": "Open the Inbox queue",
        "links": "Open conversation · {reason}",
        "reason": ("Overdue", "Needs an operator", "Unread"),
    },
}
PREVIEW_LIMIT = 5


def inbox_command(turn):
    question = " ".join(turn.message.casefold().strip(" ?!.,").split())
    if turn.conversation.kind != "voice" or turn.mode != "work" or not clinic_facts_available(turn.conversation.business):
        return None
    if question in QUESTIONS:
        return "attention"
    if question in MORNING_QUESTIONS:
        return "morning"


def _inbox(business, user):
    if not clinic_facts_available(business) or not user.is_merchant_user:
        raise PermissionDenied()
    assert_employee_tool(business, "crm_read")
    assert_resource_enabled(business, Resources.CONVERSATIONS)
    assert_can(user, business, Resources.CONVERSATIONS, Actions.VIEW)

    return scope_inbox_conversations(BotConversation.objects.all(), user, business)


def _snapshot(business, user):
    filters = inbox_attention_filters(timezone.now())
    inbox = _inbox(business, user)
    aggregates = inbox.aggregate(**inbox_attention_aggregates(filters))
    counts = {name: aggregates[f"attention_{name}"] for name in filters}
    preview = []
    if counts["unread"] or counts["handoff_required"]:
        preview = list(inbox.filter(filters["unread"] | filters["handoff_required"]).annotate(
            attention_order=Case(
                When(filters["unread_sla_overdue"] | filters["handoff_sla_overdue"], then=Value(0)),
                When(filters["handoff_required"], then=Value(1)), default=Value(2),
            ),
        ).order_by("attention_order", F("last_inbound_at").asc(nulls_last=True), "pk")
          .values_list("pk", "attention_order")[:PREVIEW_LIMIT])
    return counts, preview


def _morning_snapshot(business, user, day):
    inbox = _inbox(business, user).filter(is_archived=False)
    zone = business_zone(business)
    start = datetime.combine(day, time.min, tzinfo=zone)
    end = datetime.combine(day + timedelta(days=1), time.min, tzinfo=zone)
    messages = BotMessage.objects.filter(conversation_id=OuterRef("pk"))
    handoffs = ActivityEvent.objects.filter(
        business=business, entity_type="BotConversation", entity_id=Cast(OuterRef("pk"), CharField()),
        event_type=ActivityEvents.CONVERSATION_HANDOFF_REQUESTED, created_at__gte=start, created_at__lt=end,
    )
    inbox = inbox.annotate(
        has_inbound=Exists(messages.filter(direction=BotMessage.Directions.INBOUND, created_at__gte=start, created_at__lt=end)),
        has_reply=Exists(messages.filter(direction=BotMessage.Directions.OUTBOUND, status=BotMessage.Statuses.SENT,
            sender_type__in=(BotMessage.SenderTypes.BOT, BotMessage.SenderTypes.AI), sent_at__gte=start, sent_at__lt=end)),
        has_handoff=Exists(handoffs),
    )
    active = inbox.filter(Q(has_inbound=True) | Q(has_reply=True) | Q(has_handoff=True))
    attention = inbox_attention_filters(timezone.now())
    remaining = attention["unread"] | attention["handoff_required"]
    counts = active.aggregate(
        inbound=Count("pk", filter=Q(has_inbound=True), distinct=True),
        replied=Count("pk", filter=Q(has_reply=True), distinct=True),
        handed_off=Count("pk", filter=Q(has_handoff=True), distinct=True),
        remaining=Count("pk", filter=remaining, distinct=True),
    )
    try:
        appointments = scoped_entities(business, user, "appointments").filter(
            source_conversation_id__in=inbox.order_by().values("pk"))
        changes = ActivityEvent.objects.filter(business=business, entity_type="Appointment",
            entity_id=Cast(OuterRef("pk"), CharField()), created_at__gte=start, created_at__lt=end)
        counts["booked"] = appointments.filter(created_at__gte=start, created_at__lt=end).values("pk").distinct().count()
        for name, event in (("rescheduled", ActivityEvents.APPOINTMENT_RESCHEDULED),
                            ("cancelled", ActivityEvents.APPOINTMENT_CANCELLED)):
            counts[name] = appointments.filter(Exists(changes.filter(event_type=event))).values("pk").distinct().count()
    except (PermissionDenied, ModuleDisabled):
        counts["booked"] = None
    preview = list(active.filter(remaining).order_by("-last_inbound_at", "pk").values_list("pk", flat=True).distinct()[:PREVIEW_LIMIT])
    return counts, preview


def _digest(snapshot):
    return sha256(json.dumps(snapshot, sort_keys=True).encode()).hexdigest()


def inbox_attention_visible(thread, user, proof):
    try:
        if isinstance(proof, dict):
            snapshot = _morning_snapshot(thread.business, user, date.fromisoformat(proof["day"]))
            return _digest(snapshot) == proof["digest"]
        return _digest(_snapshot(thread.business, user)) == proof
    except (ModuleDisabled, PermissionDenied, ValueError, KeyError):
        return False


def inbox_morning_title(language, day):
    heading = MORNING_COPY.get(language, MORNING_COPY["ru"])[0]
    return heading.format(day=day.strftime("%d.%m.%Y"))


def label_dialogues(thread, user, sources, page_checks):
    """Add an authorized time to otherwise indistinguishable dialogue links."""
    ids = tuple(item["inbox_conversation_id"] for item in sources if item.get("inbox_conversation_id"))
    if not ids:
        return sources
    checks = page_checks if page_checks is not None else {}
    key = ("dialogue_time", ids)
    if key not in checks:
        checks[key] = dict(_inbox(thread.business, user).filter(pk__in=ids).values_list("pk", "last_inbound_at"))
    times = checks[key]
    zone = business_zone(thread.business)
    links = []
    for item in sources:
        pk = item.get("inbox_conversation_id")
        if pk and pk not in times:
            raise PermissionDenied()
        if times.get(pk):
            stamp = timezone.localtime(times[pk], zone).strftime("%H:%M %d.%m.%Y")
            item = {**item, "label": f"{item['label']} · {stamp}"}
        links.append(item)
    return links


def localize_saved_inbox_copy(response, sources):
    """Update the previous system labels while retaining saved metrics and user text."""
    heading, separator, rest = response.partition("\n")
    for language, pattern in (("ru", r"Inbox за (\d{2}\.\d{2}\.\d{4})"),
                              ("kk", r"(\d{2}\.\d{2}\.\d{4}) күнгі Inbox")):
        old = re.fullmatch(pattern, heading)
        if old:
            heading = MORNING_COPY[language][0].format(day=old[1])
            break
    old_copy = {"В доступной вам очереди Inbox нет непрочитанных диалогов и передач оператору.": COPY["ru"]["empty"],
                "Сізге қолжетімді Inbox кезегінде оқылмаған немесе операторға берілген диалогтар жоқ.": COPY["kk"]["empty"],
                "Открыть очередь Inbox": COPY["ru"]["queue"], "Inbox кезегін ашу": COPY["kk"]["queue"]}
    links = []
    for source in sources:
        label = source.get("label", "")
        if source.get("inbox_conversation_id"):
            for pattern, replacement in ((r"^Диалог №\d+", "Открыть диалог"),
                                         (r"^№\d+ диалог", "Диалогты ашу"),
                                         (r"^Conversation #\d+", "Open conversation")):
                label = re.sub(pattern, replacement, label)
        elif source.get("id") == "inbox:attention":
            label = old_copy.get(label, label)
        links.append({**source, "label": label})
    return old_copy.get(heading, heading) + separator + rest, links


def prepare_inbox_morning(business, user, language, day):
    counts, preview = _morning_snapshot(business, user, day)
    _, activity, attention, bookings, link = MORNING_COPY.get(language, MORNING_COPY["ru"])
    lines = [inbox_morning_title(language, day), activity.format(**counts), attention.format(**counts)]
    if counts["booked"] is not None:
        lines.append(bookings.format(**counts))
    sources = [{"id": f"inbox:conversation:{pk}", "label": link.format(id=pk), "inbox_conversation_id": pk} for pk in preview]
    return {"title": lines[0], "response": "\n".join(lines),
            "sources": [*sources, {"id": "inbox:attention", "label": COPY.get(language, COPY["ru"])["queue"]}],
            "context": {"inbox_attention": {"day": day.isoformat(), "digest": _digest((counts, preview))},
                        "provider_state": "ready" if any(counts.values()) else "no_data"}}


def prepare_inbox_attention(thread, language, command="attention"):
    copy = COPY.get(language, COPY["ru"])
    if command == "morning":
        day = timezone.localdate(timezone.now(), business_zone(thread.business)) - timedelta(days=1)
        try:
            return prepare_inbox_morning(thread.business, thread.owner, language, day)
        except (ModuleDisabled, PermissionDenied):
            return {"response": copy["denied"], "context": {"provider_state": "no_data"}}
    try:
        counts, preview = _snapshot(thread.business, thread.owner)
    except (ModuleDisabled, PermissionDenied):
        return {"response": copy["denied"], "context": {"provider_state": "no_data"}}

    sources = [
        {"id": f"inbox:conversation:{pk}", "label": copy["links"].format(id=pk, reason=copy["reason"][reason]),
         "inbox_conversation_id": pk}
        for pk, reason in preview
    ]
    sources.append({"id": "inbox:attention", "label": copy["queue"]})
    return {
        "response": copy["counts"].format(**counts) if preview else copy["empty"],
        "sources": sources,
        "context": {"inbox_attention": _digest((counts, preview)), "provider_state": "ready" if preview else "no_data"},
    }
