"""A reviewed confirmation and callback task for the selected appointment."""
from datetime import datetime, time, timedelta
import re

from django.utils import timezone

from apps.ai_core.agent_runtime import bind_command
from apps.ai_core.crm_tools import prepare_command
from apps.ai_core.models import AgentTurn
from apps.ai_core.conversation_access import assert_conversation_confirmation
from apps.scheduling.availability import business_zone


REVIEW_PAIR = "confirm_visit_callback"
TIME = r"(?P<due>(?:[01]\d|2[0-3])[: ][0-5]\d)"
RUSSIAN = (r"подтверди(?:те)? (?:этот прием|эту запись)[,;.]? (?:и )?"
           r"(?:подготовь(?:те)?|создай(?:те)?) задачу перезвонить завтра до ")
KAZAKH = r"осы (?:қабылдауды|жазбаны) раста(?:ңыз)?[,;.]? (?:және )?ертең (?:сағат )?"
KAZAKH_TASK = r" дейін қайта қоңырау шалу тапсырмасын (?:дайында(?:ңыз)?|жаса(?:ңыз)?)"
COMMANDS = (re.compile(RUSSIAN + rf"(?:{TIME}|одиннадцати(?: часов)?(?: утра)?)"),
            re.compile(KAZAKH + rf"(?:{TIME}(?:-ге|-ке|-ға|-қа)?|он бірге)" + KAZAKH_TASK))
UNCLEAR_COMMANDS = (re.compile(RUSSIAN + r"[\w: -]{1,35}"),
                    re.compile(KAZAKH + r"[\w: -]{1,35}" + KAZAKH_TASK))
TASK_TITLES = {"ru": "Перезвонить по приёму", "kk": "Қабылдау бойынша қайта қоңырау шалу",
               "en": "Call back about the appointment"}
CLARIFICATION = {
    "ru": "Повторите команду целиком и назовите точное время звонка, например «до 11:00».",
    "kk": "Пәрменді толық қайталап, қоңырау уақытын нақты айтыңыз. Мысалы, «сағат 11:00-ге дейін».",
    "en": "Repeat the full command with an exact callback time, for example 11:00.",
}


def callback_deadline(text):
    for command in COMMANDS:
        match = command.fullmatch(text)
        if match:
            return time.fromisoformat((match["due"] or "11:00").replace(" ", ":"))
    return None


def confirm_callback_request(turn, language, prepare_confirmation):
    text = " ".join(turn.message.casefold().replace("ё", "е").strip(" .?!…").split())
    due = callback_deadline(text)
    if due is not None:
        return add_callback_task(turn, language, due, prepare_confirmation(turn, language, ("appointments", "confirm")))
    if any(command.fullmatch(text) for command in UNCLEAR_COMMANDS):
        question = CLARIFICATION[language]
        return {"response": question, "question": question, "status": AgentTurn.Statuses.CLARIFYING}
    return None


def add_callback_task(turn, language, due, result):
    if not result.get("prepared"):
        return result
    thread, user = turn.conversation, turn.conversation.owner
    business = thread.business
    assert_conversation_confirmation(thread, user)
    zone = business_zone(business)
    day = timezone.localdate(turn.created_at, zone) + timedelta(days=1)
    first = result["prepared"][0]
    binding = {REVIEW_PAIR: str(thread.pk)}
    first["payload"] = bind_command(business, {**first["payload"], **binding})
    appointment = first["payload"]["entity_id"]
    task = prepare_command(business=business, user=user, tool="crm_create", payload={"entity": "tasks", "values": {
        "title": TASK_TITLES[language], "appointment": appointment, "due_at": datetime.combine(day, due, zone).isoformat(),
    }})
    result["plan"]["steps"].append({"entity": "tasks", "operation": "create"})
    result["prepared"].append({"step": 1, "tool": "crm_create", "payload": bind_command(business, {**task, **binding})})
    result["context"] = {REVIEW_PAIR: True}
    return result
