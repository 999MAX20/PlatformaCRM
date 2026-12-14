"""Prepare a single reviewed callback from the first unconfirmed visit."""
from datetime import date, datetime, time, timedelta
from hashlib import sha256
import json
import re

from django.utils import timezone
from rest_framework.exceptions import PermissionDenied, ValidationError

from apps.ai_core.agent_runtime import bind_command, voice_runtime
from apps.ai_core.crm_tools import prepare_command, scoped_entities, target_for_command
from apps.ai_core.models import AgentTurn
from apps.ai_core.voice_clinic_facts import clinic_facts_available
from apps.ai_core.voice_policy import voice_branch
from apps.ai_core.workflows import assert_employee_tool
from apps.bots.models import BotConversation
from apps.ai_core.conversation_access import assert_conversation_confirmation
from apps.conversations.inbox_helpers import scope_inbox_conversations
from apps.core.domain_errors import AssigneeUnavailable, ModuleDisabled
from apps.scheduling.availability import business_zone
from apps.scheduling.models import Appointment


COMMAND = re.compile(
    r"(?:(?:покажи(?:те)?|найди(?:те)?) (?:не ?подтвержденные (?:приемы|записи) на завтра|"
    r"(?:приемы|записи) на завтра без подтверждения)|на завтра покажи,? кто еще не подтвердил запись)"
    r"(?:[,.;]\s*|\s+)(?:затем\s+)?"
    r"открой(?:те)? (?:первый диал[о]?г|диалог по первому приему|чат с первым)(?:[,.;]\s*|\s+)(?:и\s+)?"
    r"(?:подготовь(?:те)? (?:мне )?задачу|напомни)\s+[«\"]?перезвонить[»\"]? (?:завтра )?до "
    r"(?:(?P<due>(?:[01]\d|2[0-3])[: ][0-5]\d)|одиннадцати(?: часов)?(?: утра)?|одиннадцать ноль ноль)"
)
KAZAKH_COMMAND = re.compile(
    r"ертеңгі расталмаған қабылдауларды көрсет(?:іңіз)?(?:[,.;]\s*|\s+)(?:содан кейін\s+)?"
    r"бірінші диалогты аш(?:ыңыз)?(?:[,.;]\s*|\s+)(?:және\s+)?(?:сағат\s+)?"
    r"(?:(?P<due>(?:[01]\d|2[0-3])[: ][0-5]\d)(?:-ге|-ке|-ға|-қа)?|он бірге) дейін "
    r"қайта қоңырау шалу тапсырмасын дайында(?:ңыз)?"
)
KAZAKH_UNCLEAR_CALLBACK = re.compile(
    r"(?:ертеңгі|ертең|ертегі) расталмаған қабылдауларды көрсет(?:іңіз)?(?:[,.;]\s*|\s+)(?:содан кейін\s+)?"
    r"бірінші диалогты аш(?:ыңыз)?(?:[,.;]\s*|\s+)(?:және\s+)?(?:сағат\s+)?"
    r"[\w: -]{1,35} дейін қайта қоңырау шалу тапсырмасын дайында(?:ңыз)?"
)
CALLBACK_CORRECTION = re.compile(r"(?:ертең|завтра)[, ]+(?P<due>(?:[01]\d|2[0-3]):[0-5]\d)")
CALLBACK_QUESTION = {
    "ru": "Уточните дату и время обратного звонка. Например, «Завтра 11:00».",
    "kk": "Қайта қоңырау шалу күні мен уақытын нақтылаңыз. Мысалы, «Ертең 11:00».",
    "en": "Specify the callback day and time. For example, enter ‘Ертең 11:00’.",
}
UNCONFIRMED = (Appointment.Statuses.CREATED, Appointment.Statuses.RESCHEDULED)
CALLBACK_SOURCE = "voice_callback_source"
PREVIEW_LIMIT = 5
COPY = {
    "ru": ("Перезвонить по приёму", "Завтра нет доступных неподтверждённых приёмов.",
           "У первого приёма нет доступного связанного диалога. Задача не подготовлена.",
           "Ваших прав достаточно для просмотра. Подготовить задачу с текущими правами нельзя.",
           "Проверьте срок задачи и подтвердите создание."),
    "kk": ("Қабылдау бойынша қайта қоңырау шалу", "Ертең қолжетімді расталмаған қабылдаулар жоқ.",
           "Бірінші қабылдауға қатысты қолжетімді диалог жоқ. Тапсырма дайындалмады.",
           "Ағымдағы рұқсатпен көруге болады. Тапсырма дайындау қолжетімсіз.",
           "Тапсырма мерзімін тексеріп, жасалуын растаңыз."),
    "en": ("Call back about the appointment", "There are no accessible unconfirmed appointments tomorrow.",
           "The first appointment has no accessible linked conversation. No task was prepared.",
           "You can view the results, but your current permissions do not allow preparing a task.",
           "Review the task deadline and confirm creation."),
}


def callback_request(turn, language):
    if turn.conversation.kind != "voice" or turn.mode != "work":
        return None
    message = " ".join(turn.message.casefold().replace("ё", "е").strip(" .?!…").split())
    branch_id = turn.context_json.get("current_branch")
    correction = re.fullmatch(
        r"(.+?)[., ]+(?:нет,? до |жоқ,? сағат )((?:[01]\d|2[0-3]):[0-5]\d)(?:-ға дейін|-ге дейін)?", message)
    original = correction[1] if correction else message
    match = COMMAND.fullmatch(original) or KAZAKH_COMMAND.fullmatch(original)
    if match:
        due = correction[2] if correction else match["due"]
        return prepare_callback(turn, language, due.replace(" ", ":") if due else "11:00", branch_id)
    # An unclear time or an additional calendar date must never be guessed.
    ambiguous_time = re.sub(r" до (?:утра|обеда|вечера)$", " до 00:00", message)
    extra_date = re.sub(r"на завтра \d{1,2}[./-]\d{1,2}[./-]\d{4}", "на завтра", message)
    if (KAZAKH_UNCLEAR_CALLBACK.fullmatch(message)
            or (message != ambiguous_time and COMMAND.fullmatch(ambiguous_time))
            or (message != extra_date and COMMAND.fullmatch(extra_date))):
        question = CALLBACK_QUESTION.get(language, CALLBACK_QUESTION["kk"])
        return {"response": question, "question": question, "status": AgentTurn.Statuses.CLARIFYING,
                "context": {"callback_needs_deadline": True}}
    correction = CALLBACK_CORRECTION.fullmatch(message)
    if correction:
        previous = turn.conversation.turns.filter(sequence=turn.sequence - 1, memory_epoch=turn.memory_epoch,
            access_fingerprint=turn.access_fingerprint, context_json__callback_needs_deadline=True,
            created_at__gte=turn.created_at - timedelta(minutes=30)).first()
        if previous:
            source_branch = previous.context_json.get("current_branch")
            if branch_id is None or branch_id == source_branch:
                return prepare_callback(turn, language, correction["due"], source_branch)
    return None


def _visits(business, user, day, zone):
    start = datetime.combine(day, time.min, tzinfo=zone)
    end = datetime.combine(day + timedelta(days=1), time.min, tzinfo=zone)
    return scoped_entities(business, user, "appointments").filter(
        status__in=UNCONFIRMED, start_at__gte=start, start_at__lt=end,
    )


def _linked_dialog(business, user, visit):
    if not visit.client_id or not visit.source_conversation_id:
        return None
    inbox = scope_inbox_conversations(BotConversation.objects.all(), user, business)
    return inbox.filter(pk=visit.source_conversation_id, client_id=visit.client_id, is_archived=False).values_list("pk", flat=True).first()


def _snapshot(thread, user, day, branch_id):
    business = thread.business
    if not clinic_facts_available(business):
        raise PermissionDenied()
    assert_employee_tool(business, "crm_read")
    zone = business_zone(business)
    visits = _visits(business, user, day, zone)
    if branch_id:
        visits = visits.filter(branch=voice_branch(thread, user, branch_id))
    preview = list(visits.select_related("service", "branch").order_by("start_at", "pk")[:PREVIEW_LIMIT])
    first = preview[0] if preview else None
    return first, {"day": day.isoformat(), "timezone": str(zone), "total": visits.count(),
        "visits": [{"id": visit.pk, "start_at": visit.start_at.isoformat(), "service": visit.service.name,
                    "branch": visit.branch.name if visit.branch_id else ""} for visit in preview],
        "conversation_id": _linked_dialog(business, user, first) if first else None}


def _digest(snapshot):
    return sha256(json.dumps(snapshot, sort_keys=True).encode()).hexdigest()


def visible_callback(thread, user, proof):
    try:
        _, snapshot = _snapshot(thread, user, date.fromisoformat(proof["day"]), proof["branch_id"])
    except (PermissionDenied, ModuleDisabled):
        return None
    return snapshot if _digest(snapshot) == proof["digest"] else None


def prepare_callback(turn, language, due, branch_id):
    thread, user = turn.conversation, turn.conversation.owner
    business = thread.business
    zone = business_zone(business)
    day = timezone.localdate(turn.created_at, zone) + timedelta(days=1)
    first, snapshot = _snapshot(thread, user, day, branch_id)
    title, empty, no_dialog, cannot_create, review = COPY.get(language, COPY["ru"])
    context = {"callback_workflow": {"day": day.isoformat(), "branch_id": branch_id, "digest": _digest(snapshot)}}
    result = {"response": empty if not first else no_dialog, "context": context,
              "references": [{"entity": "appointments", "id": item["id"]} for item in snapshot["visits"]]}
    dialog_id = snapshot["conversation_id"]
    if dialog_id is None:
        return result
    try:
        assert_conversation_confirmation(thread, user)
        deadline = datetime.combine(day, time.fromisoformat(due), tzinfo=zone)
        payload = prepare_command(business=business, user=user, tool="crm_create", payload={"entity": "tasks",
            "values": {"title": title, "due_at": deadline.isoformat(), "appointment": first.pk, "conversation": dialog_id}})
    except (PermissionDenied, ModuleDisabled, ValidationError, AssigneeUnavailable):
        return {**result, "response": cannot_create}
    payload[CALLBACK_SOURCE] = {"appointment": first.pk, "conversation": dialog_id,
        "start_at": first.start_at.isoformat(), "client_id": first.client_id, "branch_id": first.branch_id,
        "status": first.status, "updated": first.updated_at.isoformat(), "selection": context["callback_workflow"]}
    return {**result, "response": review, "status": AgentTurn.Statuses.AWAITING_CONFIRMATION,
        "plan": {"intent": "actions", "steps": [{"entity": "tasks", "operation": "create"}]},
        "prepared": [{"step": 0, "tool": "crm_create", "payload": bind_command(business, payload)}]}


def callback_receipt_visible(thread, user, turn):
    """A receipt concerns the chosen pair only. Never reconstruct it from the new first row."""
    if turn.status != AgentTurn.Statuses.COMPLETED:
        return False
    logs = [row for row in turn.tool_calls.all() if row.status == "executed" and CALLBACK_SOURCE in row.input_json]
    if len(logs) != 1:
        return False
    source, outcome = logs[0].input_json[CALLBACK_SOURCE], logs[0].output_json
    try:
        visit = scoped_entities(thread.business, user, "appointments").filter(
            pk=source["appointment"], branch_id=source["branch_id"], client_id=source["client_id"]).first()
        return bool(visit and _linked_dialog(thread.business, user, visit) == source["conversation"]
                    and outcome.get("entity") == "tasks" and scoped_entities(thread.business, user, "tasks").filter(
                        pk=outcome.get("entity_id"), appointment=visit, conversation_id=source["conversation"]).exists())
    except (PermissionDenied, ModuleDisabled):
        return False


def assert_callback_source(log, user):
    source = log.input_json[CALLBACK_SOURCE]
    values = log.input_json.get("values", {})
    if (not voice_runtime() or log.tool_name != "crm_create" or log.input_json.get("entity") != "tasks"
            or values.get("appointment") != source["appointment"] or values.get("conversation") != source["conversation"]):
        raise PermissionDenied("The callback proposal changed. Prepare a new request.")
    visit = target_for_command(log.business, user, "appointments", source["appointment"], lock=True)
    BotConversation.objects.select_for_update().filter(business=log.business, pk=source["conversation"]).first()
    now = timezone.now()
    if (visit.is_archived or visit.status not in UNCONFIRMED or min(visit.start_at, datetime.fromisoformat(values["due_at"])) <= now
            or visit.start_at.isoformat() != source["start_at"] or visit.client_id != source["client_id"]
            or visit.branch_id != source["branch_id"]
            or _linked_dialog(log.business, user, visit) != source["conversation"]):
        raise PermissionDenied("The linked appointment or conversation changed. Prepare a new request.")
    from apps.core.domain_errors import IdempotencyConflict
    from types import SimpleNamespace
    # CRM execution holds the Business and target locks. Re-read the ordered,
    # permission-scoped selection under those locks, before creating the task.
    proof = source.get("selection")
    thread = SimpleNamespace(business=log.business)
    if (not proof or visit.status != source.get("status") or visit.updated_at.isoformat() != source.get("updated")
            or visible_callback(thread, user, proof) is None):
        raise IdempotencyConflict("The selected appointments changed. Refresh before confirming.")
