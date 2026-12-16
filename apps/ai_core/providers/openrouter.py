import json
from contextlib import contextmanager
from hashlib import sha256
from decimal import Decimal, InvalidOperation
from uuid import uuid4
from urllib import request

from django.conf import settings
from django.core.cache import cache

from apps.ai_core.providers.base import AIProviderError
from apps.ai_core.providers.compatible import OpenAICompatibleProvider


def _verify_monthly_key_limit(base_url, api_key, ceiling):
    # A previous success says nothing about this dispatch or the key's current policy.
    query = request.Request(f"{base_url.rstrip('/')}/key", headers={"Authorization": f"Bearer {api_key}"})
    try:
        with request.urlopen(query, timeout=5) as response:
            body = json.loads(response.read(65536), parse_float=Decimal)
        data = body["data"]
        limit = Decimal(str(data["limit"]))
        remaining = Decimal(str(data["limit_remaining"]))
    except (OSError, ValueError, TypeError, KeyError, InvalidOperation):
        raise AIProviderError(code="budget_unverified", retryable=False) from None
    if (not limit.is_finite() or not remaining.is_finite() or not 0 < limit <= ceiling or remaining > limit
            or data.get("limit_reset") != "monthly" or data.get("is_management_key") is True):
        raise AIProviderError(code="budget_unverified", retryable=False)
    if remaining <= 0:
        raise AIProviderError(code="budget_limited", retryable=False)
    return remaining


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
            if settings.OPENROUTER_RESERVE_BUDGET:
                raise AIProviderError(code="budget_unverified", retryable=False)
            return
        try:
            ceiling = Decimal(str(configured))
        except InvalidOperation:
            raise AIProviderError(code="budget_unverified", retryable=False) from None
        if not ceiling.is_finite() or ceiling <= 0:
            raise AIProviderError(code="budget_unverified", retryable=False)
        return _verify_monthly_key_limit(self.base_url, self.api_key, ceiling)

    @contextmanager
    def dispatch(self, timeout_seconds, *, audio=False):
        """One metered dispatch per key. Never authorize on an unavailable cache or meter."""
        if settings.OPENROUTER_RESERVE_BUDGET:
            from apps.ai_core.providers.openrouter_budget import reserved_attempt

            with reserved_attempt(self, timeout_seconds, audio=audio):
                yield
            return
        if settings.OPENROUTER_MONTHLY_CAP_USD == "":
            yield
            return
        key = "ai:spend:" + sha256(self.api_key.encode()).hexdigest()
        token = uuid4().hex
        try:
            acquired = cache.add(key, token, timeout=max(60, int(timeout_seconds) * 3 + 15))
        except Exception:
            raise AIProviderError(code="budget_unverified", retryable=False) from None
        if not acquired:
            raise AIProviderError(code="budget_unverified", retryable=False)
        try:
            self.assert_spend_limit()
            yield
        finally:
            # A release failure must not make an already sent operation retryable.
            try:
                if cache.get(key) == token:
                    cache.delete(key)
            except Exception:
                pass  # The lease expires. New attempts still require a fresh meter.

    def generate_text(self, prompt, *, model, temperature, timeout_seconds):
        if not self.api_key or not self.base_url:
            raise AIProviderError(code="not_configured", retryable=False)
        with self.dispatch(timeout_seconds):
            return super().generate_text(prompt, model=model, temperature=temperature, timeout_seconds=timeout_seconds)

    def _prepare_payload(self, prompt, payload):
        options = dict(getattr(prompt, "provider_options", None) or {})
        if settings.OPENROUTER_REQUIRE_ZDR:
            options.update(zdr=True, data_collection="deny")
        if options:
            payload["provider"] = options
        return payload
