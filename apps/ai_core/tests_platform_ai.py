from types import SimpleNamespace
from unittest.mock import patch

import pyotp
from django.test import TestCase
from django.utils import timezone
from rest_framework.test import APIClient

from apps.accounts.mfa import issue_step_up_token
from apps.accounts.models import MfaDevice, User
from apps.ai_core.agent_runtime import VOICE_RUNTIME, bind_agent
from apps.ai_core.ai_client import AIClientError, AIClientResult
from apps.ai_core.communication_policy import FIELDS, apply_formal_address
from apps.ai_core.model_call_monitor import mark_invalid_result
from apps.ai_core.models import AICommunicationPolicy, AIModelCall, AIRequestLog
from apps.ai_core.services import run_ai_request
from apps.bots.customer_facts import PRICE_NEXT_STEP, with_price_next_step
from apps.businesses.models import Business
from apps.core.models import AuditLog
from apps.integrations.credential_encryption import encrypt_credential_value


class PlatformAITests(TestCase):
    def setUp(self):
        self.owner = User.objects.create_user(email="clinic@example.com", username="clinic-ai")
        self.business = Business.objects.create(owner=self.owner, name="Clinic", slug="platform-ai-clinic")
        self.admin = User.objects.create_user(email="ops@example.com", username="platform-ai", role="platform_admin")
        self.api = APIClient()
        self.api.force_authenticate(self.admin)
        self.rules = "/api/platform/ai/rules/"
        self.calls = "/api/platform/ai/calls/"

    def test_platform_rules_require_mfa_and_revision_and_audit_changes(self):
        snapshot = self.api.get(self.rules).data
        self.assertTrue(snapshot["formal_russian"])
        payload = {key: snapshot[key] for key in (*FIELDS, "revision")}
        payload["formal_russian"] = False
        denied = self.api.patch(self.rules, payload, format="json")
        self.assertEqual(denied.status_code, 401)
        self.assertEqual(denied.data["code"], "mfa_step_up_required")
        secret = pyotp.random_base32()
        MfaDevice.objects.create(user=self.admin, encrypted_secret=encrypt_credential_value(secret), confirmed_at=timezone.now())
        token = issue_step_up_token(self.admin, pyotp.TOTP(secret).now())
        headers = {"HTTP_X_ZANI_MFA_STEP_UP": token}
        self.assertEqual(self.api.patch(self.rules, {**payload, "enable_external_data": True}, format="json", **headers).status_code, 400)
        response = self.api.patch(self.rules, payload, format="json", **headers)
        self.assertEqual(response.status_code, 200, response.data)
        self.assertEqual(response.data["revision"], 2)
        self.assertEqual(response.data["history"][0]["changes"], {"formal_russian": False})
        self.assertEqual(AuditLog.objects.get(entity_type="AICommunicationPolicy").actor_id, self.admin.pk)
        self.assertEqual(apply_formal_address("вам удобно?"), "вам удобно?")
        self.assertEqual(self.api.patch(self.rules, payload, format="json", **headers).status_code, 409)

    def test_merchant_and_platform_manager_cannot_read_or_publish(self):
        manager = User.objects.create_user(email="support@example.com", username="support-ai", role="platform_manager")
        for user in (self.owner, manager):
            self.api.force_authenticate(user)
            self.assertEqual(self.api.get(self.rules).status_code, 403)
            self.assertEqual(self.api.get(self.calls).status_code, 403)
            self.assertEqual(self.api.patch(self.rules, {}, format="json").status_code, 403)

    def test_rules_enter_formy_prompt_and_metadata_records_failure_without_content(self):
        args = dict(business=self.business, user=self.owner, prompt_type="voice_chat", user_input="DO_NOT_LOG_MESSAGE",
                    response_language="ru")
        ok = AIClientResult("DO_NOT_LOG_RESPONSE", "test/model", tokens_used=17, provider="openrouter", provider_state="live")
        with bind_agent(VOICE_RUNTIME), patch("apps.ai_core.services.generate_text", return_value=ok) as generate:
            _, log = run_ai_request(**args)
        system = generate.call_args.args[0].messages[0]["content"]
        self.assertIn("capitalized Russian Вы", system)
        self.assertIn("assistant to a colleague", system)
        with patch("apps.ai_core.services.generate_text", side_effect=AIClientError("DO_NOT_LOG_ERROR", code="provider_timeout")):
            with self.assertRaises(AIClientError):
                run_ai_request(business=self.business, source=AIRequestLog.Sources.BOT,
                               prompt_type="conversation_qualification", user_input="DO_NOT_LOG_MESSAGE")
        mark_invalid_result(log)
        response = self.api.get(self.calls, {"outcome": "failed", "surface": "formy", "business": self.business.pk})
        self.assertEqual(response.status_code, 200)
        self.assertEqual(response.data["summary"]["tokens"], 17)
        self.assertEqual(response.data["count"], 1)
        self.assertEqual(response.data["results"][0]["error_code"], "invalid_response")
        self.assertEqual(response.data["results"][0]["policy_revision"], 1)
        self.assertNotContains(response, "DO_NOT_LOG")
        failure = AIModelCall.objects.get(surface="inbox")
        self.assertEqual(failure.error_code, "provider_timeout")
        self.assertIsNone(failure.request_log_id)
        self.assertIn("no-store", response["Cache-Control"])
        self.assertEqual(self.api.get(self.calls, {"days": 500}).status_code, 400)

    def test_price_next_step_is_optional_and_never_repeats_in_available_history(self):
        self.assertEqual(apply_formal_address("могу вам помочь, ваш код `вам` или «вы»"),
                         "могу Вам помочь, Ваш код `вам` или «вы»")
        AICommunicationPolicy.objects.create(inbox_price_next_step=True)
        config = SimpleNamespace(mode="customer_actions", create_appointment=True, max_auto_reply_chars=200)
        conversation = SimpleNamespace(pk=None, bot=SimpleNamespace(settings_json={}))
        args = dict(conversation=conversation, config=config, messages=[], language="ru")
        price = "Консультация — от 10 000 тенге."
        first = with_price_next_step(price, **args)
        self.assertEqual(first, f"{price} {PRICE_NEXT_STEP['ru']}")
        args["messages"] = [{"direction": "outbound", "text": first}]
        self.assertEqual(with_price_next_step(price, **args), price)
        args["messages"] = []
        config.create_appointment = False
        self.assertEqual(with_price_next_step(price, **args), price)
