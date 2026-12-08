import io
import wave
from unittest.mock import patch

import grpc
from django.test import SimpleTestCase, TestCase, override_settings
from yandex.cloud.ai.stt.v3 import stt_pb2

from apps.ai_core import tests_speech as fixtures
from apps.ai_core.providers import speechkit
from apps.ai_core.providers.base import AIProviderError
from apps.ai_core.providers.elevenlabs_realtime import realtime_ready
from apps.ai_core.speech import transcribe_audio


SPEECHKIT_SETTINGS = {
    "AI_ENABLED": True,
    "VOICE_INPUT_ENABLED": True,
    "VOICE_TRANSCRIPTION_PROVIDER": "speechkit",
    "SPEECHKIT_API_KEY": "synthetic-speechkit-key",
    "SPEECHKIT_PRIVACY_CONFIRMED": True,
}


def result(text, *, event="final"):
    return stt_pb2.StreamingResponse(**{event: stt_pb2.AlternativeUpdate(
        alternatives=[stt_pb2.Alternative(text=text)]
    )})


@override_settings(**SPEECHKIT_SETTINGS)
class SpeechKitTests(SimpleTestCase):
    def test_language_and_audio_stream_contract(self):
        audio = fixtures.audio_bytes()
        with wave.open(io.BytesIO(audio), "rb") as source:
            pcm = source.readframes(source.getnframes())
        for language, codes in (("ru", ["ru-RU"]), ("kk", ["kk-KZ"]), ("auto", ["ru-RU", "kk-KZ"])):
            with self.subTest(language=language):
                frames = list(speechkit._requests(audio, language))
                model = frames[0].session_options.recognition_model
                self.assertEqual(model.language_restriction.language_code, codes)
                self.assertEqual(model.audio_processing_type, stt_pb2.RecognitionModelOptions.FULL_DATA)
                self.assertEqual(model.audio_format.raw_audio.sample_rate_hertz, 16000)
                self.assertEqual(b"".join(frame.chunk.data for frame in frames[1:]), pcm)

    def test_tls_private_metadata_final_segments_and_no_fallback(self):
        with patch.object(speechkit.grpc, "secure_channel") as channel, patch.object(
            speechkit.stt_service_pb2_grpc, "RecognizerStub"
        ) as stub, patch("apps.ai_core.speech.request.urlopen") as http:
            rpc = stub.return_value.RecognizeStreaming
            rpc.return_value = [result("partial", event="partial"), result("Әсел"), result("ертең сағат тоғызға")]
            self.assertEqual(transcribe_audio(fixtures.audio_bytes(), "kk"), {
                "text": "Әсел ертең сағат тоғызға", "duration_seconds": 1.0,
            })
        self.assertEqual(channel.call_args.args[0], "stt.api.ml.yandexcloud.kz:443")
        self.assertEqual(channel.call_args.kwargs["options"], (("grpc.enable_retries", 0),))
        rpc.assert_called_once()
        metadata = dict(rpc.call_args.kwargs["metadata"])
        self.assertEqual(metadata["x-data-logging-enabled"], "false")
        self.assertEqual(metadata["authorization"], "Api-Key synthetic-speechkit-key")
        http.assert_not_called()

    def test_configuration_and_provider_failures(self):
        with patch.object(speechkit.grpc, "secure_channel"), patch.object(
            speechkit.stt_service_pb2_grpc, "RecognizerStub"
        ) as stub, patch(
            "apps.ai_core.speech.request.urlopen"
        ) as http:
            for overrides in ({"SPEECHKIT_PRIVACY_CONFIRMED": False}, {"SPEECHKIT_API_KEY": ""}):
                with self.subTest(overrides=overrides), override_settings(**overrides):
                    with self.assertRaises(AIProviderError) as caught:
                        transcribe_audio(fixtures.audio_bytes())
                    self.assertEqual(caught.exception.code, "not_configured")
            stub.assert_not_called()
            stub.return_value.RecognizeStreaming.return_value = [result("incomplete", event="partial")]
            with self.assertRaises(AIProviderError) as caught:
                transcribe_audio(fixtures.audio_bytes())
            self.assertEqual(caught.exception.code, "no_speech")
            failure = grpc.RpcError()
            failure.code = lambda: grpc.StatusCode.DEADLINE_EXCEEDED
            stub.return_value.RecognizeStreaming.side_effect = failure
            with self.assertRaises(AIProviderError) as caught:
                transcribe_audio(fixtures.audio_bytes())
            self.assertEqual(caught.exception.code, "speech_timeout")
            self.assertTrue(caught.exception.retryable)
            http.assert_not_called()

    @override_settings(
        ELEVENLABS_SCRIBE_ENABLED=True, ELEVENLABS_SCRIBE_REALTIME_ENABLED=True,
        ELEVENLABS_SCRIBE_PRIVACY_CONFIRMED=True, ELEVENLABS_API_KEY="synthetic-elevenlabs-key",
    )
    def test_speechkit_selection_disables_elevenlabs_browser_sessions(self):
        self.assertFalse(realtime_ready())


@override_settings(**SPEECHKIT_SETTINGS)
class SpeechKitAPITests(TestCase):
    setUp = fixtures.SpeechTests.setUp
    post = fixtures.SpeechTests.post

    def test_existing_api_routes_only_an_authorized_upload_to_speechkit(self):
        with patch.object(speechkit.grpc, "secure_channel"), patch.object(
            speechkit.stt_service_pb2_grpc, "RecognizerStub"
        ) as stub:
            stub.return_value.RecognizeStreaming.return_value = [result("Әсел Қасымова")]
            self.api.force_authenticate(self.other_owner)
            self.assertEqual(self.post(format_text="false").status_code, 404)
            stub.assert_not_called()
            self.api.force_authenticate(self.owner)
            response = self.post(format_text="false", language="kk")
            self.assertEqual(response.status_code, 200, response.data)
            self.assertEqual(response.data["text"], "Әсел Қасымова")
            self.assertEqual(response["Cache-Control"], "no-store")
