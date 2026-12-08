"""Short-lived receipts for interrupted browser refresh operations."""
import json
from uuid import UUID

from django.conf import settings
from django.core.cache import cache
from django.db import transaction
from django.utils import timezone
from django.utils.crypto import constant_time_compare, salted_hmac
from rest_framework_simplejwt.exceptions import TokenError
from rest_framework_simplejwt.settings import api_settings
from rest_framework_simplejwt.tokens import RefreshToken, UntypedToken
from rest_framework_simplejwt.token_blacklist.models import OutstandingToken

from apps.integrations.credential_encryption import (
    decrypt_credential_value,
    encrypt_credential_value,
)

# Covers the existing 60s response timeout plus a 20s CSRF bootstrap on retry.
RECOVERY_SECONDS = 90


def operation_key(request, data):
    operation = data.get("operation_id")
    if operation is None:
        return None
    try:
        operation = str(UUID(str(operation)))
    except (ValueError, TypeError, AttributeError):
        raise TokenError("Invalid refresh operation.") from None
    cookie = request.COOKIES.get(settings.AUTH_REFRESH_COOKIE_NAME, "")
    if not cookie or not constant_time_compare(cookie, str(data.get("refresh", ""))):
        raise TokenError("Refresh operation requires its browser cookie.")
    return "auth-refresh-operation:" + salted_hmac("refresh-operation", operation).hexdigest()


def signed_refresh(raw):
    # Signature/expiry remain mandatory even for an already consumed credential.
    token = UntypedToken(raw)
    if token.get("token_type") != "refresh":
        raise TokenError("Invalid refresh credential.")
    return token


def operation_binding(key, parent_jti, current_jti):
    return salted_hmac("refresh-logout-binding", f"{key}:{parent_jti}:{current_jti}").hexdigest()


def recover_result(key, raw, user, data):
    from apps.accounts.device_sessions import active_device_session
    from apps.accounts.mfa import requires_mfa
    from apps.accounts.session_security import token_matches_auth_epoch

    encrypted = cache.get(key)
    if encrypted is None:
        return None
    receipt = json.loads(decrypt_credential_value(encrypted))
    result = receipt["result"]
    if (receipt["user"] != str(user.pk)
            or receipt["activity"] != (data.get("activity") is True)
            or not any(constant_time_compare(raw, item) for item in (receipt["original"], result["refresh"]))):
        raise TokenError("Refresh operation does not match.")
    current = RefreshToken(result["refresh"])
    if not token_matches_auth_epoch(user, current) or (requires_mfa(user) and not current.get("mfa_verified")):
        raise TokenError("Refresh session is no longer valid.")
    session = active_device_session(user, current, lock=True)
    if session is None or session.refresh_jti != current["jti"]:
        raise TokenError("Refresh operation is no longer current.")
    return result


def remember_result(key, raw, user, data, result):
    if not key:
        return
    # A receipt is useful only for a tracked session; legacy untracked clients
    # keep strict single-use rotation rather than gaining a replay exception.
    if not RefreshToken(result["refresh"]).get("sid"):
        return
    receipt = {"original": raw, "user": str(user.pk),
               "activity": data.get("activity") is True, "result": result}
    encrypted = encrypt_credential_value(json.dumps(receipt, separators=(",", ":")))
    if not cache.add(key, encrypted, timeout=RECOVERY_SECONDS):
        # Called inside the rotation transaction: collisions must roll it back.
        raise TokenError("Refresh operation already exists.")


@transaction.atomic
def logout_browser_session(request, raw):
    from apps.accounts.models import AccountSession, User
    from apps.accounts.device_sessions import active_device_session
    from apps.accounts.session_security import blacklist_refresh_token, token_matches_auth_epoch

    data = request.data.copy()
    data["refresh"] = raw
    if data.get("operation_id"):
        try:
            key = operation_key(request, data)
            token = signed_refresh(raw)
            user = User.objects.select_for_update().filter(pk=token.get(api_settings.USER_ID_CLAIM)).first()
            if user and user.is_active and token_matches_auth_epoch(user, token):
                session = AccountSession.objects.select_for_update().filter(
                    user=user, auth_epoch=user.auth_epoch, refresh_parent_jti=token["jti"],
                    revoked_at__isnull=True, expires_at__gt=timezone.now(),
                ).first()
                if session and (not token.get("sid") or str(session.pk) == token["sid"]):
                    expected = operation_binding(key, token["jti"], session.refresh_jti)
                    if constant_time_compare(session.refresh_operation_hash, expected):
                        outstanding = OutstandingToken.objects.filter(user=user, jti=session.refresh_jti).first()
                        if outstanding:
                            current = RefreshToken(outstanding.token)
                            if active_device_session(user, current, lock=True).pk == session.pk:
                                raw = outstanding.token
        except TokenError:
            pass  # Invalid receipts never authorize revocation of another session.
    return blacklist_refresh_token(raw)
