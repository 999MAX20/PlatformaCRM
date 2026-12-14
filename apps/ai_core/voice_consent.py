"""Employee instructions are authoritative. A generated step is never consent."""
import re

from rest_framework.exceptions import PermissionDenied


_EXAMPLE = re.compile(
    r"\b(?:(?:только\s+)?(?:предложи(?:те)?|подбери|составь|покажи|напиши)\s+(?:мне\s+)?(?:вариант|пример|формулировк\w*|текст)\b|"
    r"без\s+(?:сохранения|изменений|записи)|(?:just\s+)?(?:suggest|draft|show)\s+(?:a\s+|an\s+)?(?:wording|example|text)|"
    r"(?:тек\s+)?(?:мәтін\w*|үлгі\w*)\s+(?:ұсын\w*|көрсет\w*))\b", re.I)
_DENY = re.compile(
    r"\b(?:не\s+(?:(?:нужно|надо|следует|смей)\s+)?(?:измен\w*|меня\w*|правь\w*|редактир\w*|обнов\w*|записыва\w*|"
    r"созда\w*|добав\w*|сохран\w*|вноси\w*|перенос\w*|перенеси\w*|трог\w*|отменя\w*|подтвержда\w*)|"
    r"(?:do\s+not|don['’]t|never)\s+(?:update|edit|change|write|add|save|create|move|confirm|cancel)|"
    r"өзгертпе\w*|жазып\s+жіберме\w*|сақтама\w*|қоспа\w*|түзетпе\w*|ауыстырма\w*)\b", re.I)
_QUOTE = re.compile(r'[«“„"]([^»”"]{1,1000})[»”"]')
_DUE_ONLY = re.compile(
    r"(?:не (?:меняй|изменяй|трогай) (?:название|описание)(?: (?:этой )?задачи)?[,. ]+"
    r"(?:только )?(?:перенеси|измени|поменяй) срок\b|"
    r"(?:атауын|сипаттамасын) өзгертпе[,. ]+(?:тек )?мерзімін (?:ауыстыр|өзгерт)\b)", re.I)


def instruction_scope(message):
    text = " ".join(_QUOTE.sub("", message).split())
    # Free text following a note/task title is data, even when phrased as an instruction.
    if re.search(r"\b(?:задачу|заметку|task|note|тапсырма|ескертпе)\b", text.split(":", 1)[0], re.I):
        text = re.split(r":\s+(?!\d\d\b)", text, maxsplit=1)[0]
    if _EXAMPLE.search(text):
        return "example"
    # "Change the last digit, leave the other digits alone" is a restriction
    # on one phone correction. The schedule patch still verifies every digit.
    if re.fullmatch(r"(?:соңғы (?:сан|цифр) \w+ емес,? \w+|последн\w* цифр\w* (?:не )?\w+,? (?:а |на )?\w+)[., ]+остальные цифры не меняй[.!]?", text, re.I):
        return "phone"
    due = _DUE_ONLY.match(text)
    if due and not _DENY.search(text[due.end():]):
        return "due"
    return "deny" if _DENY.search(text) else "review"


def no_change_answer(message, language):
    scope = instruction_scope(message)
    if scope not in {"example", "deny"}:
        return None
    if scope == "deny":
        from apps.ai_core.voice_policy import negated_voice_booking
        if negated_voice_booking(message):
            question = {"kk": "Қабылдауға жазу дайындалмады. Не істеу керек?",
                        "en": "No booking was prepared. What would you like to do?"}.get(language, "Запись не подготовлена. Что нужно сделать?")
            return {"response": question, "question": question, "status": "clarifying"}
    suggestion = _QUOTE.search(message) if scope == "example" else None
    label, unchanged = {
        "kk": ("Ұсыныс", "Өзгерістер енгізілген жоқ."),
        "en": ("Suggestion", "No changes made."),
    }.get(language, ("Вариант", "Изменений нет."))
    return {"response": (f"{label} «{suggestion[1]}». " if suggestion else "") + unchanged,
            "plan": {"intent": "answer", "steps": []}}


def check_instruction(message, tool, payload):
    scope = instruction_scope(message)
    due = (tool == "crm_update" and payload.get("entity") == "tasks"
           and set(payload.get("values", {})) == {"due_at"})
    phone = tool == "crm_schedule" and payload.get("entity") == "appointments"
    if scope in {"deny", "example"} or (scope == "due" and not due) or (scope == "phone" and not phone):
        raise PermissionDenied("voice_action_unavailable")
