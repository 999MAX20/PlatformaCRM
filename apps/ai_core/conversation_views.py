"""Owner-scoped employee conversations; source-aware history and exact actions."""
from datetime import date

from django.utils import timezone
from rest_framework import serializers
from rest_framework.exceptions import PermissionDenied
from rest_framework.response import Response
from rest_framework.throttling import ScopedRateThrottle
from rest_framework.views import APIView

from apps.ai_core.conversation_access import create_staff_conversation, create_voice_conversation, voice_access, memory_access_fingerprint, references_visible, staff_conversation, staff_conversations
from apps.ai_core.models import AgentConversation
from apps.ai_core.conversation_actions import confirm_turn
from apps.ai_core.agent_runtime import bind_thread
from apps.ai_core.conversation_review import action_reviews
from apps.ai_core.conversation_state import OPEN, cancel_turn, dispatch_conversation_job, locked_conversation, recover_interrupted, reset_memory, retry_turn, start_turn, stop_turn
from apps.ai_core.serializers import AIToolCallLogSerializer
from apps.ai_core.tool_registry import tool_call_fingerprint
from apps.businesses.models import Business
from apps.core.domain_errors import ModuleDisabled


class ConversationScopeSerializer(serializers.Serializer):
    business = serializers.PrimaryKeyRelatedField(queryset=Business.objects.all())
    agent = serializers.IntegerField(min_value=1, required=False)
    kind = serializers.ChoiceField(choices=["staff", "voice"], default="staff")
    archived = serializers.BooleanField(default=False)
    mode = serializers.ChoiceField(choices=["work", "analytics"], default="work")

    def validate(self, values):
        if values["kind"] == "voice":
            if "agent" in values or values["mode"] != "work":
                raise serializers.ValidationError("Voice does not use an agent or agent mode.")
        elif "agent" not in values:
            raise serializers.ValidationError({"agent": "This field is required."})
        return values


class PeriodSerializer(serializers.Serializer):
    start = serializers.DateField()
    end = serializers.DateField()

    def validate(self, values):
        if values["start"] > values["end"] or (values["end"] - values["start"]).days > 3660:
            raise serializers.ValidationError("Select an ordered period of at most ten years.")
        return values


class VoiceReferenceSerializer(serializers.Serializer):
    entity = serializers.ChoiceField(choices=["clients", "tasks", "appointments", "leads"])
    id = serializers.IntegerField(min_value=1)


class ClarificationChoiceSerializer(serializers.Serializer):
    turn = serializers.IntegerField(min_value=1)
    option = serializers.IntegerField(min_value=0, max_value=4)


class TurnSerializer(serializers.Serializer):
    message = serializers.CharField(max_length=4000, allow_blank=False)
    idempotency_key = serializers.CharField(max_length=128)
    mode = serializers.ChoiceField(choices=["work", "analytics"], default="work")
    period = PeriodSerializer(required=False)
    origin = serializers.ChoiceField(choices=["text", "voice"], default="text")
    current_entity = VoiceReferenceSerializer(required=False)
    current_branch = serializers.IntegerField(min_value=1, required=False)
    execution = serializers.ChoiceField(choices=["review", "direct"], default="review")
    clarification_choice = ClarificationChoiceSerializer(required=False)


class HistoryPageSerializer(serializers.Serializer):
    before = serializers.IntegerField(min_value=1, required=False)
    limit = serializers.IntegerField(min_value=1, max_value=50, default=30)
    schedule_turn = serializers.IntegerField(min_value=1, required=False)
    schedule_offset = serializers.IntegerField(min_value=0, default=0)


class ConversationPageSerializer(serializers.Serializer):
    offset = serializers.IntegerField(min_value=0, default=0)


class ConfirmedActionSerializer(serializers.Serializer):
    id = serializers.IntegerField(min_value=1)
    fingerprint = serializers.RegexField(r"^[0-9a-f]{64}$")


class ConfirmTurnSerializer(serializers.Serializer):
    actions = ConfirmedActionSerializer(many=True, allow_empty=False, max_length=6)
    expected_revision = serializers.IntegerField(min_value=1)


class RetryTurnSerializer(serializers.Serializer):
    idempotency_key = serializers.CharField(max_length=128)


def turn_payload(turn, user, *, fingerprint=None, page_checks=None, schedule_offset=0):
    from apps.ai_core.formy_tts import speech_language
    from apps.ai_core.providers.speechkit_tts import configured_for

    thread = turn.conversation
    fingerprint = fingerprint or memory_access_fingerprint(business=thread.business, agent=thread.agent, user=user)
    visible = turn.access_fingerprint == fingerprint and references_visible(thread=thread, user=user, references=turn.references_json)
    from apps.ai_core.voice_visit_report import can_read_report
    report = turn.context_json.get("visit_report") if visible else None
    if report is not None:
        with bind_thread(thread):
            visible = can_read_report(turn, user, report)
    clinic_fact = turn.context_json.get("clinic_fact") if visible else None
    if clinic_fact is not None:
        from apps.ai_core.voice_clinic_facts import can_read_clinic_fact
        with bind_thread(thread):
            visible = can_read_clinic_fact(turn, user, clinic_fact)
    response, sources = turn.response, turn.sources_json
    if visible and (price := turn.context_json.get("service_price")):
        from apps.ai_core.formy_prices import price_visible
        try:
            with bind_thread(thread):
                visible = price_visible(thread, user, price)
        except (PermissionDenied, ModuleDisabled):
            visible = False
    schedule = None
    if visible and turn.context_json.get("schedule"):
        from apps.ai_core.schedule_answer import COPY, schedule_page
        sources = []
        try:
            with bind_thread(thread):
                schedule = schedule_page(turn, user, schedule_offset)
            if schedule.get("changed"):
                language = getattr(getattr(user, "preferences", None), "language", "ru")
                response = COPY["changed"][{"kk": 1, "en": 2}.get(language, 0)]
        except (PermissionDenied, ModuleDisabled):
            visible = False
    scheduled_day = turn.context_json.get("scheduled_inbox") if thread.kind == AgentConversation.Kinds.VOICE else None
    if scheduled_day:
        from apps.ai_core.formy_inbox_schedule import assert_inbox_schedule_access
        from apps.ai_core.voice_inbox_attention import prepare_inbox_morning
        try:
            assert_inbox_schedule_access(thread.business, user)
            with bind_thread(thread):
                brief = prepare_inbox_morning(thread.business, user, getattr(getattr(user, "preferences", None), "language", "ru"),
                                              date.fromisoformat(scheduled_day))
            response, sources = brief["response"], brief["sources"]
            visible = True
        except (ValueError, PermissionDenied, ModuleDisabled):
            visible = False
    inbox_attention = turn.context_json.get("inbox_attention") if visible else None
    if inbox_attention:
        from apps.ai_core.voice_inbox_attention import inbox_attention_visible, localize_saved_inbox_copy
        with bind_thread(thread):
            # Reuse only within this response, for one actor and the exact same proof.
            key = ("inbox", str(inbox_attention))
            if page_checks is None:
                visible = inbox_attention_visible(thread, user, inbox_attention)
            else:
                if key not in page_checks:
                    page_checks[key] = inbox_attention_visible(thread, user, inbox_attention)
                visible = page_checks[key]
        if visible:
            response, sources = localize_saved_inbox_copy(response, sources)
    if visible and (inbox_attention or scheduled_day):
        from apps.ai_core.voice_inbox_attention import label_dialogues
        try:
            with bind_thread(thread):
                sources = label_dialogues(thread, user, sources, page_checks)
        except (ModuleDisabled, PermissionDenied):
            visible = False
    handoff_proof = turn.context_json.get("shift_handoff") if visible else None
    handoff = None
    if handoff_proof:
        from apps.ai_core.voice_shift_handoff import visible_shift_handoff
        with bind_thread(thread):
            handoff = visible_shift_handoff(thread, user, handoff_proof)
        visible = handoff is not None
    callback_proof = turn.context_json.get("callback_workflow") if visible else None
    callback = None
    if callback_proof:
        from apps.ai_core.voice_callback import callback_receipt_visible, visible_callback
        with bind_thread(thread):
            callback = visible_callback(thread, user, callback_proof)
            visible = callback is not None or callback_receipt_visible(thread, user, turn)
    current_ids = {step.get("tool_call_id") for step in turn.plan_json.get("steps", [])}
    clarification = None
    if visible and thread.kind == AgentConversation.Kinds.VOICE:
        from apps.ai_core.formy_action_draft import public_clarification
        with bind_thread(thread):
            clarification = public_clarification(thread, user, turn.context_json.get("formy_clarification"),
                actionable=turn.status == "clarifying")
        if clarification:
            response = clarification["question"]
    actions = []
    if visible:
        logs = [log for log in sorted(turn.tool_calls.all(), key=lambda row: row.pk) if log.pk in current_ids or log.status == "executed"]
        with bind_thread(thread):
            reviews = action_reviews(logs, business=thread.business, user=user)
        for log in logs:
            actions.append({**AIToolCallLogSerializer(log).data, "fingerprint": tool_call_fingerprint(log), "review": reviews[log.pk]})
    return {"id": turn.pk, "sequence": turn.sequence, "status": turn.status, "mode": turn.mode,
            "message": turn.message if visible else "", "response": response if visible else "",
            "presentation": "schedule" if schedule else "visit_report" if visible and report is not None else None,
            "schedule": schedule,
            "visit_report": report if visible else None,
            "shift_handoff": handoff,
            "callback_workflow": callback,
            "clarification": clarification,
            "speech_language": speech_language(turn) if visible and not schedule and configured_for(thread.business_id) else None,
            "redacted": not visible, "sources": sources if visible else [], "actions": actions,
            "error_code": turn.error_code, "provider_state": turn.context_json.get("provider_state", ""),
            "completed_steps": sum(bool(step.get("completed")) for step in turn.plan_json.get("steps", [])) if visible else 0,
            "total_steps": len(turn.plan_json.get("steps", [])) if visible else 0,
            "created_at": turn.created_at, "updated_at": turn.updated_at,
            "completed_at": turn.completed_at if visible else None}


def thread_payload(thread, user, *, fingerprint=None):
    last = thread.turns.order_by("-sequence").first()
    title_turn = thread.turns.order_by("sequence").first()
    fingerprint = fingerprint or memory_access_fingerprint(business=thread.business, agent=thread.agent, user=user)
    visible = title_turn is None or (title_turn.access_fingerprint == fingerprint and references_visible(thread=thread, user=user, references=title_turn.references_json))
    title = thread.title if visible else ""
    if visible and title_turn and title_turn.context_json.get("scheduled_inbox"):
        from apps.ai_core.voice_inbox_attention import localize_saved_inbox_copy
        title, _ = localize_saved_inbox_copy(title, [])
    return {"id": str(thread.pk), "business": thread.business_id, "agent": thread.agent_id, "kind": thread.kind,
            "title": title, "is_archived": thread.is_archived,
            "revision": thread.revision, "memory_enabled": thread.agent.settings_json.get("memory_enabled", True) if thread.agent else True,
            "memory_epoch": thread.memory_epoch, "status": last.status if last else "empty", "updated_at": thread.updated_at}


class AgentConversationListView(APIView):
    def get(self, request):
        serializer = ConversationScopeSerializer(data=request.query_params)
        serializer.is_valid(raise_exception=True)
        values = serializer.validated_data
        page = ConversationPageSerializer(data=request.query_params)
        page.is_valid(raise_exception=True)
        offset = page.validated_data["offset"]
        if values["kind"] == "voice":
            voice_access(business=values["business"], user=request.user)
            queryset = AgentConversation.objects.filter(business=values["business"], owner=request.user, kind="voice")
        else:
            queryset = staff_conversations(business=values["business"], agent_id=values["agent"], user=request.user)
        queryset = queryset.filter(
            is_archived=values["archived"]).select_related("business", "agent").order_by("-updated_at", "-pk")
        threads = list(queryset[offset:offset + 51])
        has_more = len(threads) > 50
        threads = threads[:50]
        fingerprint = memory_access_fingerprint(business=values["business"], agent=threads[0].agent, user=request.user) if threads else None
        return Response({"results": [thread_payload(thread, request.user, fingerprint=fingerprint) for thread in threads],
                         "next_offset": offset + 50 if has_more else None})

    def post(self, request):
        serializer = ConversationScopeSerializer(data=request.data)
        serializer.is_valid(raise_exception=True)
        values = serializer.validated_data
        thread = create_voice_conversation(business=values["business"], user=request.user) if values["kind"] == "voice" else create_staff_conversation(business=values["business"], agent_id=values["agent"], user=request.user, mode=values["mode"])
        return Response(thread_payload(thread, request.user), status=201)


class AgentConversationDetailView(APIView):
    def get(self, request, conversation_id):
        thread = staff_conversation(conversation_id=conversation_id, user=request.user)
        recover_interrupted(thread)
        serializer = HistoryPageSerializer(data=request.query_params)
        serializer.is_valid(raise_exception=True)
        values = serializer.validated_data
        query = thread.turns.all()
        if values.get("schedule_turn"):
            from django.shortcuts import get_object_or_404
            turn = get_object_or_404(query, pk=values["schedule_turn"])
            if not turn.context_json.get("schedule"):
                raise serializers.ValidationError("No schedule in this turn.")
            return Response(turn_payload(turn, request.user, schedule_offset=values["schedule_offset"]))
        if values.get("before"):
            query = query.filter(sequence__lt=values["before"])
        rows = list(query.prefetch_related("tool_calls").order_by("-sequence")[:values["limit"]])
        page_checks = {}
        fingerprint = memory_access_fingerprint(business=thread.business, agent=thread.agent, user=request.user)
        return Response({"conversation": thread_payload(thread, request.user, fingerprint=fingerprint),
            "turns": [turn_payload(turn, request.user, fingerprint=fingerprint, page_checks=page_checks) for turn in reversed(rows)],
            "has_more": bool(rows and query.filter(sequence__lt=rows[-1].sequence).exists()),
            "next_before": rows[-1].sequence if rows else None})

    def patch(self, request, conversation_id):
        value = serializers.BooleanField().run_validation(request.data.get("is_archived"))
        with locked_conversation(conversation_id, request.user, write=False) as thread:
            if value:
                for turn in thread.turns.filter(status__in=OPEN):
                    stop_turn(turn, request.user)
            thread.is_archived = value
            thread.save(update_fields=["is_archived", "updated_at"])
        return Response(thread_payload(thread, request.user))


class AgentConversationTurnsView(APIView):
    throttle_classes = [ScopedRateThrottle]
    throttle_scope = "ai_assistant"

    def post(self, request, conversation_id):
        serializer = TurnSerializer(data=request.data)
        serializer.is_valid(raise_exception=True)
        values = dict(serializer.validated_data)
        period = values.pop("period", None)
        context = {"period": {key: value.isoformat() for key, value in period.items()}} if period else {}
        execution = values.pop("execution")
        if execution == "direct":
            context["execution"] = "direct"
        origin = values.pop("origin")
        reference = values.pop("current_entity", None)
        branch_id = values.pop("current_branch", None)
        choice = values.pop("clarification_choice", None)
        if choice:
            context["clarification_choice"] = choice
        if origin == "voice" or ((reference or branch_id) and staff_conversation(
                conversation_id=conversation_id, user=request.user).kind == AgentConversation.Kinds.VOICE):
            context["origin"] = "voice"
            if reference:
                context["current_entity"] = reference
            if branch_id:
                context["current_branch"] = branch_id
        turn, job = start_turn(conversation_id=conversation_id, user=request.user, context=context, **values)
        if job is not None:
            dispatch_conversation_job(job)
        turn.refresh_from_db()
        return Response(turn_payload(turn, request.user), status=202 if turn.status == "preparing" else 200)


class AgentConversationResetView(APIView):
    def post(self, request, conversation_id):
        return Response(thread_payload(reset_memory(conversation_id=conversation_id, user=request.user), request.user))


class AgentTurnCancelView(APIView):
    def post(self, request, conversation_id, turn_id):
        turn = cancel_turn(conversation_id=conversation_id, turn_id=turn_id, user=request.user)
        return Response(turn_payload(turn, request.user))


class AgentTurnRetryView(APIView):
    throttle_classes = [ScopedRateThrottle]
    throttle_scope = "ai_assistant"

    def post(self, request, conversation_id, turn_id):
        serializer = RetryTurnSerializer(data=request.data)
        serializer.is_valid(raise_exception=True)
        turn, job = retry_turn(conversation_id=conversation_id, turn_id=turn_id, user=request.user, **serializer.validated_data)
        if job is not None:
            dispatch_conversation_job(job)
        turn.refresh_from_db()
        return Response(turn_payload(turn, request.user), status=202 if turn.status == "preparing" else 200)


class AgentTurnConfirmView(APIView):
    def post(self, request, conversation_id, turn_id):
        serializer = ConfirmTurnSerializer(data=request.data)
        serializer.is_valid(raise_exception=True)
        turn, job = confirm_turn(conversation_id=conversation_id, turn_id=turn_id, user=request.user, **serializer.validated_data)
        if job is not None:
            dispatch_conversation_job(job)
        turn.refresh_from_db()
        return Response(turn_payload(turn, request.user), status=202 if turn.status == "preparing" else 200)
