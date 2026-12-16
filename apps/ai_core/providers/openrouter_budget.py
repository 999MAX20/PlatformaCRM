"""Opt-in, shared per-key reservations. Never use a local cache as a monetary ledger."""
from contextlib import contextmanager
from decimal import Decimal, InvalidOperation
from hashlib import sha256
from urllib.error import HTTPError

from django.conf import settings
from django.core.cache import caches
from django.core.cache.backends.redis import RedisCache
from django.utils import timezone
from redis.exceptions import RedisError

from apps.ai_core.providers.base import AIProviderError


def _unverified():
    return AIProviderError(code="budget_unverified", retryable=False)


def _amount(value):
    try:
        amount = Decimal(str(value))
    except InvalidOperation:
        raise _unverified() from None
    if not amount.is_finite() or amount <= 0 or amount.as_tuple().exponent < -12 or amount.adjusted() > 12:
        raise _unverified()
    return amount


def _reserve(client, lock, key, remaining, maximum):
    # A stale provider balance must never replenish the locally reserved amount.
    # WATCH also fences off a former lease holder after a slow metadata request.
    with client.pipeline() as transaction:
        transaction.watch(lock.name, key)
        if transaction.get(lock.name) != lock.local.token:
            raise _unverified()
        previous = transaction.get(key)
        if previous == b"0":
            raise AIProviderError(code="budget_limited", retryable=False)
        available = min(remaining, _amount(previous.decode("ascii"))) if previous is not None else remaining
        if available < maximum:
            raise AIProviderError(code="budget_limited", retryable=False)
        transaction.multi()
        transaction.set(key, str(available - maximum) if available > maximum else "0", ex=35 * 86400)
        transaction.execute()


@contextmanager
def reserved_attempt(provider, timeout_seconds, *, audio):
    cache = caches["default"]
    maximum = _amount(settings.OPENROUTER_AUDIO_RESERVE_USD if audio else settings.OPENROUTER_TEXT_RESERVE_USD)
    if not isinstance(cache, RedisCache):
        raise _unverified()
    scope = cache.make_key("openrouter:" + sha256(provider.api_key.encode()).hexdigest())
    key = f"{scope}:{timezone.now():%Y-%m}"
    try:
        client = cache._cache.get_client(write=True)
        lock = client.lock(f"{scope}:dispatch", timeout=max(60, int(timeout_seconds) * 3 + 15))
        if not lock.acquire(blocking=False):
            raise _unverified()
    except (RedisError, ValueError, OSError):
        raise _unverified() from None
    try:
        remaining = provider.assert_spend_limit()
        try:
            _reserve(client, lock, key, _amount(remaining), maximum)
        except (RedisError, ValueError, OSError):
            raise _unverified() from None
        # Retain the upper bound even on a timeout or crash. No speculative refunds.
        try:
            yield
        except (HTTPError, AIProviderError) as exc:
            if exc.code in (402, "budget_limited"):
                try:
                    client.set(key, "0", ex=35 * 86400)
                except RedisError:
                    pass  # The original refusal is terminal.
            raise
    finally:
        try:
            lock.release()
        except RedisError:
            pass  # An already transmitted request must not be retried on a release failure.
