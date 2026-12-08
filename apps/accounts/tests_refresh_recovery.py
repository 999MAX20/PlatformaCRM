from datetime import timedelta
from unittest.mock import patch
from uuid import uuid4

from django.conf import settings
from django.core.cache import cache
from django.test import TestCase, override_settings
from django.utils import timezone
from rest_framework.test import APIClient
from rest_framework_simplejwt.tokens import AccessToken, RefreshToken
from rest_framework_simplejwt.serializers import TokenRefreshSerializer

from apps.accounts.models import AccountSession, User
from apps.accounts.refresh_recovery import RECOVERY_SECONDS


@override_settings(AUTH_DEVICE_SESSIONS_ENABLED=True, AUTH_PRIVILEGED_MFA_REQUIRED=False)
class RefreshRecoveryTests(TestCase):
    def setUp(self):
        cache.clear()
        self.user = User.objects.create_user(username="recovery", email="recovery@example.invalid", password="StrongPass123!")
        self.client, self.original, self.session = self.login()
        self.operation = str(uuid4())

    def login(self):
        client = APIClient()
        response = client.post("/api/auth/token/", {"email": self.user.email, "password": "StrongPass123!"})
        self.assertEqual(response.status_code, 200)
        raw = response.cookies[settings.AUTH_REFRESH_COOKIE_NAME].value
        return client, raw, AccountSession.objects.get(pk=RefreshToken(raw)["sid"])

    def refresh(self, *, raw=None, operation=None, activity=False, client=None):
        client = client or self.client
        if raw is not None:
            client.cookies[settings.AUTH_REFRESH_COOKIE_NAME] = raw
        return client.post("/api/auth/token/refresh/", {
            "operation_id": operation or self.operation, "activity": activity,
        }, format="json")

    def test_lost_response_recovers_exact_tokens_without_renewing_session(self):
        first = self.refresh(activity=True)
        self.assertEqual(first.status_code, 200)
        rotated = first.cookies[settings.AUTH_REFRESH_COOKIE_NAME].value
        self.session.refresh_from_db()
        before = (self.session.last_seen_at, self.session.expires_at, self.session.refresh_jti)
        replay = self.refresh(raw=self.original, activity=True)
        self.assertEqual(replay.status_code, 200)
        self.assertEqual(replay.data, first.data)
        self.assertTrue(replay.cookies[settings.AUTH_REFRESH_COOKIE_NAME].value == rotated)
        self.assertNotIn("refresh", replay.data)
        self.session.refresh_from_db()
        self.assertEqual(before, (self.session.last_seen_at, self.session.expires_at, self.session.refresh_jti))

    def test_received_cookie_without_body_recovers_same_result(self):
        first = self.refresh()
        replay = self.refresh()
        self.assertEqual(replay.status_code, 200)
        self.assertEqual(replay.data, first.data)

    def test_received_cookie_cannot_repeat_operation_after_receipt_loss(self):
        first = self.refresh(activity=True)
        self.assertEqual(first.status_code, 200)
        cache.clear()
        self.assertEqual(self.refresh(activity=True).status_code, 401)
        self.assertEqual(self.refresh(operation=str(uuid4())).status_code, 200)

    def test_operation_binding_never_leaks_into_access_tokens(self):
        self.assertEqual(self.refresh().status_code, 200)
        for data in ({"operation_id": str(uuid4())}, {}):
            response = self.client.post("/api/auth/token/refresh/", data, format="json")
            self.assertEqual(response.status_code, 200)
            self.assertNotIn("refresh_operation", AccessToken(response.data["access"]))

    def test_old_token_is_rejected_without_operation_or_for_another_operation(self):
        self.assertEqual(self.refresh().status_code, 200)
        self.assertEqual(self.refresh(raw=self.original, operation=str(uuid4())).status_code, 401)
        response = self.client.post("/api/auth/token/refresh/", {}, format="json")
        self.assertEqual(response.status_code, 401)
        self.assertNotIn(settings.AUTH_REFRESH_COOKIE_NAME, response.cookies)

    def test_operation_cannot_change_activity_or_device(self):
        self.assertEqual(self.refresh().status_code, 200)
        self.assertEqual(self.refresh(raw=self.original, activity=True).status_code, 401)
        other, _, _ = self.login()
        self.assertEqual(self.refresh(client=other).status_code, 401)
        self.assertEqual(self.refresh(client=other, operation=str(uuid4())).status_code, 200)

    def test_later_rotation_invalidates_previous_receipt(self):
        self.assertEqual(self.refresh().status_code, 200)
        self.assertEqual(self.refresh(operation=str(uuid4())).status_code, 200)
        self.assertEqual(self.refresh(raw=self.original).status_code, 401)

    def test_logout_prevents_recovery(self):
        self.assertEqual(self.refresh().status_code, 200)
        self.assertEqual(self.client.post("/api/auth/logout/", {}).status_code, 200)
        self.assertEqual(self.refresh(raw=self.original).status_code, 401)

    def test_logout_after_lost_response_revokes_rotated_session(self):
        first = self.refresh()
        rotated = first.cookies[settings.AUTH_REFRESH_COOKIE_NAME].value
        self.client.cookies[settings.AUTH_REFRESH_COOKIE_NAME] = self.original
        response = self.client.post("/api/auth/logout/", {"operation_id": self.operation, "activity": False}, format="json")
        self.assertEqual(response.status_code, 200)
        self.session.refresh_from_db()
        self.assertIsNotNone(self.session.revoked_at)
        self.assertEqual(self.refresh(raw=rotated).status_code, 401)

    def test_logout_after_receipt_eviction_revokes_only_current_device(self):
        other, _, other_session = self.login()
        first = self.refresh()
        rotated = first.cookies[settings.AUTH_REFRESH_COOKIE_NAME].value
        cache.clear()
        self.client.cookies[settings.AUTH_REFRESH_COOKIE_NAME] = self.original
        response = self.client.post("/api/auth/logout/", {"operation_id": self.operation}, format="json")
        self.assertEqual(response.status_code, 200)
        self.session.refresh_from_db()
        self.assertIsNotNone(self.session.revoked_at)
        self.assertEqual(self.refresh(raw=rotated).status_code, 401)
        other_session.refresh_from_db()
        self.assertIsNone(other_session.revoked_at)
        self.assertEqual(self.refresh(client=other, operation=str(uuid4())).status_code, 200)

    def test_wrong_operation_cannot_revoke_rotated_session_after_eviction(self):
        self.assertEqual(self.refresh().status_code, 200)
        cache.clear()
        self.client.cookies[settings.AUTH_REFRESH_COOKIE_NAME] = self.original
        self.client.post("/api/auth/logout/", {"operation_id": str(uuid4())}, format="json")
        self.session.refresh_from_db()
        self.assertIsNone(self.session.revoked_at)

    def test_old_operation_cannot_revoke_a_subsequent_rotation(self):
        self.assertEqual(self.refresh().status_code, 200)
        self.assertEqual(self.refresh(operation=str(uuid4())).status_code, 200)
        cache.clear()
        self.client.cookies[settings.AUTH_REFRESH_COOKIE_NAME] = self.original
        self.client.post("/api/auth/logout/", {"operation_id": self.operation}, format="json")
        self.session.refresh_from_db()
        self.assertIsNone(self.session.revoked_at)

    def test_adopted_legacy_session_can_logout_after_receipt_eviction(self):
        legacy = RefreshToken.for_user(self.user)
        legacy["auth_epoch"] = self.user.auth_epoch
        response = self.refresh(raw=str(legacy))
        self.assertEqual(response.status_code, 200)
        adopted = AccountSession.objects.get(pk=RefreshToken(response.cookies[settings.AUTH_REFRESH_COOKIE_NAME].value)["sid"])
        cache.clear()
        self.client.cookies[settings.AUTH_REFRESH_COOKIE_NAME] = str(legacy)
        self.assertEqual(self.client.post("/api/auth/logout/", {"operation_id": self.operation}, format="json").status_code, 200)
        adopted.refresh_from_db()
        self.assertIsNotNone(adopted.revoked_at)

    def test_logout_binding_does_not_survive_rotation_by_an_older_worker(self):
        first = self.refresh()
        serializer = TokenRefreshSerializer(data={"refresh": first.cookies[settings.AUTH_REFRESH_COOKIE_NAME].value})
        serializer.is_valid(raise_exception=True)
        newer = RefreshToken(serializer.validated_data["refresh"])
        AccountSession.objects.filter(pk=self.session.pk).update(refresh_jti=newer["jti"])
        cache.clear()
        self.client.cookies[settings.AUTH_REFRESH_COOKIE_NAME] = self.original
        self.client.post("/api/auth/logout/", {"operation_id": self.operation}, format="json")
        self.session.refresh_from_db()
        self.assertIsNone(self.session.revoked_at)

    def test_expired_parent_cannot_use_durable_logout_binding(self):
        expired = RefreshToken(self.original)
        expired.set_exp(lifetime=timedelta(seconds=-1))
        self.assertEqual(self.refresh().status_code, 200)
        cache.clear()
        self.client.cookies[settings.AUTH_REFRESH_COOKIE_NAME] = str(expired)
        self.client.post("/api/auth/logout/", {"operation_id": self.operation}, format="json")
        self.session.refresh_from_db()
        self.assertIsNone(self.session.revoked_at)

    def test_session_revocation_expiry_and_account_changes_prevent_recovery(self):
        for boundary in ("revoked", "expired", "inactive", "epoch", "idle", "absolute"):
            with self.subTest(boundary=boundary):
                cache.clear()
                self.user.is_active = True
                self.user.save(update_fields=["is_active"])
                client, raw, session = self.login()
                self.assertEqual(self.refresh(client=client).status_code, 200)
                if boundary == "revoked":
                    AccountSession.objects.filter(pk=session.pk).update(revoked_at=timezone.now())
                elif boundary == "expired":
                    AccountSession.objects.filter(pk=session.pk).update(expires_at=timezone.now()-timedelta(seconds=1))
                elif boundary == "inactive":
                    User.objects.filter(pk=self.user.pk).update(is_active=False)
                elif boundary == "epoch":
                    self.user.auth_epoch += 1
                    self.user.save(update_fields=["auth_epoch"])
                elif boundary == "idle":
                    AccountSession.objects.filter(pk=session.pk).update(last_seen_at=timezone.now()-timedelta(days=8))
                else:
                    AccountSession.objects.filter(pk=session.pk).update(created_at=timezone.now()-timedelta(days=31))
                self.assertEqual(self.refresh(client=client, raw=raw).status_code, 401)

    def test_receipt_expiry_is_bounded_and_payload_is_encrypted(self):
        with patch("apps.accounts.refresh_recovery.cache.add", wraps=cache.add) as add:
            first = self.refresh()
        self.assertEqual(first.status_code, 200)
        key, value = add.call_args.args
        self.assertEqual(add.call_args.kwargs["timeout"], RECOVERY_SECONDS)
        self.assertNotIn(self.original, key + value)
        self.assertNotIn(first.data["access"], value)
        self.assertNotIn(first.cookies[settings.AUTH_REFRESH_COOKIE_NAME].value, value)
        cache.delete(key)
        self.assertEqual(self.refresh(raw=self.original).status_code, 401)

    def test_receipt_collision_rolls_back_rotation(self):
        with patch("apps.accounts.refresh_recovery.cache.add", return_value=False):
            self.assertEqual(self.refresh().status_code, 401)
        self.assertEqual(self.refresh(raw=self.original).status_code, 200)

    def test_requires_matching_cookie_and_valid_operation(self):
        response = APIClient().post("/api/auth/token/refresh/", {
            "refresh": self.original, "operation_id": self.operation,
        }, format="json")
        self.assertEqual(response.status_code, 401)
        self.assertEqual(self.refresh(operation="invalid").status_code, 401)

    def test_expired_or_access_credential_cannot_use_receipt(self):
        token = RefreshToken(self.original)
        token.set_exp(lifetime=timedelta(seconds=-1))
        self.assertEqual(self.refresh(raw=str(token)).status_code, 401)
        self.assertEqual(self.refresh(raw=str(token.access_token)).status_code, 401)

    def test_new_mfa_requirement_prevents_recovery(self):
        self.assertEqual(self.refresh().status_code, 200)
        with patch("apps.accounts.mfa.requires_mfa", return_value=True):
            self.assertEqual(self.refresh(raw=self.original).status_code, 401)

    def test_cache_failure_rolls_back_rotation(self):
        with patch("apps.accounts.refresh_recovery.cache.add", side_effect=ConnectionError("cache unavailable")):
            self.assertEqual(self.refresh().status_code, 500)
        self.assertEqual(self.refresh(raw=self.original).status_code, 200)
