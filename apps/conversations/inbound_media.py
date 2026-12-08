from copy import copy

from django.db import transaction
from rest_framework.exceptions import PermissionDenied, ValidationError

from apps.ai_core.inbox_runtime import is_current_inbound, run_inbound_once
from apps.bots.handoff_notice import send_customer_handoff_notice
from apps.bots.inbox_service import handoff_conversation
from apps.bots.lifecycle import conversation_ai_block_reason
from apps.bots.runtime_configuration import agent_runtime_fingerprint
from apps.bots.safety_state import _locked
from apps.conversations.auto_pipeline import AutoPipelineDecision, _run_auto_pipeline


def process_agent_media(job):
    message = job.message
    conversation = message.conversation
    media = message.payload_json["inbound_media"]
    if conversation.messages.filter(sender_type="manager", pk__gt=job.staff_message_id).exists():
        return

    def run(*, conversation, message, channel):
        if (not is_current_inbound(conversation) or conversation_ai_block_reason(conversation)
                or agent_runtime_fingerprint(conversation) != job.runtime_fingerprint):
            return AutoPipelineDecision(status="skipped_configuration_changed", reason="Inbox state changed during media intake.")
        if media["kind"] == "audio" and media["status"] == "ready" and (
                media.get("text") or message.payload_json.get("booking_contact_encrypted")):
            request = copy(message)
            request.text = media.get("text") or message.text
            return _run_auto_pipeline(conversation=conversation, message=request, channel=channel)
        return _review_attachment(conversation, message, job.runtime_fingerprint)

    return run_inbound_once(conversation=conversation, message=message, channel=job.connection.channel,
        run=run, batch_staff_message_id=job.staff_message_id)


@transaction.atomic
def _review_attachment(conversation, message, fingerprint):
    current = _locked(conversation)
    if not is_current_inbound(current) or conversation_ai_block_reason(current) or agent_runtime_fingerprint(current) != fingerprint:
        return AutoPipelineDecision(status="skipped_configuration_changed", reason="Inbox state changed during media intake.")
    # Files are customer evidence. A bill, claim or instruction in them cannot
    # authorize payment, booking or changes in CRM.
    reason = "Review the WhatsApp attachment."
    handoff_conversation(current, reason=reason)
    try:
        reply = send_customer_handoff_notice(conversation=current, message=message, fingerprint=fingerprint,
                                             idempotency_key=f"customer-handoff:{message.pk}")
    except (PermissionDenied, ValidationError):
        return AutoPipelineDecision(status="media_staff_review", reason=reason, reply_error="Customer handoff notice could not be queued.")
    return AutoPipelineDecision(status="media_staff_review", reason=reason, reply_message=reply)
