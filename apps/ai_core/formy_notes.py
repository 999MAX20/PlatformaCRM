"""Resolve a literal note without passing free text or previous notes to a model."""
import re
from itertools import product

from apps.ai_core.agent_runtime import bind_command
from apps.ai_core.conversation_copy import conversation_text
from apps.ai_core.crm_tools import prepare_command, scoped_entities, target_for_command
from apps.ai_core.models import AgentTurn


_NOTE = re.compile(
    r"(?P<before>[^:\n]{0,120}?)\b(?P<verb>добавь(?:те)?|допиши(?:те)?|замени(?:те)?|add|append|replace)"
    r"\s+(?:a\s+|the\s+)?(?:заметку|note)\b(?P<after>[^:\n]{0,110})\s*:\s*(?P<body>.+)", re.I | re.S)
_CLIENT = re.compile(r"(?:к |для |to )?(?:(?:этого|этому|this) )?(?:клиент\w*|пациент\w*|client|patient)(?:\s*[#№](\d+))?", re.I)
_VISIT = re.compile(r"(?:к |для |to )?(?:(?:этому|этой|this) )?(?:при[её]м\w*|записи|appointment|visit)(?:\s*[#№](\d+))?", re.I)


def _names(label):
    # Expand only common dative forms. A partial match is never sufficient.
    words = label.split()
    if len(words) not in (2, 3) or not all(re.fullmatch(r"[\w-]+", w) for w in words):
        return []
    forms = []
    for word in words:
        word = word.title()
        alternatives = {word}
        for ending, base in (("ой", "а"), ("е", "а"), ("ии", "ия"), ("у", "")):
            if word.endswith(ending):
                alternatives.add(word[:-len(ending)] + base)
        forms.append(alternatives)
    return [" ".join(parts) for parts in product(*forms)]


def note_request(turn, language):
    match = _NOTE.fullmatch(turn.message.strip())
    if not match:
        return None
    thread, actor = turn.conversation, turn.conversation.owner
    current = turn.context_json.get("current_entity")
    label = (match["before"] + " " + match["after"]).strip(" ,")
    entity, target_id = "clients", None
    if visit := _VISIT.fullmatch(label):
        entity, target_id = "appointments", visit[1]
    elif patient := _CLIENT.fullmatch(label):
        target_id = patient[1]
    elif not label and current and current["entity"] in {"clients", "appointments"}:
        entity = current["entity"]
    else:
        names = _names(label)
        rows = list(scoped_entities(thread.business, actor, entity).filter(full_name__in=names)
                    .values_list("pk", flat=True)[:2])
        if len(rows) == 1:
            target_id = rows[0]
    if not target_id and current and (not label or _VISIT.fullmatch(label) or _CLIENT.fullmatch(label)):
        target_id = current["id"] if current["entity"] == entity else None
    if not target_id or (current and current != {"entity": entity, "id": int(target_id)}):
        question = conversation_text("formy_record_missing", language)
        return {"question": question, "response": question, "status": AgentTurn.Statuses.CLARIFYING}
    target = target_for_command(thread.business, actor, entity, int(target_id))
    text = match["body"].strip()
    if target.notes and not match["verb"].casefold().startswith(("замени", "replace")):
        text = target.notes + "\n" + text
    payload = prepare_command(business=thread.business, user=actor, tool="crm_update",
        payload={"entity": entity, "entity_id": target.pk, "values": {"notes": text}})
    return {"plan": {"intent": "actions", "steps": [{"entity": entity, "operation": "update", "target_id": target.pk}]},
            "references": [{"entity": entity, "id": target.pk}], "response": conversation_text("review", language),
            "status": AgentTurn.Statuses.AWAITING_CONFIRMATION,
            "prepared": [{"step": 0, "tool": "crm_update", "payload": bind_command(thread.business, payload)}]}
