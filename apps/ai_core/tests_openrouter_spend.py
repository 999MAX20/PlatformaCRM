import json
from unittest.mock import MagicMock, patch
from urllib.error import HTTPError, URLError

from django.test import SimpleTestCase, override_settings

from apps.ai_core.prompt_service import build_prompt
from apps.ai_core.providers.base import AIProviderError
from apps.ai_core.providers.openrouter import OpenRouterProvider
from apps.ai_core.speech import transcribe_audio
from apps.ai_core.tests_speech import audio_bytes


def response(payload):
    result = MagicMock()
    result.__enter__.return_value.read.return_value = json.dumps(payload).encode()
    return result


@override_settings(OPENROUTER_API_KEY="unit-test-key", OPENROUTER_BASE_URL="https://openrouter.ai/api/v1",
                   OPENROUTER_MONTHLY_CAP_USD="25", OPENROUTER_REQUIRE_ZDR=True)
class OpenRouterSpendTests(SimpleTestCase):
    budget = {"limit": 20, "limit_remaining": 12.5, "limit_reset": "monthly"}

    def generate(self, prompt="Private request"):
        return OpenRouterProvider().generate_text(prompt, model="unit-test-model", temperature=0.2, timeout_seconds=2)

    @override_settings(OPENROUTER_MONTHLY_CAP_USD="", OPENROUTER_RESERVE_BUDGET=False)
    def test_pilot_requires_no_new_budget_settings(self):
        with patch("urllib.request.urlopen", return_value=response({"choices": [{"message": {"content": "ok"}}]})) as send:
            self.assertEqual(self.generate().output_text, "ok")
        send.assert_called_once()
        self.assertEqual(send.call_args.args[0].get_method(), "POST")

    @override_settings(OPENROUTER_RESERVE_BUDGET=True, VOICE_INPUT_ENABLED=True,
                       VOICE_TRANSCRIPTION_PROVIDER="openrouter")
    def test_shared_reservations_fail_closed_without_verified_config_or_shared_storage(self):
        for value in ("", "NaN", "-1", "0", "1e-80", "0.1"):
            with self.subTest(value=value), override_settings(OPENROUTER_TEXT_RESERVE_USD=value,
                    OPENROUTER_AUDIO_RESERVE_USD=value), patch("urllib.request.urlopen") as send:
                for call in (self.generate, lambda: transcribe_audio(audio_bytes())):
                    with self.assertRaises(AIProviderError) as caught:
                        call()
                    self.assertEqual(caught.exception.code, "budget_unverified")
                    self.assertFalse(caught.exception.retryable)
                send.assert_not_called()
        with override_settings(OPENROUTER_MONTHLY_CAP_USD=""), self.assertRaises(AIProviderError):
            OpenRouterProvider().assert_spend_limit()

    def test_valid_key_precedes_generation_and_preserves_stricter_routing(self):
        result = response({"choices": [{"message": {"content": "Reply"}}]})
        prompt = build_prompt("voice_chat", "Private request")
        prompt.provider_options = {"only": ["approved"], "allow_fallbacks": False}
        with patch("urllib.request.urlopen", side_effect=[response({"data": self.budget}), result, response({"data": self.budget}), result]) as send:
            self.assertEqual(self.generate(prompt).output_text, "Reply")
            self.generate(prompt)
        check, first, fresh, second = [call.args[0] for call in send.call_args_list]
        self.assertIsNone(fresh.data)
        self.assertEqual(check.full_url, "https://openrouter.ai/api/v1/key")
        self.assertEqual(check.get_method(), "GET")
        self.assertIsNone(check.data)
        self.assertEqual(first.get_method(), "POST")
        self.assertEqual(second.full_url, first.full_url)
        self.assertEqual(json.loads(first.data)["provider"], {
            "zdr": True, "data_collection": "deny", "only": ["approved"], "allow_fallbacks": False,
        })

    def test_missing_wrong_or_exhausted_budget_never_sends_generation(self):
        for overrides, code in (
            ({"limit": None}, "budget_unverified"), ({"limit_reset": "daily"}, "budget_unverified"),
            ({"limit": 26}, "budget_unverified"), ({"is_management_key": True}, "budget_unverified"),
            ({"limit_remaining": None}, "budget_unverified"), ({"limit_remaining": 0}, "budget_limited"),
        ):
            with self.subTest(overrides=overrides), patch("urllib.request.urlopen", return_value=response({"data": {**self.budget, **overrides}})) as send:
                with self.assertRaises(AIProviderError) as caught:
                    self.generate()
                self.assertEqual(caught.exception.code, code)
                self.assertFalse(caught.exception.retryable)
                send.assert_called_once()
                self.assertEqual(send.call_args.args[0].get_method(), "GET")

    def test_unreachable_metadata_has_no_payload_or_sensitive_diagnostics(self):
        with patch("urllib.request.urlopen", side_effect=URLError("unit-test-key")) as send:
            with self.assertRaises(AIProviderError) as caught:
                self.generate()
        self.assertEqual(caught.exception.code, "budget_unverified")
        self.assertNotIn("unit-test-key", str(caught.exception))
        send.assert_called_once()

    def test_provider_credit_rejection_is_terminal_even_after_positive_check(self):
        rejected = HTTPError("https://openrouter.ai/api/v1/chat/completions", 402, "credits", {}, None)
        with patch("urllib.request.urlopen", side_effect=[response({"data": self.budget}), rejected]):
            with self.assertRaises(AIProviderError) as caught:
                self.generate()
        self.assertEqual(caught.exception.code, "budget_limited")
        self.assertFalse(caught.exception.retryable)

    def test_revoked_policy_and_overlapping_attempt_do_not_reuse_the_meter(self):
        reply = response({"choices": [{"message": {"content": "ok"}}]})
        ok = response({"data": self.budget})
        for invalid in ({"limit_reset": "daily"}, {"limit_remaining": 0}, {"limit": 30}):
            bad = response({"data": {**self.budget, **invalid}})
            with patch("urllib.request.urlopen", side_effect=[ok, reply, bad, ok, reply]) as send:
                self.generate()
                with self.assertRaises(AIProviderError):
                    self.generate()
                self.generate()
                self.assertEqual([c.args[0].get_method() for c in send.call_args_list], ["GET", "POST", "GET", "GET", "POST"])
        with patch("urllib.request.urlopen", return_value=ok) as send, OpenRouterProvider().dispatch(5):
            with self.assertRaises(AIProviderError):
                self.generate()
            send.assert_called_once()

    @override_settings(VOICE_INPUT_ENABLED=True, VOICE_TRANSCRIPTION_PROVIDER="openrouter")
    def test_audio_uses_same_limit_before_sending_binary(self):
        with patch("urllib.request.urlopen", return_value=response({"data": {**self.budget, "limit_remaining": 0}})) as send:
            with self.assertRaises(AIProviderError) as caught:
                transcribe_audio(audio_bytes())
        self.assertEqual(caught.exception.code, "budget_limited")
        send.assert_called_once()
        self.assertIsNone(send.call_args.args[0].data)
