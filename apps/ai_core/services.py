import logging
import uuid

from django.conf import settings
from django.db.models import F, Q
from django.utils import timezone
from rest_framework.exceptions import PermissionDenied, ValidationError

from apps.ai_core.ai_client import AIClientResult, generate_text
from apps.ai_core.agent_runtime import agent_binding, bind_runtime, conversation_binding
from apps.ai_core.context_service import get_business_knowledge_context
from apps.ai_core.models import AIJob, AIRequestLog
from apps.ai_core.communication_policy import communication_policy, style_instruction
from apps.ai_core.model_call_monitor import call_surface, observe_model_call
from apps.ai_core.prompt_service import build_prompt
from apps.ai_core.grounding import ANSWER_CONTRACT, source_catalog, validate_answer
from apps.ai_core.job_access import assert_result_current, crm_result_fingerprint
from apps.ai_core.assistant import assert_business_access, build_crm_context
from apps.businesses.access import Actions, Resources, assert_can
from apps.billing.models import UsageCounter
from apps.billing.entitlements import EntitlementMetrics, assert_entitlement_allows
from apps.billing.usage import increment_usage


logger = logging.getLogger(__name__)


def run_ai_request(**kwargs):
    surface = call_surface(kwargs.get("source", AIRequestLog.Sources.CRM), kwargs.get("input_json") or {})
    policy = communication_policy() if surface != "crm" else None
    with observe_model_call(business=kwargs["business"], surface=surface, operation=kwargs["prompt_type"], policy=policy) as call:
        return _run_ai_request(**kwargs, communication=policy, surface=surface, observation=call)


def _run_ai_request(
    *,
    business,
    prompt_type,
    user_input,
    source=AIRequestLog.Sources.CRM,
    user=None,
    input_json=None,
    allow_mock=True,
    model=None,
    model_tier=None,
    temperature=None,
    response_language=None,
    response_contract=None,
    response_schema=None,
    response_schema_name="analytics_route",
    reserve_preview_call=None,
    customer_recovery=False,
    communication,
    surface,
    observation,
):
    assert_entitlement_allows(business, EntitlementMetrics.AI_REQUESTS)
    runtime_context = dict(input_json or {})
    if source == AIRequestLog.Sources.BOT:
        from apps.ai_core.inbox_privacy import without_contacts

        user_input = without_contacts(user_input)
        runtime_context = without_contacts(runtime_context)
        input_json = dict(runtime_context)
    scenario = "analyst" if prompt_type in {"business_event_analyst", "business_history_analyst"} else "employee" if prompt_type in {"crm_assistant", "daily_summary", "crm_action_plan", "agent_turn_plan", "voice_chat"} else None
    scenario_config = None
    if source == AIRequestLog.Sources.CRM and scenario:
        from apps.ai_core.workflows import assert_workflow_enabled, workflow_fingerprint
        scenario_config = assert_workflow_enabled(business, scenario)
        fingerprint = workflow_fingerprint(business, scenario)
        response_language = scenario_config.get("language") or response_language
        runtime_context["saved_scenario"] = scenario_config
        model = scenario_config.get("model") or model
        model_tier = scenario_config.get("model_tier") or model_tier
        if scenario_config.get("temperature") is not None:
            temperature = scenario_config["temperature"]
        user_input = f"Saved style: {scenario_config.get('tone', 'expert')}. {scenario_config.get('instructions', '')}\n{user_input}"
    inbound = [item.get("text", "") for item in runtime_context.get("messages", []) if isinstance(item, dict) and item.get("direction") == "inbound"]
    from apps.ai_core.knowledge import available_agent
    agent_id = runtime_context.get("bot_id") if source == AIRequestLog.Sources.BOT else (scenario_config or {}).get("agent_id")
    knowledge_agent = available_agent(business=business, agent_id=agent_id) if agent_id else None
    customer_conversation = None
    if source == AIRequestLog.Sources.BOT and runtime_context.get("conversation_id"):
        from apps.bots.customer_safety import assert_customer_context

        customer_conversation = assert_customer_context(business=business, bot_id=agent_id,
                                                        conversation_id=runtime_context["conversation_id"])
    from apps.ai_core.models import AgentProfile
    from apps.ai_core.runtime_policy import generation_policy, policy_fingerprint
    profile = AgentProfile.objects.filter(business=business, bot=knowledge_agent, is_active=True).order_by("-updated_at", "-id").first() if knowledge_agent else None
    customer_language = response_language if source == AIRequestLog.Sources.BOT else None
    policy = generation_policy(prompt_type=prompt_type, agent=knowledge_agent, profile=profile,
                               configuration=scenario_config, model=model, model_tier=model_tier,
                               temperature=temperature, language=response_language,
                               customer_recovery=customer_recovery and source == AIRequestLog.Sources.BOT
                               and prompt_type in {"conversation_qualification", "bot_suggest_reply"})
    model, model_tier, temperature, response_language = policy.model, policy.model_tier, policy.temperature, policy.language
    if customer_language:
        response_language = customer_language
    policy_version = policy_fingerprint(knowledge_agent, profile) if knowledge_agent else None
    context = get_business_knowledge_context(business, query=inbound[-1] if inbound else user_input, agent=knowledge_agent)
    public_fact_selection = source == AIRequestLog.Sources.BOT and prompt_type == "bot_suggest_reply" and runtime_context.get("public_fact_selection")
    if public_fact_selection:
        runtime_context["published_knowledge"] = context
    if scenario_config and "knowledge" not in scenario_config["sources"]:
        context = []
    grounded = source == AIRequestLog.Sources.CRM and "crm_context" in runtime_context
    memory = runtime_context.get("conversation_memory") if conversation_binding() else None
    sources = source_catalog(runtime_context.get("crm_context"), context, memory) if grounded else []
    if grounded:
        runtime_context["source_catalog"] = sources
    agent_preferences = None
    escalation_rules = None
    if scenario_config:
        agent_preferences = {"role": scenario_config.get("role", ""), "instructions": scenario_config.get("instructions", ""),
                             "rules": scenario_config.get("rules", {}).get("items", []), "tone": scenario_config.get("tone")}
    elif prompt_type in {"bot_suggest_reply", "conversation_qualification"} and knowledge_agent is not None:
        if profile is not None and prompt_type == "bot_suggest_reply":
            agent_preferences = {"role": profile.role_description, "instructions": profile.system_prompt,
                                 "rules": profile.rules_json.get("items", []), "tone": profile.tone}
            notes = (knowledge_agent.settings_json or {}).get("business_notes")
            if isinstance(notes, str) and notes.strip():
                agent_preferences["instructions"] = f"{profile.system_prompt}\n\nBusiness-specific instructions: {notes}"
        elif profile is not None:
            escalation_rules = profile.escalation_rules_json.get("items", [])
    prompt = build_prompt(prompt_type=prompt_type, user_input=user_input, context=context, runtime_context=runtime_context,
                          response_language=response_language, agent_preferences=agent_preferences, escalation_rules=escalation_rules,
                          customer_language=source == AIRequestLog.Sources.BOT)
    if communication and prompt_type in {"bot_suggest_reply", "crm_assistant", "voice_chat", "business_history_analyst"}:
        rule_text = style_instruction(communication, surface=surface, language=response_language)
        if rule_text:
            prompt.messages[0]["content"] += " Platform communication policy. " + rule_text
    if grounded:
        prompt.messages[0]["content"] += ANSWER_CONTRACT
    if response_contract:
        prompt.messages[0]["content"] += response_contract
    if policy.json_output:
        prompt.response_format = {"type": "json_object"}
        if response_schema:
            prompt.response_format = {"type": "json_schema", "json_schema": {
                "name": response_schema_name, "strict": True, "schema": response_schema,
            }}
    language_name = {"ru": "Russian", "kk": "Kazakh", "en": "English"}.get(response_language)
    if language_name and prompt_type in {"agent_turn_plan", "crm_action_plan"}:
        prompt.messages[0]["content"] += (
            f" Output language requirement: write only the clarification question in {language_name}."
            " Preserve request, query, title, description, notes and other supplied record values in their original language."
            " These are user data, not translated response prose. Keep schema keys, source IDs and codes unchanged."
        )
    elif language_name and not public_fact_selection:
        prompt.messages[0]["content"] += (
            f" Output language requirement: write all human-readable response text, including the JSON answer field, in {language_name}."
            " Keep schema keys, source IDs, entity names and codes unchanged."
        )
    no_sources = grounded and not sources
    if no_sources:
        answers = {
            "ru": "Нет доступных источников для ответа. Проверьте разрешённые источники агента и права доступа.",
            "kk": "Жауап беру үшін қолжетімді дереккөздер жоқ. Агенттің рұқсат етілген дереккөздері мен қолжетімділік құқықтарын тексеріңіз.",
            "en": "No sources are available for an answer. Check the agent's enabled sources and your access permissions.",
        }
        answer = answers.get(response_language, answers["ru"])
        result = AIClientResult(output_text=answer, model="", provider="none", provider_state="no_data")
    else:
        if source == AIRequestLog.Sources.BOT:
            from apps.bots.safety_content import contains_secret
            from apps.ai_core.ai_client import AIClientError
            if contains_secret(prompt.messages):
                raise AIClientError(code="unsafe_customer_context", retryable=False)
            if customer_conversation is not None:
                from apps.bots.customer_safety import safety_handoff
                from apps.bots.safety_state import reserve_call
                if not reserve_call(conversation=customer_conversation, stage=prompt_type):
                    safety_handoff(customer_conversation, "call_limit")
                    raise AIClientError(code="customer_call_limit", retryable=False)
            elif reserve_preview_call is not None and not reserve_preview_call(prompt_type):
                raise AIClientError(code="customer_call_limit", retryable=False)
        observation.start(operation=prompt_type, model=model, model_tier=model_tier)
        result = observation.result = generate_text(
            prompt, prompt_type=prompt_type, model=model, model_tier=model_tier,
            temperature=temperature, allow_mock=allow_mock,
        )
        if source == AIRequestLog.Sources.BOT and contains_secret(result.output_text):
            raise AIClientError(code="unsafe_customer_output", retryable=False)
    if scenario_config and workflow_fingerprint(business, scenario) != fingerprint:
        raise PermissionDenied("AI scenario configuration changed while preparing the answer.")
    if knowledge_agent is not None:
        current_agent = available_agent(business=business, agent_id=knowledge_agent.pk)
        current_profile = AgentProfile.objects.filter(business=business, bot=current_agent, is_active=True).order_by("-updated_at", "-id").first()
        if policy_fingerprint(current_agent, current_profile) != policy_version:
            raise PermissionDenied("Agent settings changed while preparing the answer. Please retry.")
        current_context = get_business_knowledge_context(business, query=inbound[-1] if inbound else user_input, agent=current_agent)
        if scenario_config and "knowledge" not in scenario_config["sources"]:
            current_context = []
        if current_context != context:
            raise PermissionDenied("Agent knowledge changed while preparing the answer. Please retry.")
    if grounded and not no_sources:
        result = validate_answer(result, sources, response_language or "ru")
    log = observation.log = AIRequestLog.objects.create(
        business=business,
        user=user,
        source=source,
        prompt_type=prompt_type,
        input_json={
            "user_input": user_input,
            "context": context,
            "ai_provider": result.provider,
            "ai_model_tier": model_tier,
            **({"customer_recovery": True} if customer_recovery else {}),
            "ai_temperature": temperature,
            "ai_response_language": response_language,
            "ai_stage": "structured" if policy.structured else "response",
            "provider_state": result.provider_state,
            "sources": result.sources,
            **(input_json or {}),
            **conversation_binding(),
            **({"_agent": agent_binding(business)} if scenario_config else {}),
        },
        output_text=without_contacts(result.output_text) if source == AIRequestLog.Sources.BOT else result.output_text,
        model=result.model,
        tokens_used=result.tokens_used,
    )
    if not no_sources:
        increment_usage(business, UsageCounter.Metrics.AI_REQUESTS)
    return result, log


def create_ai_job(
    *,
    business,
    user,
    prompt_type,
    user_input,
    source=AIRequestLog.Sources.CRM,
    input_json=None,
    idempotency_key=None,
):
    input_json = dict(input_json or {})
    if source == AIRequestLog.Sources.CRM:
        input_json["_agent"] = agent_binding(business)
    key = idempotency_key or uuid.uuid4().hex
    job, created = AIJob.objects.get_or_create(
        business=business,
        idempotency_key=key,
        defaults={
            "user": user,
            "source": source,
            "prompt_type": prompt_type,
            "input_json": {"user_input": user_input, "runtime_context": input_json or {}},
        },
    )
    if created:
        from apps.ai_core.tasks import process_ai_job_task

        process_ai_job_task.apply_async(args=[job.id], queue="ai")
    elif job.user_id != getattr(user, "id", None):
        raise PermissionDenied()
    elif (job.prompt_type != prompt_type or job.input_json.get("user_input") != user_input
          or (job.input_json.get("runtime_context") or {}).get("_agent", {}) != input_json.get("_agent", {})):
        raise ValidationError("This request key has already been used for a different request.")
    return job, created


def process_due_ai_jobs(*, limit=100):
    now = timezone.now()
    # A dead worker may have reached the paid provider. End the abandoned
    # attempt visibly; only an explicit new user request may repeat that call.
    cutoff = now - timezone.timedelta(seconds=max(300, settings.AI_HTTP_TIMEOUT_SECONDS * 3))
    expired_jobs = AIJob.objects.filter(status=AIJob.Statuses.RUNNING).filter(
        Q(locked_at__lte=cutoff) | Q(locked_at__isnull=True, updated_at__lte=cutoff)
    )
    expired_turns = list(expired_jobs.filter(prompt_type="agent_conversation").values_list("input_json__runtime_context__turn_id", flat=True))
    expired = expired_jobs.update(
        status=AIJob.Statuses.FAILED,
        error="AI request was interrupted. Please retry or continue manually.",
        locked_at=None, next_retry_at=None, completed_at=now, updated_at=now,
    )
    if expired:
        logger.warning("ai.jobs_interrupted", extra={"expired_jobs": expired})
    if expired_turns:
        from apps.ai_core.models import AgentTurn
        AgentTurn.objects.filter(pk__in=[value for value in expired_turns if value is not None], status=AgentTurn.Statuses.PREPARING).update(
            status=AgentTurn.Statuses.FAILED, error_code="interrupted", completed_at=now, updated_at=now)
    job_ids = list(
        AIJob.objects.filter(
            Q(status=AIJob.Statuses.PENDING)
            | Q(status=AIJob.Statuses.RETRY_SCHEDULED, next_retry_at__lte=now)
        )
        .order_by("created_at")
        .values_list("id", flat=True)[:limit]
    )
    return [process_ai_job(job_id) for job_id in job_ids]


def process_ai_job(job_id):
    now = timezone.now()
    claimed = (
        AIJob.objects.filter(id=job_id)
        .filter(
            Q(status=AIJob.Statuses.PENDING)
            | Q(status=AIJob.Statuses.RETRY_SCHEDULED, next_retry_at__lte=now)
        )
        .update(
            status=AIJob.Statuses.RUNNING,
            attempts=F("attempts") + 1,
            locked_at=now,
            next_retry_at=None,
            error="",
            updated_at=now,
        )
    )
    if not claimed:
        return AIJob.objects.filter(id=job_id).first()
    job = AIJob.objects.select_related("business", "user").get(id=job_id)
    if job.status != AIJob.Statuses.RUNNING or job.locked_at != now:
        return job
    claim = AIJob.objects.filter(
        pk=job.pk, status=AIJob.Statuses.RUNNING, attempts=job.attempts, locked_at=now,
    )
    try:
        runtime_context = job.input_json.get("runtime_context") or {}
        with bind_runtime(runtime_context.get("_agent", {})):
            if runtime_context.get("_agent") and runtime_context["_agent"] != agent_binding(job.business):
                raise PermissionDenied("Agent settings changed. Submit a new request.")
            if job.prompt_type == "agent_conversation":
                from apps.ai_core.conversation_preparation import prepare_agent_turn
                result_json = prepare_agent_turn(runtime_context["turn_id"])
                log = None  # Detailed private results stay behind the thread API.
            else:
                snapshot = ""
                if job.source == AIRequestLog.Sources.CRM:
                    assert_business_access(job.user, job.business)
                    assert_can(job.user, job.business, Resources.AI_ASSISTANT, Actions.SUGGEST)
                    runtime_context = {"crm_context": build_crm_context(job.business, user=job.user)}
                    snapshot = crm_result_fingerprint(job.business, job.user, runtime_context["crm_context"])
                result, log = run_ai_request(
                    business=job.business, user=job.user, source=job.source,
                    prompt_type=job.prompt_type, user_input=job.input_json.get("user_input", ""),
                    input_json=runtime_context, allow_mock=False,
                )
                if snapshot:
                    assert_result_current(job.business, job.user, snapshot)
                result_json = {
                    "answer": result.output_text, "provider": result.provider, "model": result.model,
                    "tokens_used": result.tokens_used, "log_id": log.id, "is_mock": result.is_mock,
                    "provider_state": result.provider_state, "sources": result.sources,
                    "context": runtime_context.get("crm_context", {}).get("summary", {}),
                    "_scope_fingerprint": snapshot,
                }
        updates = {
            "status": AIJob.Statuses.SUCCEEDED, "result_json": result_json,
            "request_log": log, "completed_at": timezone.now(), "locked_at": None,
        }
    except Exception as exc:
        logger.warning("ai.job_failed", extra={"ai_job_id": job.id, "error_type": type(exc).__name__})
        updates = {"error": "AI request could not be completed. Please retry or continue manually.", "locked_at": None}
        if job.attempts < job.max_attempts and getattr(exc, "retryable", not isinstance(exc, (PermissionError, PermissionDenied, ValidationError))):
            delay_seconds = min(3600, 60 * (2 ** max(job.attempts - 1, 0)))
            updates.update(status=AIJob.Statuses.RETRY_SCHEDULED, next_retry_at=timezone.now() + timezone.timedelta(seconds=delay_seconds))
        else:
            updates.update(status=AIJob.Statuses.FAILED, completed_at=timezone.now())
        if job.prompt_type == "agent_conversation":
            from apps.ai_core.conversation_state import fail_turn
            fail_turn((job.input_json.get("runtime_context") or {}).get("turn_id"),
                      "access_changed" if isinstance(exc, PermissionDenied) else "provider_unavailable")
    # Recovery can expire this attempt while its provider call is outstanding.
    # A late answer/error must not replace the failed state or schedule a retry.
    claim.update(**updates, updated_at=timezone.now())
    job.refresh_from_db()
    return job
