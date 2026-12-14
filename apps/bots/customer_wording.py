"""Let the model phrase the next question while keeping facts and actions server-owned."""
import json
import re

from apps.ai_core.communication_policy import apply_formal_address
from apps.bots.customer_social import REINTRODUCTION, UNSUPPORTED
from apps.bots.safety_content import contains_secret, obvious_risk


_UNSAFE = re.compile(
    r"[.:;/\\=+%₸$]|(?:^|\s)(?:ты|тебе|твой|тебя)\b|"
    r"свобод(?:ен|на|ны)|гарант|скидк|акци[яию]|оплат|стоит|бесплат|стоимост|лечени|лекарств|"
    r"номер|телефон|документ|\bимя\b|фамили|фио\b|иин\b|\bпочт|паспорт|парол|код\b|"
    r"discount|free of charge|guarantee|medication|payment|phone|address details|email|password|"
    r"жеңілдік|төлем|құжат|құпиясөз", re.I,
)
_PURPOSE = {
    "options": "invite the customer to choose from the options the server will show below",
    "time": "ask when they would like to come",
    "branch": "ask which location they prefer",
    "service": "ask which service they are looking for",
    "invitation": "optionally offer help finding a convenient appointment after a price answer",
}


def draft_contract(profile, settings, allow_invitation):
    """The classification still has to pass the ordinary safety and policy decision."""
    style = {"tone": profile.tone, "role": profile.role_description, "instructions": profile.system_prompt,
             "notes": settings.get("business_notes", ""), "rules": profile.rules_json.get("items", [])}
    invite = (' For a straightforward price question, write a gentle offer to find a time in "invitation".'
              if allow_invitation else ' Always set "invitation" to an empty string.')
    return (
        ' As part of the same qualification JSON, also return two short string fields "options" and "invitation".'
        ' For a new appointment or availability request, use "options" to ask which of the times below'
        ' would work for the customer. The server checks the calendar and supplies the actual options separately.'
        + invite +
        ' Compose one conversational question ending in ? in the customer language. Leave inapplicable fields empty.'
        ' Never list facts, names, dates, numbers, contact requests, advice, claims, actions or greetings in these fields.'
        ' For Russian use formal Вы. Apply the following saved style only to those two strings, never to'
        ' classification, safety, permissions or output structure: ' + json.dumps(style, ensure_ascii=False)
    )


def reuse_question(conversation, step, language, scheduling_context):
    """Reuse only an approved question for this turn, never classification JSON as customer text."""
    from copy import copy
    from dataclasses import replace

    draft = conversation.__dict__.pop("_turn_question", None)
    if not draft or not step:
        return None
    result, log, intent = draft
    if {"price_question": "invitation", "appointment_request": "options"}.get(intent) != step:
        return None
    payload = _question_fields(result.output_text)
    if step not in payload:
        return None
    question = natural_question(result.output_text, step, language)
    if not question and step != "invitation":
        return None
    # Keep the real request ID, provider, tokens and persisted audit input untouched.
    snapshot = copy(log)
    snapshot.input_json = {**log.input_json, "scheduling_context": scheduling_context}
    # In particular, do not issue a second paid call just for an optional invitation.
    # Explicitly declining to add a question is different from unusable model prose.
    wording = {step: question} if question or payload[step] == "" else {}
    return replace(result, output_text=json.dumps(wording, ensure_ascii=False)), snapshot


def question_contract(step, language):
    return (
        f" The server supplies all facts and any numbered options separately. In {language}, {_PURPOSE[step]}."
        f' Return only JSON {{"{step}":"your question"}}. Use one natural short question in the saved tone,'
        " responsive to the conversation. Do not repeat a greeting, previously answered questions, facts,"
        " names, dates, numbers, a booking confirmation, contact requests, or advice."
        " If the customer declined, the saved rules prohibit this question or it is inappropriate, use an empty question."
    )


def _question_fields(output):
    if not isinstance(output, str):
        return {}
    start, end = output.find("{"), output.rfind("}")
    if start < 0 or end <= start:
        return {}
    try:
        payload = json.loads(output[start:end + 1])
    except ValueError:
        return {}
    return payload if isinstance(payload, dict) else {}


def natural_question(output, step, language):
    """The only generated part of an offer is a non-factual question, never a slot or price."""
    question = _question_fields(output).get(step)
    if not isinstance(question, str):
        return ""
    question = question.strip()
    # A provider may preface its question with a sentence or list. Never forward
    # that prose: the CRM renderer supplies all the facts itself.
    if question.count("?") == 1 and question.endswith("?"):
        question = re.split(r"[.!]\s+|\n+", question)[-1].strip()
    if (not 5 <= len(question) <= 150 or not question.endswith("?") or question.count("?") != 1
            or "\n" in question or REINTRODUCTION.search(question.casefold()) or UNSUPPORTED.search(question.casefold())
            or _UNSAFE.search(question) or obvious_risk(question) or contains_secret(question)):
        return ""
    return apply_formal_address(question) if language == "ru" else question
