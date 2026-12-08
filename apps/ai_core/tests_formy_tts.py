import base64
import io
import json
import wave
from unittest.mock import patch
from urllib.error import HTTPError

from django.core.cache import cache
from django.test import TestCase, override_settings

from apps.ai_core import tests as fixtures
from apps.ai_core.conversation_access import memory_access_fingerprint
from apps.ai_core.conversation_copy import conversation_text
from apps.ai_core.models import AgentConversation, AgentTurn
from apps.ai_core.providers import speechkit_tts
from apps.ai_core.providers.base import AIProviderError


def fixture_wav():
    stream = io.BytesIO()
    with wave.open(stream, "wb") as audio:
        audio.setparams((1, 2, 16000, 0, "NONE", "not compressed"))
        audio.writeframes(b"\x30\x00" * 1600)
    return stream.getvalue()


@override_settings(AI_ENABLED=True, IS_PRODUCTION_LIKE_ENVIRONMENT=False, FORMY_SPEECHKIT_TTS_API_KEY="test-tts-key")
class FormyTtsTests(TestCase):
    def setUp(self):
        cache.clear()
        fixtures.AICoreFoundationTests.setUp(self)
        config = override_settings(FORMY_SPEECHKIT_TTS_BUSINESS_ID=self.business.pk)
        config.enable()
        self.addCleanup(config.disable)
        self.thread = AgentConversation.objects.create(business=self.business, owner=self.owner, kind="voice")
        self.turn = AgentTurn.objects.create(conversation=self.thread, sequence=1, idempotency_key="tts",
            request_hash="fixture", message="Учебная фраза", response="Здравствуйте! Я Форми.", status="completed",
            access_fingerprint=memory_access_fingerprint(business=self.business, agent=None, user=self.owner))
        self.endpoint = f"/api/ai/conversations/{self.thread.pk}/turns/{self.turn.pk}/speech/"
        self.api.force_authenticate(self.owner)

    def test_only_saved_eligible_text_is_sent_and_audio_is_private(self):
        with patch("apps.ai_core.providers.speechkit_tts.synthesize", return_value=fixture_wav()) as synthesize:
            response = self.api.post(self.endpoint, {"text": "Ignored", "voice": "ignored"}, format="json")
            self.assertEqual(response.status_code, 200)
            self.assertEqual(response.content, fixture_wav())
            self.assertEqual(response["Content-Type"], "audio/wav")
            self.assertEqual(response["Cache-Control"], "private, no-store")
            synthesize.assert_called_once_with(self.turn.response, "ru", business_id=self.business.pk)

    def test_no_provider_for_other_user_outside_pilot_or_ineligible_turn(self):
        with patch("apps.ai_core.providers.speechkit_tts.synthesize") as synthesize:
            self.api.force_authenticate(self.other_owner)
            self.assertEqual(self.api.post(self.endpoint).status_code, 404)
            self.api.force_authenticate(self.owner)
            with override_settings(FORMY_SPEECHKIT_TTS_BUSINESS_ID=self.business.pk + 100):
                self.assertEqual(self.api.post(self.endpoint).status_code, 404)
            with override_settings(IS_PRODUCTION_LIKE_ENVIRONMENT=True):
                self.assertEqual(self.api.post(self.endpoint).status_code, 404)
            for patch_values in ({"response": "а" * 251}, {"status": "awaiting_confirmation"},
                                 {"references_json": [{"entity": "clients", "id": 1}]},
                                 {"context_json": {"current_entity": {"entity": "appointments", "id": 1}}},
                                 {"access_fingerprint": "revoked"}):
                with self.subTest(values=patch_values):
                    AgentTurn.objects.filter(pk=self.turn.pk).update(**patch_values)
                    self.assertEqual(self.api.post(self.endpoint).status_code, 404)
                    self.turn.save()
            synthesize.assert_not_called()

    def test_kazakh_dispatch_and_permissions_rechecked_after_provider(self):
        self.turn.response = "Сәлеметсіз бе! Мен Формимін."
        self.turn.save(update_fields=["response"])

        def finish(*args, **kwargs):
            AgentTurn.objects.filter(pk=self.turn.pk).update(access_fingerprint="revoked")
            return fixture_wav()

        with patch("apps.ai_core.providers.speechkit_tts.synthesize", side_effect=finish) as synthesize:
            self.assertEqual(self.api.post(self.endpoint).status_code, 404)
            synthesize.assert_called_once_with(self.turn.response, "kk", business_id=self.business.pk)

    def test_provider_contract_and_incomplete_audio(self):
        with patch.object(speechkit_tts, "_open") as open_provider:
            for language, voice in (("ru", "zhanar_ru"), ("kk", "zhanar")):
                with self.subTest(language=language):
                    payload = fixture_wav()
                    body = b"\n".join(json.dumps({"result": {"audioChunk": {
                        "data": base64.b64encode(chunk).decode("ascii")}}}).encode()
                        for chunk in (payload[:90], payload[90:]))
                    response = open_provider.return_value.__enter__.return_value
                    response.read.return_value = body
                    response.status = 200
                    self.assertEqual(speechkit_tts.synthesize("Учебный текст", language, business_id=self.business.pk), payload)
                    call = open_provider.call_args.args[0]
                    self.assertEqual(json.loads(call.data)["hints"], [{"voice": voice}, {"role": "friendly"}])
                    self.assertEqual(call.get_header("X-data-logging-enabled"), "false")
        with self.assertRaises(AIProviderError) as failure:
            speechkit_tts._wav(b'{"result":{"audioChunk":{"data":"ZHVtbXk="}}}')
        self.assertEqual(failure.exception.code, "invalid_response")
        direct = {"audioChunk": {"data": base64.b64encode(fixture_wav()).decode("ascii")}}
        self.assertEqual(speechkit_tts._wav(json.dumps(direct).encode()), fixture_wav())

    def test_access_error_is_sanitized_and_not_retried(self):
        refusal = HTTPError(speechkit_tts.URL, 403, "denied", {}, io.BytesIO(b"raw provider detail"))
        with patch.object(speechkit_tts, "_open", side_effect=refusal) as open_provider:
            response = self.api.post(self.endpoint)
        self.assertEqual(response.status_code, 503)
        self.assertEqual(response.data, {"code": "tts_access_denied", "retryable": False})
        open_provider.assert_called_once()

    @override_settings(IS_PRODUCTION_LIKE_ENVIRONMENT=True, FORMY_SPEECHKIT_TTS_ENABLED=True,
                       FORMY_SPEECHKIT_TTS_PILOT_ENABLED=False, VOICE_INPUT_ENABLED=True,
                       AI_QUEUE_LIVE_REQUESTS=False)
    def test_global_mode_plays_public_reply_in_each_business_and_preserves_tenant_scope(self):
        with patch.object(speechkit_tts, "_open") as open_provider, patch("apps.ai_core.conversation_preparation.route_turn") as route:
            provider_response = open_provider.return_value.__enter__.return_value
            provider_response.status = 200
            provider_response.read.return_value = json.dumps({"audioChunk": {
                "data": base64.b64encode(fixture_wav()).decode(),
            }}).encode()
            for business, owner, prompt, key in (
                    (self.business, self.owner, "Здравствуйте!", "greeting"),
                    (self.other_business, self.other_owner, "Что ты умеешь?", "voice_help")):
                with self.subTest(business=business.pk):
                    self.api.force_authenticate(owner)
                    status = self.api.get("/api/ai/speech/", {"business": business.pk})
                    self.assertEqual(status.status_code, 200, status.data)
                    self.assertTrue(status.data["synthesis_ready"])
                    thread = AgentConversation.objects.create(business=business, owner=owner, kind="voice")
                    turns = f"/api/ai/conversations/{thread.pk}/turns/"
                    created = self.api.post(turns, {"message": prompt, "idempotency_key": "public-voice"}, format="json")
                    self.assertEqual(created.status_code, 200, created.data)
                    self.assertEqual(created.data["speech_language"], "ru")
                    audio = self.api.post(f"{turns}{created.data['id']}/speech/")
                    self.assertEqual(audio.status_code, 200)
                    self.assertEqual(audio.content, fixture_wav())
                    self.assertEqual(json.loads(open_provider.call_args.args[0].data)["text"], conversation_text(key))
            self.assertEqual(self.api.post(self.endpoint).status_code, 404)
            self.assertEqual(self.api.get("/api/ai/speech/", {"business": self.business.pk}).status_code, 404)
            self.assertEqual(open_provider.call_count, 2)
            route.assert_not_called()

    @override_settings(IS_PRODUCTION_LIKE_ENVIRONMENT=True, FORMY_SPEECHKIT_TTS_ENABLED=True)
    def test_global_mode_never_sends_freeform_or_crm_linked_text(self):
        protected_text = "Пациент сообщил о диагнозе."
        with patch.object(speechkit_tts, "_open") as open_provider:
            self.turn.response = protected_text
            self.turn.save(update_fields=["response"])
            self.assertEqual(self.api.post(self.endpoint).status_code, 404)
            with self.assertRaises(AIProviderError) as failure:
                speechkit_tts.synthesize(protected_text, "ru", business_id=self.business.pk)
            self.assertEqual(failure.exception.code, "unsupported_speech")
            self.turn.response = conversation_text("greeting", "kk")
            self.turn.context_json = {"current_entity": {"entity": "appointments", "id": 1}}
            self.turn.save(update_fields=["response", "context_json"])
            self.assertEqual(self.api.post(self.endpoint).status_code, 404)
            open_provider.assert_not_called()

    @override_settings(FORMY_SPEECHKIT_TTS_ENABLED=True)
    def test_global_mode_still_requires_key_ai_and_a_business(self):
        self.assertFalse(speechkit_tts.configured_for(0))
        with override_settings(FORMY_SPEECHKIT_TTS_API_KEY=""):
            self.assertFalse(speechkit_tts.configured_for(self.business.pk))
        with override_settings(AI_ENABLED=False):
            self.assertFalse(speechkit_tts.configured_for(self.other_business.pk))
