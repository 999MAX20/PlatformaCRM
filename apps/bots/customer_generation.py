"""One extra metered generation, never a replay of the customer's action."""
from django.conf import settings

from apps.ai_core.ai_client import AIClientError
from apps.ai_core.inbox_runtime import assert_current_inbound


def customer_generation(run, *, conversation, validate=None, **request):
    def attempt(**extra):
        result, log = run(**request, **extra)
        if validate is not None and not result.is_mock:
            validate(result, log)
        return result, log

    try:
        return attempt()
    except AIClientError as exc:
        if (exc.error_code not in {"invalid_response", "invalid_qualification"}
                or settings.AI_PROVIDER != "openrouter" or not settings.AI_INBOX_RECOVERY_MODEL):
            raise
    if conversation.pk:
        assert_current_inbound(conversation)
    # Re-enter the normal policy, quota, safety, billing and call log for this attempt.
    return attempt(customer_recovery=True)
