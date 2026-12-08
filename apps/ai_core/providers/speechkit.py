import io
import wave
from uuid import uuid4

import grpc
from django.conf import settings
from yandex.cloud.ai.stt.v3 import stt_pb2, stt_service_pb2_grpc

from apps.ai_core.providers.base import AIProviderError


ENDPOINT = "stt.api.ml.yandexcloud.kz:443"
MODEL = "general"
DIAGNOSTIC_MODEL_ID = "speechkit-kz/general"
_LANGUAGES = {"ru": ["ru-RU"], "kk": ["kk-KZ"], "auto": ["ru-RU", "kk-KZ"]}
_CLINICAL_LANGUAGES = {**_LANGUAGES, "auto": ["ru-RU", "kk-KZ", "en-US"]}
_CHUNK_BYTES = 4096
_RPC_ERRORS = {
    grpc.StatusCode.DEADLINE_EXCEEDED: ("speech_timeout", True),
    grpc.StatusCode.RESOURCE_EXHAUSTED: ("rate_limited", True),
    grpc.StatusCode.UNAVAILABLE: ("provider_unavailable", True),
    grpc.StatusCode.INTERNAL: ("provider_unavailable", True),
}


def is_configured():
    return bool(settings.SPEECHKIT_API_KEY and settings.SPEECHKIT_PRIVACY_CONFIRMED)


def _requests(content, language, *, languages=_LANGUAGES, normalize_numbers=False):
    normalization = stt_pb2.TextNormalizationOptions(
        text_normalization=(
            stt_pb2.TextNormalizationOptions.TEXT_NORMALIZATION_ENABLED if normalize_numbers
            else stt_pb2.TextNormalizationOptions.TEXT_NORMALIZATION_DISABLED
        ),
    )
    if normalize_numbers:
        normalization.phone_formatting_mode = stt_pb2.TextNormalizationOptions.PHONE_FORMATTING_MODE_DISABLED
    yield stt_pb2.StreamingRequest(session_options=stt_pb2.StreamingOptions(
        recognition_model=stt_pb2.RecognitionModelOptions(
            model=MODEL,
            audio_format=stt_pb2.AudioFormatOptions(raw_audio=stt_pb2.RawAudio(
                audio_encoding=stt_pb2.RawAudio.LINEAR16_PCM,
                sample_rate_hertz=16000,
                audio_channel_count=1,
            )),
            text_normalization=normalization,
            language_restriction=stt_pb2.LanguageRestrictionOptions(
                restriction_type=stt_pb2.LanguageRestrictionOptions.WHITELIST,
                language_code=languages[language],
            ),
            audio_processing_type=stt_pb2.RecognitionModelOptions.FULL_DATA,
        ),
    ))
    with wave.open(io.BytesIO(content), "rb") as audio:
        while chunk := audio.readframes(_CHUNK_BYTES // 2):
            yield stt_pb2.StreamingRequest(chunk=stt_pb2.AudioChunk(data=chunk))


def recognize(content, language):
    if not is_configured():
        raise AIProviderError(code="not_configured", retryable=False)
    return _recognize(_requests(content, language), settings.SPEECHKIT_API_KEY)


def recognize_clinical(content, language, *, normalize_numbers):
    key = settings.MEDICAL_SPEECHKIT_API_KEY
    if not key:
        raise AIProviderError(code="not_configured", retryable=False)
    frames = _requests(content, language, languages=_CLINICAL_LANGUAGES, normalize_numbers=normalize_numbers)
    return _recognize(frames, key, normalize_numbers=normalize_numbers)


def _final_text(responses, *, normalize_numbers):
    segments = []
    positions = {}
    length = 0
    for response in responses:
        if response.HasField("final") and response.final.alternatives:
            segment = response.final.alternatives[0].text.strip()
            if not segment:
                continue
            if normalize_numbers and response.HasField("audio_cursors"):
                positions[response.audio_cursors.final_index] = len(segments)
            length += len(segment) + bool(segments)
            segments.append(segment)
        elif normalize_numbers and response.HasField("final_refinement"):
            refinement = response.final_refinement
            position = positions.get(refinement.final_index)
            if position is None or not refinement.normalized_text.alternatives:
                continue
            segment = refinement.normalized_text.alternatives[0].text.strip()
            if not segment:
                continue
            length += len(segment) - len(segments[position])
            segments[position] = segment
        if length > 4000:
            raise AIProviderError(code="invalid_response", retryable=False)
    return " ".join(segments)


def _recognize(frames, api_key, *, normalize_numbers=False):
    metadata = (
        ("authorization", f"Api-Key {api_key}"),
        ("x-data-logging-enabled", "false"),
        ("x-client-request-id", str(uuid4())),
    )
    try:
        with grpc.secure_channel(ENDPOINT, grpc.ssl_channel_credentials(),
                                 options=(("grpc.enable_retries", 0),)) as channel:
            responses = stt_service_pb2_grpc.RecognizerStub(channel).RecognizeStreaming(
                frames, metadata=metadata, timeout=settings.VOICE_HTTP_TIMEOUT_SECONDS,
            )
            return {"text": _final_text(responses, normalize_numbers=normalize_numbers)}
    except grpc.RpcError as exc:
        code, retryable = _RPC_ERRORS.get(exc.code(), ("provider_rejected", False))
        raise AIProviderError(code=code, retryable=retryable) from None
