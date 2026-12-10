import logging
from contextlib import contextmanager
from time import monotonic

from django.conf import settings
from django.db import DatabaseError, transaction
from rest_framework.exceptions import APIException

from apps.ai_core.ai_client import AIClientError, resolve_model
from apps.ai_core.agent_runtime import voice_runtime
from apps.ai_core.models import AIModelCall, AIRequestLog
from apps.integrations.sanitization import sanitize_error_text


logger = logging.getLogger(__name__)


def call_surface(source, context):
    if source == AIRequestLog.Sources.BOT:
        if context.get("is_preview") or (not context.get("conversation_id") and context.get("bot_id")):
            return AIModelCall.Surfaces.PREVIEW
        return AIModelCall.Surfaces.INBOX
    return AIModelCall.Surfaces.FORMY if voice_runtime() else AIModelCall.Surfaces.CRM


class CallObservation:
    started = None
    result = None
    log = None

    def start(self, *, operation, model, model_tier):
        self.provider = settings.AI_PROVIDER
        self.model = resolve_model(prompt_type=operation, model=model, model_tier=model_tier)
        self.started = monotonic()


@contextmanager
def observe_model_call(*, business, surface, operation, policy):
    call = CallObservation()
    outcome, code = AIModelCall.Outcomes.SUCCESS, ""
    try:
        yield call
    except Exception as exc:
        if isinstance(exc, AIClientError):
            code = exc.error_code
        elif isinstance(exc, APIException):
            code = exc.default_code
        else:
            code = "internal_error"
        outcome = (AIModelCall.Outcomes.BLOCKED if code in {"ai_disabled", "customer_call_limit", "unsafe_customer_context"}
                   else AIModelCall.Outcomes.FAILED)
        raise
    finally:
        if call.started is not None:
            result = call.result
            if result and result.is_mock and outcome == AIModelCall.Outcomes.SUCCESS:
                outcome = AIModelCall.Outcomes.MOCK
            try:
                with transaction.atomic():
                    AIModelCall.objects.create(business=business, request_log=call.log, surface=surface,
                        operation=operation, provider=sanitize_error_text(result.provider if result else call.provider)[:32],
                        model=sanitize_error_text((result.model if result else call.model) or "")[:128],
                        outcome=outcome, error_code=sanitize_error_text(code)[:64],
                        elapsed_ms=round((monotonic() - call.started) * 1000),
                        tokens=result.tokens_used if result else 0, policy_revision=policy.revision if policy else None)
            except DatabaseError:
                logger.warning("ai_model_call_metadata_unavailable")


def mark_invalid_result(log, code="invalid_response"):
    if not isinstance(log, AIRequestLog) or not log.pk:
        return
    try:
        with transaction.atomic():
            AIModelCall.objects.filter(request_log=log, outcome=AIModelCall.Outcomes.SUCCESS).update(
                outcome=AIModelCall.Outcomes.FAILED, error_code=code)
    except DatabaseError:
        logger.warning("ai_model_call_metadata_unavailable")
