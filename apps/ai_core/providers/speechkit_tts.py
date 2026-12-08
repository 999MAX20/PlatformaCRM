import base64
import binascii
import io
import json
import logging
import wave
from urllib import error, request
from uuid import uuid4

from django.conf import settings

from apps.ai_core.conversation_copy import conversation_text
from apps.ai_core.providers.base import AIProviderError


URL = "https://tts.api.ml.yandexcloud.kz/tts/v3/utteranceSynthesis"
VOICES = {"ru": "zhanar_ru", "kk": "zhanar"}
PUBLIC_SPEECH_LANGUAGES = {
    conversation_text(key, language): language
    for key in ("greeting", "voice_help")
    for language in VOICES
}
VOICE_ROLE = "friendly"
MAX_TEXT = 250
MAX_WAV = 3_000_000
MAX_RESPONSE = 4_200_000
logger = logging.getLogger(__name__)


class NoRedirect(request.HTTPRedirectHandler):
    def redirect_request(self, req, fp, code, msg, headers, newurl):
        raise AIProviderError(code="provider_rejected", retryable=False)


def configured_for(business_id):
    if not (business_id and business_id > 0 and settings.AI_ENABLED and settings.FORMY_SPEECHKIT_TTS_API_KEY):
        return False
    if settings.FORMY_SPEECHKIT_TTS_ENABLED:
        return True
    return (business_id == settings.FORMY_SPEECHKIT_TTS_BUSINESS_ID
            and (not settings.IS_PRODUCTION_LIKE_ENVIRONMENT or settings.FORMY_SPEECHKIT_TTS_PILOT_ENABLED))


def _open(call):
    return request.build_opener(NoRedirect()).open(call, timeout=15)


def _wav(body):
    try:
        try:
            messages = json.loads(body)
        except json.JSONDecodeError:
            messages = [json.loads(line) for line in body.splitlines() if line.strip()]
        if isinstance(messages, dict):
            messages = [messages]
        audio = bytearray()
        for message in messages:
            if "error" in message:
                raise ValueError
            chunk = message.get("result", message).get("audioChunk", {}).get("data")
            if chunk:
                audio.extend(base64.b64decode(chunk, validate=True))
                if len(audio) > MAX_WAV:
                    raise ValueError
        with wave.open(io.BytesIO(audio), "rb") as wav:
            frames = wav.getnframes()
            if not frames or len(wav.readframes(frames)) != frames * wav.getsampwidth() * wav.getnchannels():
                raise ValueError
    except (ValueError, TypeError, AttributeError, KeyError, EOFError, wave.Error, binascii.Error):
        raise AIProviderError(code="invalid_response", retryable=False) from None
    return bytes(audio)


def synthesize(text, language, *, business_id):
    if not configured_for(business_id):
        raise AIProviderError(code="not_configured", retryable=False)
    if not text.strip() or len(text) > MAX_TEXT or language not in VOICES:
        raise AIProviderError(code="unsupported_speech", retryable=False)
    if settings.FORMY_SPEECHKIT_TTS_ENABLED and PUBLIC_SPEECH_LANGUAGES.get(text) != language:
        raise AIProviderError(code="unsupported_speech", retryable=False)
    client_id = str(uuid4())
    call = request.Request(URL, data=json.dumps({
        "text": text, "hints": [{"voice": VOICES[language]}, {"role": VOICE_ROLE}],
        "outputAudioSpec": {"containerAudio": {"containerAudioType": "WAV"}},
    }, ensure_ascii=False).encode("utf-8"), method="POST", headers={
        "Authorization": f"Api-Key {settings.FORMY_SPEECHKIT_TTS_API_KEY}",
        "Content-Type": "application/json",
        "Accept": "application/json",
        "x-data-logging-enabled": "false",
        "x-client-request-id": client_id,
    })
    try:
        with _open(call) as response:
            body = response.read(MAX_RESPONSE + 1)
            if len(body) > MAX_RESPONSE:
                raise AIProviderError(code="invalid_response", retryable=False)
            audio = _wav(body)
            logger.info("formy.tts.completed", extra={"status_code": response.status,
                "speech_model": f"speechkit-kz/{VOICES[language]}",
                "speech_provider_request_id": response.headers.get("x-request-id")})
            return audio
    except error.HTTPError as exc:
        with exc:
            logger.warning("formy.tts.rejected", extra={"status_code": exc.code,
                "speech_model": f"speechkit-kz/{VOICES[language]}",
                "speech_provider_request_id": exc.headers.get("x-request-id") if exc.headers else None})
        if exc.code in (401, 403):
            raise AIProviderError(code="tts_access_denied", retryable=False) from None
        if exc.code == 429:
            raise AIProviderError(code="rate_limited") from None
        raise AIProviderError(code="provider_rejected", retryable=exc.code >= 500) from None
    except (OSError, TimeoutError):
        raise AIProviderError(code="provider_unavailable") from None
