"""Recheck which CRM facts a completed assistant request may still disclose."""
import hashlib
import json

from rest_framework.exceptions import PermissionDenied

from apps.ai_core.agent_runtime import agent_binding, bind_runtime, resolve_agent
from apps.ai_core.assistant import build_crm_context
from apps.ai_core.conversation_access import memory_access_fingerprint
from apps.ai_core.models import AIJob, AIRequestLog
from apps.businesses.access import Actions, Resources, assert_can
from apps.core.domain_errors import ModuleDisabled


def crm_result_fingerprint(business, user, context):
    # The timestamp of generation is incidental. Time-sensitive counters and
    # the rows and fields supplied to the model are part of the result's scope.
    snapshot = {key: value for key, value in context.items() if key != "generated_at"}
    payload = {"facts": snapshot, "agent": agent_binding(business),
               "access": memory_access_fingerprint(business=business, agent=resolve_agent(business), user=user)}
    return hashlib.sha256(json.dumps(payload, sort_keys=True, ensure_ascii=False).encode()).hexdigest()


def assert_result_current(business, user, snapshot):
    from django.contrib.auth import get_user_model
    from apps.businesses.models import Business

    actor = get_user_model().objects.filter(pk=user.pk, is_active=True).first()
    current = Business.objects.filter(pk=business.pk).first()
    if not actor or not current:
        raise PermissionDenied("Assistant access changed.")
    assert_can(actor, current, Resources.AI_ASSISTANT, Actions.SUGGEST)
    if crm_result_fingerprint(current, actor, build_crm_context(current, user=actor)) != snapshot:
        raise PermissionDenied("Assistant sources or access changed. Submit a new request.")


def job_result_for_user(job, user):
    if (job.status != AIJob.Statuses.SUCCEEDED or job.source != AIRequestLog.Sources.CRM
            or job.prompt_type == "agent_conversation" or not getattr(user, "is_active", False) or job.user_id != user.pk):
        return {}
    if not isinstance(job.result_json, dict):
        return {}
    stored = job.result_json.get("_scope_fingerprint")
    if not isinstance(stored, str) or not stored:
        return {}
    runtime = job.input_json.get("runtime_context") or {}
    try:
        with bind_runtime(runtime.get("_agent", {})):
            assert_result_current(job.business, user, stored)
    except (PermissionDenied, ModuleDisabled):
        return {}
    return {field: value for field, value in job.result_json.items() if field != "_scope_fingerprint"}
