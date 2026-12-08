import json
import time
from decimal import Decimal, InvalidOperation
from functools import lru_cache
from urllib import request

from django.conf import settings

from apps.ai_core.providers.base import AIProviderError
from apps.ai_core.providers.compatible import OpenAICompatibleProvider


@lru_cache(maxsize=16)
def _verify_monthly_key_limit(base_url, api_key, ceiling, minute):
    # Cache only a successful policy check. OpenRouter applies the monetary
    # limit itself to each generation, including concurrent workers.
    query = request.Request(f"{base_url.rstrip('/')}/key", headers={"Authorization": f"Bearer {api_key}"})
    try:
        with request.urlopen(query, timeout=5) as response:
            body = json.loads(response.read(65536), parse_float=Decimal)
        data = body["data"]
        limit = Decimal(str(data["limit"]))
        remaining = Decimal(str(data["limit_remaining"]))
    except (OSError, ValueError, TypeError, KeyError, InvalidOperation):
        raise AIProviderError(code="budget_unverified", retryable=False) from None
    if (not limit.is_finite() or not remaining.is_finite() or not 0 < limit <= ceiling
            or data.get("limit_reset") != "monthly" or data.get("is_management_key") is True):
        raise AIProviderError(code="budget_unverified", retryable=False)
    if remaining <= 0:
        raise AIProviderError(code="budget_limited", retryable=False)


class OpenRouterProvider(OpenAICompatibleProvider):
    provider = "openrouter"

    def __init__(self):
        self.api_key = settings.OPENROUTER_API_KEY
        self.base_url = settings.OPENROUTER_BASE_URL
        self.app_name = settings.OPENROUTER_APP_NAME
        self.site_url = settings.OPENROUTER_SITE_URL

    def assert_spend_limit(self):
        configured = settings.OPENROUTER_MONTHLY_CAP_USD
        if configured == "":
            return
        try:
            ceiling = Decimal(str(configured))
        except InvalidOperation:
            raise AIProviderError(code="budget_unverified", retryable=False) from None
        if not ceiling.is_finite() or ceiling <= 0:
            raise AIProviderError(code="budget_unverified", retryable=False)
        _verify_monthly_key_limit(self.base_url, self.api_key, ceiling, int(time.monotonic() // 60))

    def _prepare_payload(self, prompt, payload):
        self.assert_spend_limit()
        options = dict(getattr(prompt, "provider_options", None) or {})
        if settings.OPENROUTER_REQUIRE_ZDR:
            options.update(zdr=True, data_collection="deny")
        if options:
            payload["provider"] = options
        return payload
