"""Reconcile interrupted Inbox turns without replaying a potentially committed action."""
from datetime import timedelta

from django.db import transaction
from django.db.models import Q
from django.utils import timezone
from django.utils.dateparse import parse_datetime

from apps.ai_core.models import AgentConversation, AgentTurn
from apps.bots.models import BotConversation, BotMessage


# A conservative stale-work threshold, not a customer response SLA.
STALE_AFTER = timedelta(minutes=15)

# Owner decision CRM-002. Independent of the lease for interrupted turns.
AUTO_REPLY_WINDOW = timedelta(minutes=15)


def source_time(message):
    payload = message.payload_json or {}
    stamp = payload.get("inbox_source_at") or (payload.get("whatsapp_payload") or {}).get("ycloud_sent_at")
    if stamp is None:
        return message.created_at
    try:
        sent = parse_datetime(stamp)
    except (TypeError, ValueError):
        return None
    return min(sent, message.created_at) if sent and timezone.is_aware(sent) else None


def reply_expired(message, batch_ids=()):
    sent = source_time(message)
    if sent is None or sent + AUTO_REPLY_WINDOW <= timezone.now():
        return True
    earlier = set(batch_ids) - {message.pk}
    if not earlier:
        return False
    fragments = list(message.conversation.messages.filter(pk__in=earlier, direction="inbound"))
    return len(fragments) != len(earlier) or any(reply_expired(fragment) for fragment in fragments)


@transaction.atomic
def review_overdue(message, *, exclude_outbound=None):
    """Keep a late request visible without replaying an action or sending a notice."""
    from apps.bots.inbox_service import handoff_conversation
    from apps.bots.safety_state import _locked

    inbox = _locked(message.conversation)
    sent = source_time(message)
    other = inbox.messages.filter(direction="inbound").exclude(pk=message.pk).order_by("-pk").first()
    if other and (other.pk > message.pk or (sent and (source_time(other) or other.created_at) > sent)):
        return "inbox_superseded"
    replies = inbox.messages.filter(direction="outbound", created_at__gte=sent or message.created_at)
    if exclude_outbound:
        replies = replies.exclude(pk=exclude_outbound)
    if replies.filter(Q(sender_type="manager") | Q(payload_json__in_reply_to_message_id=message.pk)
                      | Q(payload_json__automatic_inbound_id=message.pk),
                      status__in=["accepted", "sent", "delivered", "read"]).exists():
        return "inbox_already_answered"
    if inbox.status == BotConversation.Statuses.OPEN and not inbox.is_archived and not inbox.handoff_required:
        handoff_conversation(inbox, reason="Прошло 15 минут с сообщения клиента. Проверьте историю и ответьте вручную.")
    return "inbox_reply_expired"


def recover_inbox_turns(*, limit=20):
    cutoff = timezone.now() - STALE_AFTER
    candidates = AgentTurn.objects.filter(
        Q(status=AgentTurn.Statuses.PREPARING) |
        Q(status=AgentTurn.Statuses.FAILED, error_code="inbox_interrupted"),
        mode="inbox", updated_at__lt=cutoff, conversation__inbox_conversation__isnull=False,
    ).order_by("updated_at", "pk").values_list("pk", "conversation__inbox_conversation_id")
    return sum(_resolve(pk, inbox_id, cutoff) for pk, inbox_id in list(candidates[:limit]))


@transaction.atomic
def _resolve(pk, inbox_id, cutoff):
    from apps.bots.inbox_service import handoff_conversation
    from apps.bots.safety_state import _locked

    initial = BotConversation.objects.filter(pk=inbox_id).first()
    if not initial:
        return 0
    inbox = _locked(initial)
    thread = AgentConversation.objects.select_for_update().filter(
        inbox_conversation=inbox, business_id=inbox.business_id,
    ).first()
    if not thread:
        return 0
    turn = thread.turns.select_for_update().filter(pk=pk, mode="inbox", updated_at__lt=cutoff).first()
    if not turn or not (turn.status == AgentTurn.Statuses.PREPARING or (
            turn.status == AgentTurn.Statuses.FAILED and turn.error_code == "inbox_interrupted")):
        return 0
    inbound_id = turn.context_json.get("inbound_message_id")
    latest = inbox.messages.filter(direction="inbound").order_by("-created_at", "-pk").first()
    status = AgentTurn.Statuses.SUPERSEDED
    reason = "inbox_superseded"
    if (latest and latest.pk == inbound_id and turn.memory_epoch == thread.memory_epoch
            and inbox.status == BotConversation.Statuses.OPEN and not inbox.is_archived):
        replies = inbox.messages.filter(direction="outbound", pk__gt=inbound_id)
        answered = replies.filter(
            Q(sender_type=BotMessage.SenderTypes.MANAGER) |
            Q(payload_json__in_reply_to_message_id=inbound_id),
            status__in=["accepted", "sent", "delivered", "read"],
        ).exists()
        if answered:
            reason = "inbox_already_answered"
        else:
            # Partial CRM writes and uncertain transport receipts both need human review.
            # Invalidate the old delivery lease before any late model result can be saved.
            status = AgentTurn.Statuses.FAILED
            reason = "inbox_recovery_required"
            thread.revision += 1
            thread.save(update_fields=["revision", "updated_at"])
            if not inbox.handoff_required:
                handoff_conversation(inbox, reason="Обработка прервана. Проверьте запись и доставку перед ответом.")
    turn.status, turn.error_code, turn.completed_at = status, reason, timezone.now()
    turn.save(update_fields=["status", "error_code", "completed_at", "updated_at"])
    return 1
