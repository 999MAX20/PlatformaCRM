"""Prepare replies/proposals and dispatch explicitly requested voice actions."""
from copy import deepcopy
from datetime import date
import re

from django.conf import settings
from django.utils import timezone
from rest_framework.exceptions import PermissionDenied

from apps.ai_core.agent_runtime import bind_command, bind_thread, bind_conversation
from apps.ai_core.assistant import build_crm_context, scoped_service_prices
from apps.ai_core.conversation_access import can_use_private_dental_formy, references_visible, staff_conversation
from apps.ai_core.conversation_copy import conversation_text
from apps.ai_core.conversation_memory import staff_memory
from apps.ai_core.conversation_router import OPERATIONS, effective_sources, explicit_target_ids, normalize_new_requests, resolve_step_target, route_turn
from apps.ai_core.conversation_state import assert_current_turn, fail_turn, locked_conversation
from apps.ai_core.crm_planner import plan_command
from apps.ai_core.ai_client import AIClientError
from apps.ai_core.crm_tools import ENTITIES, prepare_command, read_entities, scoped_entities, serialize_record, target_for_command
from apps.ai_core.models import AgentTurn, AIToolCallLog
from apps.ai_core.services import run_ai_request
from apps.ai_core.workflows import assert_workflow_enabled
from apps.ai_core.voice_policy import (selected_voice_transition, requires_voice_creation_review,
    validate_voice_plan, validate_voice_proposal)


PUBLIC_VOICE_REQUESTS = {
    "greeting": frozenset({"привет", "здравствуй", "здравствуйте", "добрый день", "сәлем", "сәлеметсіз бе", "hi", "hello"}),
    "voice_help": frozenset({"кто ты", "что ты умеешь", "чем ты можешь помочь", "сен кімсің", "не істей аласың",
                             "who are you", "what can you do"}),
}


def payload_references(payload):
    references = []
    if payload.get("entity_id"):
        references.append({"entity": payload["entity"], "id": payload["entity_id"]})
    for field, entity in (("client", "clients"), ("lead", "leads"), ("deal", "deals"), ("appointment", "appointments")):
        value = payload.get("values", {}).get(field)
        if type(value) is int:
            references.append({"entity": entity, "id": value})
    client = payload.get("values", {}).get("client")
    if isinstance(client, dict) and type(client.get("id")) is int:
        references.append({"entity": "clients", "id": client["id"]})
    preview_client = payload.get("preview", {}).get("client_id")
    if type(preview_client) is int:
        references.append({"entity": "clients", "id": preview_client})
    return references


def _completed_context(turn):
    references, results = [], []
    for log in turn.tool_calls.filter(status=AIToolCallLog.Statuses.EXECUTED).order_by("pk"):
        entity, entity_id = log.output_json.get("entity"), log.output_json.get("entity_id")
        if entity in ENTITIES and type(entity_id) is int:
            record = target_for_command(turn.conversation.business, turn.conversation.owner, entity, entity_id)
            references.append({"entity": entity, "id": entity_id})
            results.append({"tool_call_id": log.pk, "entity": entity, "record": serialize_record(ENTITIES[entity], record, turn.conversation.owner)})
    return references, results


def prepare_actions(turn, plan, memory, language, *, continuation=None):
    thread, user = turn.conversation, turn.conversation.owner
    plan = normalize_new_requests(deepcopy(plan))
    validate_voice_plan(turn.context_json, plan, turn.message)
    if thread.kind == "voice" and any(step["entity"] in {"clients", "appointments"} for step in plan["steps"]):
        from apps.ai_core.speech_numbers import ambiguous_spoken_phone
        if ambiguous_spoken_phone(turn.message):
            question = {
                "ru": "Не удалось точно распознать телефон. Напишите номер цифрами и повторите команду.",
                "kk": "Телефон нөмірі нақты танылмады. Нөмірді цифрлармен жазып, пәрменді қайталаңыз.",
                "en": "The phone number was not recognized clearly. Type the number in digits and repeat the command.",
            }.get(language, "The phone number was not recognized clearly. Type the number in digits and repeat the command.")
            return {"plan": plan, "prepared": [], "references": [], "question": question,
                    "response": question, "status": AgentTurn.Statuses.CLARIFYING}
    if thread.kind == "voice" and any(step["entity"] == "appointments" and step["operation"] == "create" for step in plan["steps"]):
        from apps.ai_core.voice_schedule_planner import prepare_schedule
        # Legacy two-step router output is collapsed before any client write.
        step = next(step for step in plan["steps"] if step["entity"] == "appointments")
        plan["steps"] = [{**step, "after": None, "request": turn.message}]
        return prepare_schedule(turn, plan, memory, language, option=(continuation or {}).get("option"))
    references, completed = _completed_context(turn)
    memory = {**memory, "completed_actions": completed}
    prepared = []
    question = ""
    action_draft = None
    clarification = {}
    for index, step in enumerate(plan["steps"]):
        turn.refresh_from_db(fields=["status", "memory_epoch"])
        assert_current_turn(staff_conversation(conversation_id=thread.pk, user=user, write=True), turn)
        existing = turn.tool_calls.filter(pk=step.get("tool_call_id")).first() if step.get("tool_call_id") else None
        if existing and existing.status in {AIToolCallLog.Statuses.EXECUTED, AIToolCallLog.Statuses.SUGGESTED}:
            step["completed"] = existing.status == AIToolCallLog.Statuses.EXECUTED
            continue
        parent = plan["steps"][step["after"]] if step.get("after") is not None else None
        if parent and not parent.get("completed"):
            break  # Its concrete result will require a separate reviewed proposal.
        parent_target = None
        if parent and step["operation"] != "create" and not step.get("target_id") and not step.get("query"):
            parent_log = turn.tool_calls.get(pk=parent["tool_call_id"])
            if parent_log.output_json.get("entity") == step["entity"]:
                step["target_id"] = parent_log.output_json.get("entity_id")
                parent_target = step["target_id"]
        can_keep_draft = thread.kind == "voice" and len(plan["steps"]) == 1 and (
            (step["entity"], step["operation"]) in {("tasks", "create"), ("tasks", "update"), ("appointments", "transition")})
        previous = (continuation or {}).get("step")
        original = previous["request"] if previous else turn.message
        action_message = f"{original}\n{turn.message}" if previous else step["request"]
        chosen = (continuation or {}).get("option")
        if previous and (chosen or previous.get("target_id")):
            selected = target_for_command(thread.business, user, step["entity"], chosen["id"] if chosen else previous["target_id"])
            target_id, found = selected.pk, [{"entity": step["entity"], "id": selected.pk}]
        else:
            target_id, question, found = resolve_step_target(thread=thread, user=user, step=step, language=language,
                message=turn.message, memory=memory, context=turn.context_json, parent_target=parent_target,
                allow_explicit_override=len(plan["steps"]) == 1, clarification=clarification if can_keep_draft else None)
        references.extend(found)
        if can_keep_draft:
            action_draft = {"entity": step["entity"], "target_id": target_id, "request": original}
            if target_id:
                step["target_id"] = target_id
        if question:
            if can_keep_draft and question == conversation_text("record_missing", language):
                question = conversation_text("formy_record_missing", language)
            break
        result = plan_command(business=thread.business, user=user, entity=step["entity"], entity_id=target_id,
                              message=action_message, conversation_memory=memory, persist=False,
                              expected_tool=OPERATIONS[step["operation"]], source_message=action_message if previous and step["entity"] == "tasks" else turn.message,
                              source_context=turn.context_json)
        question = result["question"]
        if question:
            break
        proposal = result["prepared_command"]
        if can_keep_draft and step["entity"] == "tasks" and step["operation"] == "update" and (
                re.search(r"\b(?:срок\w*|дедлайн\w*|мерзім\w*|deadline|due)\b", original, re.I)
                and "due_at" not in proposal["payload"]["values"]):
            question = conversation_text("formy_deadline_missing", language)
            break
        if can_keep_draft and step["entity"] == "appointments" and (
                re.match(r"(?:пожалуйста[ ,]+)?(?:перенес\w*|reschedule\b|move\b)", original, re.I)
                and proposal["payload"].get("action") != "reschedule"):
            question = conversation_text("formy_move_missing", language)
            break
        validate_voice_proposal(turn.context_json, proposal["tool"], proposal["payload"], message=turn.message)
        if proposal["tool"] == "crm_create" and step.get("after") is None:
            for previous in prepared:
                earlier = plan["steps"][previous["step"]]
                if (previous["tool"] == "crm_create" and earlier.get("after") is None
                        and earlier["request"].strip() != step["request"].strip()
                        and previous["payload"]["entity"] == proposal["payload"]["entity"]
                        and previous["payload"].get("values") == proposal["payload"].get("values")):
                    return {"plan": plan, "prepared": [], "references": references,
                            "question": conversation_text("duplicate_creation", language),
                            "response": conversation_text("duplicate_creation", language),
                            "status": AgentTurn.Statuses.CLARIFYING}
        references.extend(payload_references(proposal["payload"]))
        prepared.append({"step": index, **proposal})
    if action_draft:
        action_draft.update(card=turn.context_json.get("current_entity"), branch=turn.context_json.get("current_branch"))
    if action_draft and prepared and action_draft["entity"] == "tasks" and prepared[0]["tool"] == "crm_create":
        action_draft["has_proposal"] = True
    if question and action_draft and not clarification:
        clarification = {"kind": "record", "field": action_draft["entity"], "question": re.sub(r"\s*\(#\d+\)|(?<!\w)#\d+", "", question), "options": []}
        if action_draft["target_id"]:
            target = target_for_command(thread.business, user, action_draft["entity"], action_draft["target_id"])
            if action_draft["entity"] == "tasks":
                clarification["subject"] = {"entity": "tasks", "id": target.pk, "label": target.title}
            else:
                try:
                    patient = scoped_entities(thread.business, user, "clients").filter(pk=target.client_id).first()
                except PermissionDenied:
                    patient = None
                if patient:
                    references.append({"entity": "clients", "id": patient.pk})
                    clarification["subject"] = {"entity": "appointments", "id": target.pk, "label": patient.full_name}
    return {"plan": plan, "prepared": prepared, "references": references, "question": question,
            "response": question or conversation_text("review", language),
            "status": AgentTurn.Statuses.CLARIFYING if question else AgentTurn.Statuses.AWAITING_CONFIRMATION,
            "context": {"formy_action_draft": action_draft, "formy_clarification": clarification} if action_draft and (question or action_draft.get("has_proposal")) else {}}



def prepare_answer(turn, plan, memory, language):
    thread, user = turn.conversation, turn.conversation.owner
    if (plan.get("read") or {}).get("schedule") == "today":
        from apps.ai_core.schedule_answer import today_schedule_answer
        return today_schedule_answer(turn, language)
    if plan["intent"] == "analytics":
        from apps.ai_core.history import explain_history
        result = explain_history(business=thread.business, user=user, start=date.fromisoformat(plan["period"]["start"]),
                                 end=date.fromisoformat(plan["period"]["end"]), question=turn.message, conversation_memory=memory)
        return {"response": result["answer"] or conversation_text("no_data", language), "sources": result["sources"],
                "request_log_id": result.get("log_id"), "context": {"provider_state": result["provider_state"], "period": plan["period"]}}
    if thread.kind == "voice":
        from apps.ai_core.formy_prices import price_answer
        price_reply = price_answer(turn, memory, language)
        if price_reply:
            return price_reply
        if plan.get("intent") == "unavailable":
            return {"response": conversation_text("voice_unavailable", language),
                    "context": {"provider_state": "unavailable"}}
        config = assert_workflow_enabled(thread.business, "employee")
        sources = effective_sources(thread.business, user, config)
        context = {"timezone": thread.business.timezone, "summary": {},
                   "disabled_sources": sorted(set(ENTITIES) - set(sources))}
        if re.search(r"\b(?:прайс\w*|цен\w*|стоимост\w*|price\w*|баға\w*)\b", turn.message, re.I) and "appointments" in sources:
            from apps.bots.customer_facts import minimum_price_label
            currency = thread.business.currency
            context["business"] = {"currency": currency}
            context["services"] = [
                {"id": row["id"], "name": row["name"], "price_display": minimum_price_label(str(row["price_from"]), currency, language)}
                for row in scoped_service_prices(thread.business, user).order_by("name", "pk")[:50] if row["price_from"] is not None and currency]
        memory = {}
    else:
        context = build_crm_context(thread.business, user=user)
    answer_contract = None
    if plan.get("read"):
        entity = plan["read"]["entity"]
        archive = plan["read"].get("archive", "active")
        ids = explicit_target_ids(turn.message, entity)
        if thread.kind == "voice":
            requested = turn.message.casefold()
            query = plan["read"].get("query", "").strip().casefold()
            if ((query and query not in requested)
                    or (archive != "active" and not re.search(r"\b(?:архив\w*|archiv\w*|мұрағат\w*)", requested))):
                return {"response": conversation_text("formy_record_missing", language),
                        "status": AgentTurn.Statuses.CLARIFYING,
                        "question": conversation_text("formy_record_missing", language)}
        entity_id = next(iter(ids)) if len(ids) == 1 else None
        found = read_entities(business=thread.business, user=user, entity=entity,
                              query="" if entity_id else plan["read"].get("query", ""), entity_id=entity_id,
                              include_archived=archive != "active", archived_only=archive == "archived")
        if not found["count"] and (entity_id is not None or archive != "active"):
            return {"response": conversation_text("records_not_found", language), "sources": [], "references": [],
                    "context": {"provider_state": "no_data"}}
        total = scoped_entities(thread.business, user, entity, include_archived=archive != "active")
        if archive == "archived":
            total = total.filter(is_archived=True)
        key = {"leads": "latest_leads", "appointments": "upcoming_appointments"}.get(entity, entity)
        context[key] = found["results"]
        if thread.kind == "voice":
            allowed = {"id", "status", "start_at", "due_at", "is_archived"}
            if entity == "tasks":
                allowed.add("title")
            if entity == "clients" and (entity_id or plan["read"].get("query", "").strip()):
                allowed.add("full_name")
            # A count alone does not justify sending sample records.
            context[key] = [{k: v for k, v in row.items() if k in allowed} for row in found["results"]
                            if entity_id or query]
        context["summary"]["search"] = {"entity": entity, "query": plan["read"].get("query", ""),
                                         "count": found["count"], "shown": len(context[key]), "has_more": found["has_more"],
                                         "total_count": total.count(),
                                         "coverage": {"active": "permitted_non_archived_records", "archived": "permitted_archived_records",
                                                      "all": "permitted_active_and_archived_records"}[archive]}
        answer_contract = (
            " summary.search.total_count is the total in the explicitly stated coverage, without the search filter."
            " Archived records are included only when coverage says archived. is_archived describes each record's state."
            " Missing search results do not mean access is disabled. Only crm_context.disabled_sources establishes a disabled source."
            " summary.search.count is only the number matching query; shown is the bounded page size, never a total."
            " A question asking for both a total and a named record needs both facts: give total_count as the overall count,"
            " then explicitly label count as matching the search and identify the record. Never replace the overall count with count or shown."
            " Cite CRM-summary for these counters and entity sources for record details. These current counters are not historical period totals."
        )
    if thread.kind == "voice":
        answer_contract = (answer_contract or "") + (
            " In the answer, use HH:MM DD.MM.YYYY for deadlines and appointment times in the business timezone."
            " Use DD.MM.YYYY for dates without a time."
            " For CRM service prices reproduce the supplied price_display exactly, including its currency and minimum-price wording."
            " For other CRM monetary amounts with a known currency, include the supplied currency and omit zero decimal places."
        )
    result, log = run_ai_request(business=thread.business, user=user, prompt_type="crm_assistant", user_input=turn.message,
                                input_json={"crm_context": context, "conversation_memory": memory}, response_language=language,
                                response_contract=answer_contract)
    if thread.kind == "voice" and getattr(result, "is_mock", False):
        return {"response": conversation_text("voice_unavailable", language),
                "context": {"provider_state": "unavailable"}}
    prefixes = {"CLIENT": "clients", "LEAD": "leads", "DEAL": "deals", "TASK": "tasks", "APPOINTMENT": "appointments"}
    references = []
    for source in result.sources:
        prefix, _, value = source["id"].partition("-")
        if prefix in prefixes and value.isdigit():
            references.append({"entity": prefixes[prefix], "id": int(value)})
    return {"response": result.output_text, "sources": result.sources, "references": references,
            "request_log_id": log.pk, "context": {"provider_state": result.provider_state}}


def _commit_preparation(turn_id, user, result):
    thread_id = AgentTurn.objects.values_list("conversation_id", flat=True).get(pk=turn_id)
    with locked_conversation(thread_id, user) as thread:
        turn = thread.turns.get(pk=turn_id)
        assert_current_turn(thread, turn)
        references = result.get("references", [])
        if not references_visible(thread=thread, user=user, references=references):
            raise PermissionDenied("A referenced record is no longer available.")
        plan = result.get("plan", {})
        context = {**turn.context_json, **result.get("context", {}), "question": result.get("question", "")}
        for proposal in result.get("prepared", []):
            payload = proposal["payload"]
            validate_voice_proposal(context, proposal["tool"], payload, message=turn.message)
            current = prepare_command(business=thread.business, user=user, tool=proposal["tool"],
                payload={key: value for key, value in payload.items() if key in {"entity", "entity_id", "values", "action", "reason"}})
            if current.get("expected_version") != payload.get("expected_version"):
                raise PermissionDenied("CRM record changed. Request a fresh proposal.")
            log = AIToolCallLog.objects.create(business=thread.business, user=user, tool_name=proposal["tool"], input_json=payload)
            turn.tool_calls.add(log)
            plan["steps"][proposal["step"]]["tool_call_id"] = log.pk
        turn.plan_json = plan
        turn.response = result.get("response", "")
        if thread.kind == "voice" and turn.response:
            from apps.ai_core.communication_policy import apply_formal_address
            turn.response = apply_formal_address(turn.response)
        turn.status = result.get("status", AgentTurn.Statuses.COMPLETED)
        turn.sources_json = result.get("sources", [])
        turn.references_json = list({(item["entity"], item["id"]): item for item in references}.values())
        turn.context_json = context
        turn.request_log_id = result.get("request_log_id")
        turn.error_code = ""
        turn.completed_at = timezone.now() if turn.status == AgentTurn.Statuses.COMPLETED else None
        turn.save()
        thread.save(update_fields=["updated_at"])
        next_job = None
        creation_review = thread.kind == "voice" and any(
            requires_voice_creation_review(log.tool_name, log.input_json)
            for log in turn.tool_calls.filter(status=AIToolCallLog.Statuses.SUGGESTED))
        if turn.context_json.get("execution") == "direct" and turn.status == AgentTurn.Statuses.AWAITING_CONFIRMATION and not creation_review:
            from apps.ai_core.conversation_actions import confirm_turn
            from apps.ai_core.tool_registry import tool_call_fingerprint
            actions = [{"id": log.pk, "fingerprint": tool_call_fingerprint(log)}
                       for log in turn.tool_calls.filter(status=AIToolCallLog.Statuses.SUGGESTED)]
            turn, next_job = confirm_turn(conversation_id=thread.pk, turn_id=turn.pk, user=user,
                actions=actions, expected_revision=turn.sequence, _direct=True)
        return turn, next_job


def _prepare_selected_transition(turn, language, transition):
    entity, action = transition
    context = turn.context_json.get("current_entity") or {}
    eligible_statuses = {"appointments": {"created", "rescheduled"}, "tasks": {"open"}, "leads": {"new", "contacted"}}[entity]
    messages = {
        "ru": ("Откройте нужный приём, разрешите контекст карточки и повторите команду.",
               "Этот приём уже подтверждён или его статус не допускает подтверждения.", "Проверьте приём и подтвердите изменение статуса."),
        "kk": ("Қажетті қабылдауды ашып, карточка деректеріне рұқсат беріп, пәрменді қайталаңыз.",
               "Қабылдау расталған немесе оның күйі растауға мүмкіндік бермейді.", "Қабылдауды тексеріп, күйдің өзгеруін растаңыз."),
        "en": ("Open the appointment, allow card context and repeat the command.",
               "The appointment is confirmed or its status does not allow confirmation.", "Review the appointment and approve the status change."),
    }
    if entity == "tasks":
        messages = {
            "ru": ("Откройте порученную вам задачу, разрешите контекст карточки и повторите команду.",
                   "В работу можно взять открытую задачу, порученную вам.", "Проверьте задачу и подтвердите начало работы."),
            "kk": ("Сізге берілген тапсырманы ашып, карточка деректеріне рұқсат беріп, пәрменді қайталаңыз.",
                   "Өзіңізге берілген ашық тапсырманы жұмысқа ала аласыз.", "Тапсырманы тексеріп, жұмыстың басталуын растаңыз."),
            "en": ("Open your assigned task, allow card context and repeat the command.",
                   "You can start an open task assigned to you.", "Review the task and confirm that work has started."),
        }
    elif entity == "leads":
        messages = {
            "ru": ("Откройте нужную заявку, разрешите контекст карточки и повторите команду.",
                   "В работу можно взять новую заявку или заявку после контакта.", "Проверьте заявку и подтвердите начало работы."),
            "kk": ("Қажетті өтінімді ашып, карточка деректеріне рұқсат беріп, пәрменді қайталаңыз.",
                   "Жаңа немесе байланыс жасалған өтінімді жұмысқа алуға болады.", "Өтінімді тексеріп, жұмыстың басталуын растаңыз."),
            "en": ("Open the lead, allow card context and repeat the command.",
                   "You can start work on a new or contacted lead.", "Review the lead and confirm that work has started."),
        }
    clarify, unavailable, review = messages.get(language, messages["ru"])
    if context.get("entity") != entity:
        return {"response": clarify, "question": clarify, "status": AgentTurn.Statuses.CLARIFYING}
    thread, target_id = turn.conversation, context["id"]
    target = target_for_command(thread.business, thread.owner, entity, target_id, local_voice_lead=entity == "leads")
    if target.status not in eligible_statuses or (entity == "tasks" and target.assignee_id != thread.owner_id):
        return {"response": unavailable}
    tool = "crm_transition"
    payload = prepare_command(business=thread.business, user=thread.owner, tool=tool,
        payload={"entity": entity, "entity_id": target_id, "action": action, "values": {}})
    if (payload["before"].get("status") not in eligible_statuses
            or (entity == "tasks" and payload["before"].get("assignee") != thread.owner_id)):
        return {"response": unavailable}
    if entity == "leads":
        payload = bind_command(thread.business, payload)
    return {"plan": {"intent": "actions", "steps": [{"entity": entity, "operation": "transition", "target_id": target_id}]},
        "prepared": [{"step": 0, "tool": tool, "payload": payload}], "references": payload_references(payload),
        "response": review, "status": AgentTurn.Statuses.AWAITING_CONFIRMATION,
        **({"context": {"local_lead_start": True}} if entity == "leads" else {})}


def prepare_agent_turn(turn_id):
    turn = AgentTurn.objects.select_related("conversation__business", "conversation__agent", "conversation__owner").get(pk=turn_id)
    if turn.status != AgentTurn.Statuses.PREPARING:
        return {"turn_id": turn.pk, "status": turn.status}
    try:
        thread = staff_conversation(conversation_id=turn.conversation_id, user=turn.conversation.owner, write=True)
        turn.conversation = thread
        with bind_thread(thread), bind_conversation(thread.pk):
            assert_current_turn(thread, turn)
            config = assert_workflow_enabled(thread.business, "analyst" if turn.mode == "analytics" else "employee")
            language = config.get("language", "ru")
            if thread.kind == "voice":
                language = getattr(getattr(thread.owner, "preferences", None), "language", "ru")
                if language not in {"ru", "kk", "en"}:
                    language = "ru"
                from apps.ai_core.voice_consent import no_change_answer
                readonly = no_change_answer(turn.message, language)
                if readonly:
                    saved, _ = _commit_preparation(turn.pk, thread.owner, readonly)
                    return {"turn_id": saved.pk, "status": saved.status}
                from apps.ai_core.schedule_answer import is_today_request, today_schedule_answer
                if turn.mode == "work" and is_today_request(turn.message):
                    saved, _ = _commit_preparation(turn.pk, thread.owner, today_schedule_answer(turn, language))
                    return {"turn_id": saved.pk, "status": saved.status}
                from apps.ai_core.formy_notes import note_request
                note = note_request(turn, language)
                if note:
                    saved, _ = _commit_preparation(turn.pk, thread.owner, note)
                    return {"turn_id": saved.pk, "status": saved.status}
                from apps.ai_core.voice_callback import callback_request
                callback = callback_request(turn, language)
                if callback:
                    saved, _ = _commit_preparation(turn.pk, thread.owner, callback)
                    return {"turn_id": saved.pk, "status": saved.status}
                if turn.mode == "work":
                    from apps.ai_core.voice_confirm_callback import confirm_callback_request
                    paired_review = confirm_callback_request(turn, language, _prepare_selected_transition)
                    if paired_review:
                        saved, _ = _commit_preparation(turn.pk, thread.owner, paired_review)
                        return {"turn_id": saved.pk, "status": saved.status}
                transition = selected_voice_transition(turn.message)
                if turn.mode == "work" and transition:
                    saved, _ = _commit_preparation(turn.pk, thread.owner, _prepare_selected_transition(turn, language, transition))
                    return {"turn_id": saved.pk, "status": saved.status}
                if turn.mode == "work" and settings.FORMY_SPEECHKIT_TTS_ENABLED:
                    request = " ".join(turn.message.casefold().split()).rstrip(".!?")
                    for key, phrases in PUBLIC_VOICE_REQUESTS.items():
                        if request in phrases:
                            saved, _ = _commit_preparation(turn.pk, thread.owner, {
                                "response": conversation_text(key, language), "plan": {"intent": "greeting"},
                            })
                            return {"turn_id": saved.pk, "status": saved.status}
            from apps.ai_core.voice_inbox_attention import inbox_command, prepare_inbox_attention
            inbox = inbox_command(turn)
            if inbox:
                saved, _ = _commit_preparation(turn.pk, thread.owner, prepare_inbox_attention(thread, language, inbox))
                return {"turn_id": saved.pk, "status": saved.status}
            from apps.ai_core.voice_shift_handoff import prepare_shift_handoff, shift_handoff_command
            handoff = shift_handoff_command(turn)
            if handoff:
                saved, _ = _commit_preparation(turn.pk, thread.owner, prepare_shift_handoff(thread, language, handoff["day"]))
                return {"turn_id": saved.pk, "status": saved.status}
            from apps.ai_core.voice_visit_report import interval_visit_report, is_visit_report, previous_month_report
            if is_visit_report(turn):
                saved, _ = _commit_preparation(turn.pk, thread.owner, previous_month_report(turn, language))
                return {"turn_id": saved.pk, "status": saved.status}
            interval_report = interval_visit_report(turn, language)
            if interval_report:
                saved, _ = _commit_preparation(turn.pk, thread.owner, interval_report)
                return {"turn_id": saved.pk, "status": saved.status}
            from apps.ai_core.voice_clinic_facts import local_clinic_fact, prepare_clinic_fact
            clinic_fact = local_clinic_fact(turn)
            if clinic_fact:
                saved, _ = _commit_preparation(turn.pk, thread.owner, prepare_clinic_fact(turn, clinic_fact, language))
                return {"turn_id": saved.pk, "status": saved.status}
            memory = staff_memory(thread=thread, user=thread.owner, query=turn.message, before_sequence=turn.sequence)
            if thread.kind == "voice" and turn.mode == "work" and "appointments" in effective_sources(thread.business, thread.owner, config):
                from apps.ai_core.formy_prices import price_answer
                quote = price_answer(turn, memory, language)
                if quote:
                    saved, _ = _commit_preparation(turn.pk, thread.owner, quote)
                    return {"turn_id": saved.pk, "status": saved.status}
            continuation = None
            if thread.kind == "voice" and turn.mode == "work" and turn.context_json.get("schedule_parent"):
                from apps.ai_core.formy_action_draft import repeated_question, resume_formy_plan
                from apps.businesses.access import Actions, Resources, can

                continuation = resume_formy_plan(turn, memory)
                if turn.context_json.get("clarification_choice") and not continuation:
                    raise PermissionDenied("The clarification is no longer available.")
                if continuation:
                    pending = memory["pending"]
                    step = pending["plan"]["steps"][0]
                    if (not (can_use_private_dental_formy(thread, thread.owner)
                            or can(thread.owner, thread.business, Resources.AI_PIPELINE, Actions.SUGGEST).allowed)
                            or step["entity"] not in config["sources"]
                            or (config["tools"] is not None and OPERATIONS[step["operation"]] not in config["tools"])):
                        raise PermissionDenied("This agent capability is disabled.")
                    try:
                        result = (repeated_question(pending, references=pending["references"]) if continuation.get("repeat")
                                  else prepare_actions(turn, continuation["plan"], memory, language, continuation=continuation))
                    except AIClientError as exc:
                        if exc.error_code != "invalid_action_plan":
                            raise
                        result = repeated_question(pending, references=pending["references"])
                    saved, _ = _commit_preparation(turn.pk, thread.owner, result)
                    return {"turn_id": saved.pk, "status": saved.status}
            no_sources = turn.mode == "analytics" and not effective_sources(thread.business, thread.owner, config)
            if turn.plan_json.get("steps"):
                plan = turn.plan_json  # Resume only the unfinished steps of this turn.
            elif not config["sources"] or no_sources:
                plan = {"intent": "answer", "steps": [], "read": None, "period": None}
            else:
                for attempt in range(2 if turn.mode == "analytics" else 1):
                    turn.refresh_from_db(fields=["status", "memory_epoch"])
                    assert_current_turn(staff_conversation(conversation_id=thread.pk, user=thread.owner, write=True), turn)
                    try:
                        plan, _ = route_turn(thread=thread, user=thread.owner, message=turn.message, memory=memory,
                            context=turn.context_json, mode=turn.mode, language=language, format_retry=bool(attempt))
                        break
                    except AIClientError as exc:
                        if turn.mode != "analytics" or attempt or exc.error_code != "invalid_action_plan":
                            raise
            turn.refresh_from_db(fields=["status", "memory_epoch"])
            assert_current_turn(staff_conversation(conversation_id=thread.pk, user=thread.owner, write=True), turn)
            if no_sources:
                result = {"response": conversation_text("sources_unavailable", language), "plan": plan,
                          "sources": [], "context": {"provider_state": "no_data", "reason": "sources_unavailable"}}
            elif (plan.get("read") or {}).get("entity") == "clinic_facts":
                result = {**prepare_clinic_fact(turn, plan["read"]["query"], language), "plan": plan}
            elif plan["intent"] == "actions" and turn.mode == "analytics":
                result = {"response": conversation_text("analytics_read_only", language), "status": AgentTurn.Statuses.COMPLETED}
            elif plan["intent"] == "actions":
                result = prepare_actions(turn, plan, memory, language)
            elif plan["intent"] in {"greeting", "chat"} and thread.kind == "voice":
                from apps.ai_core.voice_chat import prepare_voice_chat
                result = {**prepare_voice_chat(turn, language), "plan": plan}
            elif plan["intent"] == "greeting":
                result = {"response": conversation_text("greeting", language), "plan": plan}
            elif plan["intent"] == "clarify":
                result = {"response": plan["question"], "question": plan["question"], "status": AgentTurn.Statuses.CLARIFYING, "plan": plan}
            elif plan["intent"] == "cancel":
                result = {"response": conversation_text("cancelled", language), "status": AgentTurn.Statuses.CANCELLED, "plan": plan}
            else:
                result = {**prepare_answer(turn, plan, memory, language), "plan": plan}
            saved, next_job = _commit_preparation(turn.pk, thread.owner, result)
            if next_job is not None:
                from apps.ai_core.conversation_state import dispatch_conversation_job
                dispatch_conversation_job(next_job)
                saved.refresh_from_db()
            return {"turn_id": saved.pk, "status": saved.status}
    except Exception as exc:
        code = "access_changed" if isinstance(exc, PermissionDenied) else "provider_unavailable"
        if isinstance(exc, PermissionDenied) and str(exc.detail) in {"voice_action_unavailable", "voice_one_operation"}:
            code = str(exc.detail)
        if getattr(exc, "error_code", "") in {"invalid_action_plan", "invalid_sources", "planner_unavailable", "rate_limited", "action_failed"}:
            code = exc.error_code
        fail_turn(turn_id, code)
        raise
