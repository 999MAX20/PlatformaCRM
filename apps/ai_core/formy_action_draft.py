"""Private Formy clarifications. A choice can prepare a new review, never execute it."""
from copy import deepcopy
import re

from rest_framework.exceptions import PermissionDenied

from apps.ai_core.conversation_copy import conversation_text
from apps.ai_core.voice_schedule_patch import pending_schedule
from apps.core.domain_errors import IdempotencyConflict


def normalized_answer(message):
    return " ".join(message.casefold().strip().rstrip(".!?").split())


def prior_formy_draft(previous):
    if not previous:
        return None
    if previous.status in {"clarifying", "awaiting_confirmation"} and (
            previous.context_json.get("schedule_draft") or previous.context_json.get("formy_action_draft")):
        return previous.pk
    if previous.status == "failed" and not _NEW_REQUEST.search(previous.message):
        return previous.context_json.get("schedule_parent")
    return None


def bind_choice(thread, user, previous, choice, message):
    from apps.ai_core.conversation_access import memory_access_fingerprint, references_visible

    if (not previous or previous.status != "clarifying" or previous.pk != choice["turn"]
            or previous.memory_epoch != thread.memory_epoch
            or previous.access_fingerprint != memory_access_fingerprint(business=thread.business, agent=thread.agent, user=user)
            or not references_visible(thread=thread, user=user, references=previous.references_json)):
        raise IdempotencyConflict("The clarification is no longer current.")
    question = previous.context_json.get("formy_clarification", {})
    options = question.get("options", [])
    if not 0 <= choice["option"] < len(options) or options[choice["option"]]["label"] != message:
        raise IdempotencyConflict("The clarification option is no longer available.")


def selected_option(turn, pending):
    question = pending.get("formy_clarification", {})
    options = question.get("options", [])
    if choice := turn.context_json.get("clarification_choice"):
        if choice["turn"] == pending.get("turn_id") and choice["option"] < len(options):
            option = options[choice["option"]]
            if option["label"] == turn.message:
                return option
        raise PermissionDenied("The clarification is no longer available.")
    answer = normalized_answer(turn.message)
    numeric = re.fullmatch(r"[#№]?\s*(\d+)", answer)
    matches = [option for option in options if normalized_answer(option["label"]) == answer
               or (question.get("kind") == "booking" and numeric and str(option["id"]) == numeric[1])]
    if not matches and len(answer) >= 3 and question.get("field") in {"branch", "service", "resource"}:
        matches = [option for option in options if re.search(rf"(?<!\w){re.escape(answer)}(?!\w)", normalized_answer(option["label"]))]
    return matches[0] if len(matches) == 1 else None


_CLOCK_OR_DATE = re.compile(r"(?:\d{1,2}[:.]\d{2}(?::\d{2})?|\d{4}-\d{2}-\d{2}|\b(?:сегодня|завтра|послезавтра|утра|вечера|"
                            r"today|tomorrow|am|pm|бүгін|ертең|бүрсігүні|таңғы|кешкі|сағат)\b)", re.I)
_NEW_REQUEST = re.compile(r"\b(?:создай\w*|запиши\w*|записать|перенеси\w*|измени\w*|отмени\w*|покажи\w*|"
                          r"открой\w*|найди\w*|удали\w*|подтверди\w*|create|book|move|reschedule|change|cancel|"
                          r"show|open|find|delete|confirm|жаса|жасау|ауыстыр\w*|көрсет\w*|ашыңыз|раста\w*)\b", re.I)
_UNRELATED = {"привет", "спасибо", "здравствуйте", "отмена", "отменить", "стоп", "hi", "hello", "thanks", "stop", "сәлем", "рақмет", "болдырмау", "тоқта"}


def resume_formy_plan(turn, memory):
    pending = memory.get("pending", {})
    if turn.context_json.get("schedule_parent") != pending.get("turn_id") or pending.get("state") not in {"clarifying", "superseded"}:
        return None
    booking = pending_schedule(turn, memory)
    action = pending.get("formy_action_draft")
    if not booking and not action:
        return None
    option = selected_option(turn, pending)
    question = pending.get("formy_clarification", {})
    if not option and (_NEW_REQUEST.search(turn.message) or "?" in turn.message or normalized_answer(turn.message) in _UNRELATED):
        return None
    if action and not option:
        # A new full command is routed independently. Keep the exact object if
        # the user is supplying the missing date/time for the existing request.
        if not _CLOCK_OR_DATE.search(turn.message) and (question.get("options") or action["entity"] != "tasks" or len(turn.message) > 160):
            return None
        current = turn.context_json.get("current_entity")
        if action["entity"] == "tasks" and not action.get("target_id"):
            if current != action.get("card") or turn.context_json.get("current_branch") != action.get("branch"):
                return None
            if action.get("has_proposal"):
                from apps.ai_core.task_plan_grounding import correction_fields
                if not correction_fields(turn.message):
                    return None
        elif current and (current["entity"], current["id"]) != (action["entity"], action.get("target_id")):
            return None
    if booking and not option:
        if len(turn.message) > 240:
            return None
        if question.get("options") and re.fullmatch(r"[#№]?\s*\d+", turn.message.strip()):
            return {"repeat": True}
        if not _CLOCK_OR_DATE.search(turn.message):
            return None
    steps = pending["plan"].get("steps", [])
    if len(steps) != 1:
        return None
    return {"plan": deepcopy(pending["plan"]), "option": option, "step": deepcopy(action) if action else None}


def repeated_question(pending, *, references):
    question = pending.get("formy_clarification", {}).get("question") or pending["question"]
    context = {key: pending[key] for key in ("schedule_draft", "schedule_correction_field", "formy_clarification", "formy_action_draft")
               if key in pending}
    return {"plan": deepcopy(pending["plan"]), "question": question, "response": question,
            "status": "clarifying", "references": references, "context": context}


def action_question(language, step, options):
    return {"kind": "record", "field": step["entity"], "question": conversation_text("choose_record", language, choices="").rstrip(":. "),
            "options": options}


def public_clarification(thread, user, data, *, actionable):
    """Recheck the active catalog before displaying any stored booking option."""
    if not data:
        return None
    options = data.get("options", []) if actionable else []
    if options and data["kind"] == "booking" and data["field"] in {"service", "resource", "branch"}:
        from apps.ai_core.voice_schedule_planner import schedule_catalog
        rows = dict(zip(("service", "resource", "branch"), schedule_catalog(thread.business, user)))[data["field"]]
        ids = {row.pk for row in rows}
    else:
        ids = {option["id"] for option in options}  # Client and record choices are turn references.
    return {**{key: value for key, value in data.items() if key in {"question", "summary", "subject", "more"}},
            "options": [{"index": index, "label": option["label"]} for index, option in enumerate(options) if option["id"] in ids]}
