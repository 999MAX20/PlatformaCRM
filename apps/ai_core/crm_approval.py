"""Recheck exact approval inside the command transaction, including worker calls."""
from django.utils import timezone
from rest_framework.exceptions import PermissionDenied

from apps.ai_core.models import ApprovalRequest
from apps.businesses.access import Actions, Resources, assert_can


def validate_locked_approval(log, user, approval_id):
    from apps.ai_core.agent_runtime import conversation_binding, voice_runtime
    from apps.ai_core.models import AIToolCallLog
    from apps.ai_core.tool_registry import tool_call_fingerprint
    from apps.ai_core.voice_confirm_callback import REVIEW_PAIR
    from apps.ai_core.voice_reschedule import stale_reschedule
    conversation_id = conversation_binding().get("_conversation")
    pair = log.input_json.get(REVIEW_PAIR)
    if pair is not None and (not voice_runtime() or pair != conversation_binding().get("_conversation")):
        raise PermissionDenied("Confirm both actions in the Formy conversation.")
    approval = ApprovalRequest.objects.select_for_update().filter(pk=approval_id,
        business=log.business, ai_tool_call_log=log, requested_by=user,
        action_type=ApprovalRequest.ActionTypes.AI_PIPELINE).first()
    if (approval is None or log.user_id != user.pk
            or approval.status not in {ApprovalRequest.Statuses.APPROVED, ApprovalRequest.Statuses.EXECUTED}
            or (approval.expires_at and approval.expires_at <= timezone.now())
            or not isinstance(approval.payload, dict)
            or approval.payload.get("tool_fingerprint") != tool_call_fingerprint(log)
            or approval.approved_by_id is None):
        raise PermissionDenied("A current approval for this exact command is required.")
    # This path is available only inside the server-bound review for this user's exact Formy turn.
    private_review = None
    if (conversation_id and approval.approved_by_id == user.pk
            and approval.payload.get("authorization") == "review"):
        private_review = log.agent_turns.filter(conversation_id=conversation_id, conversation__business=log.business,
            conversation__owner=user, conversation__kind="voice").select_related("conversation__business").first()
    from apps.ai_core.conversation_access import can_use_private_dental_formy
    if private_review is None or not can_use_private_dental_formy(private_review.conversation, user):
        assert_can(user, log.business, Resources.AI_PIPELINE, Actions.EXECUTE, obj=log)
        assert_can(approval.approved_by, log.business, Resources.AI_PIPELINE, Actions.APPROVE, obj=log)
    if (voice_runtime() and log.status == AIToolCallLog.Statuses.SUGGESTED
            and stale_reschedule(log.tool_name, log.input_json, log.business)):
        raise PermissionDenied("Reschedule time must be checked again. Send a new request.")
    return approval
