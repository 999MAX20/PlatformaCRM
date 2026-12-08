import re

from django.conf import settings
from django.http import HttpResponse
from django.shortcuts import get_object_or_404
from rest_framework.exceptions import NotFound
from rest_framework.permissions import IsAuthenticated
from rest_framework.response import Response
from rest_framework.throttling import ScopedRateThrottle
from rest_framework.views import APIView

from apps.ai_core.conversation_access import memory_access_fingerprint, staff_conversation
from apps.ai_core.models import AgentConversation, AgentTurn
from apps.ai_core.providers import speechkit_tts
from apps.ai_core.providers.base import AIProviderError


def speech_language(turn):
    text = turn.response.strip()
    if (turn.conversation.kind != AgentConversation.Kinds.VOICE
            or turn.conversation.is_archived or turn.status != AgentTurn.Statuses.COMPLETED
            or not text or len(text) > speechkit_tts.MAX_TEXT
            or turn.sources_json or turn.references_json
            or turn.plan_json.get("steps") or turn.tool_calls.exists()
            or any(key in turn.context_json for key in
                   ("current_entity", "visit_report", "shift_handoff", "scheduled_inbox", "inbox_attention", "clinic_fact"))):
        return None
    if settings.FORMY_SPEECHKIT_TTS_ENABLED:
        # A free-form reply can repeat sensitive input even without CRM sources.
        return speechkit_tts.PUBLIC_SPEECH_LANGUAGES.get(text)
    cyrillic = re.findall(r"[а-яёәіңғүұқөһ]", text, re.IGNORECASE)
    if not cyrillic or len(cyrillic) < len(re.findall(r"[a-z]", text, re.IGNORECASE)):
        return None
    if re.search(r"[әіңғүұқөһ]", text, re.IGNORECASE):
        return "kk"
    log = turn.request_log if turn.request_log_id else None
    if log and log.business_id == turn.conversation.business_id and log.user_id == turn.conversation.owner_id:
        if log.input_json.get("ai_response_language") == "kk":
            return "kk"
    return "ru"


class FormyTurnSpeechView(APIView):
    permission_classes = [IsAuthenticated]
    throttle_classes = [ScopedRateThrottle]
    throttle_scope = "ai_assistant"

    def finalize_response(self, request, response, *args, **kwargs):
        response = super().finalize_response(request, response, *args, **kwargs)
        response["Cache-Control"] = "private, no-store"
        return response

    def _visible_turn(self, request, conversation_id, turn_id):
        thread = staff_conversation(conversation_id=conversation_id, user=request.user)
        if thread.kind != AgentConversation.Kinds.VOICE or not speechkit_tts.configured_for(thread.business_id):
            raise NotFound()
        turn = get_object_or_404(thread.turns.select_related("request_log"), pk=turn_id)
        if turn.access_fingerprint != memory_access_fingerprint(business=thread.business, agent=thread.agent, user=request.user):
            raise NotFound()
        language = speech_language(turn)
        if language is None:
            raise NotFound()
        return turn, language

    def post(self, request, conversation_id, turn_id):
        turn, language = self._visible_turn(request, conversation_id, turn_id)
        try:
            wav = speechkit_tts.synthesize(turn.response.strip(), language, business_id=turn.conversation.business_id)
        except AIProviderError as exc:
            return Response({"code": exc.code, "retryable": exc.retryable}, status=503)
        current, current_language = self._visible_turn(request, conversation_id, turn_id)
        if current.response != turn.response or current_language != language:
            raise NotFound()
        return HttpResponse(wav, content_type="audio/wav")
