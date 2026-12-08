from django.db import transaction
from django.db.models import F, Q
from django.utils import timezone

from apps.activities.models import ActivityEvent
from apps.activities.services import create_activity_event
from apps.activities.taxonomy import ActivityEvents
from apps.billing.models import UsageCounter
from apps.billing.entitlements import EntitlementMetrics, assert_entitlement_allows
from apps.billing.usage import increment_usage
from apps.bots.models import BotChannel, BotMessage
from apps.businesses.models import BusinessMember
from apps.businesses.assignment_notifications import create_assignment_notifications
from apps.businesses.assignment_policy import assert_assignment_allowed, available_fallback_user
from apps.businesses.access import Resources
from apps.core.audit import write_actor_audit_log
from apps.core.models import AuditLog
from apps.notifications.models import Notification
from apps.notifications.realtime import notify_inbox_change





@transaction.atomic
def register_bot_message(message, actor=None):
    conversation = message.conversation
    original = conversation
    from apps.businesses.models import Business
    from apps.bots.models import BotConversation
    Business.objects.select_for_update().get(pk=conversation.business_id)
    conversation = BotConversation.objects.select_for_update().select_related("business", "bot").get(pk=conversation.pk)
    message.conversation = conversation
    assert_entitlement_allows(conversation.business, EntitlementMetrics.BOT_MESSAGES)
    timestamp = message.created_at or timezone.now()
    update_fields = ["last_message_at", "updated_at"]
    if message.direction == BotMessage.Directions.INBOUND or message.sender_type == BotMessage.SenderTypes.MANAGER:
        conversation.ai_resume_at = None
        update_fields.append("ai_resume_at")

    conversation.last_message_at = timestamp
    conversation.updated_at = timezone.now()

    if message.direction == BotMessage.Directions.INBOUND:
        conversation.last_inbound_at = timestamp
        conversation.unread_count = F("unread_count") + 1
        update_fields.extend(["last_inbound_at", "unread_count"])
    else:
        conversation.last_outbound_at = timestamp
        update_fields.append("last_outbound_at")

    conversation.save(update_fields=update_fields)
    conversation.refresh_from_db(fields=["unread_count"])
    increment_usage(conversation.business, UsageCounter.Metrics.BOT_MESSAGES)
    if message.direction == BotMessage.Directions.INBOUND:
        create_inbound_message_notifications(conversation, message)
        from apps.automations.engine import run_conversation_unread_automations

        run_conversation_unread_automations(conversation, message=message)
    if conversation.client_id or conversation.lead_id:
        create_activity_event(
            business=conversation.business,
            client=conversation.client,
            actor=_activity_actor(actor),
            event_type=ActivityEvents.MESSAGE_RECEIVED if message.direction == BotMessage.Directions.INBOUND else ActivityEvents.MESSAGE_SENT,
            instance=message,
            category=ActivityEvent.Categories.MESSAGE,
            source=conversation.channel,
            text=message.text[:240] or ("Получено сообщение" if message.direction == BotMessage.Directions.INBOUND else "Отправлено сообщение"),
            metadata={
                "event_type": ActivityEvents.MESSAGE_RECEIVED if message.direction == BotMessage.Directions.INBOUND else ActivityEvents.MESSAGE_SENT,
                "conversation_id": conversation.id,
                "lead_id": conversation.lead_id,
            },
        )
    original.refresh_from_db()
    notify_inbox_change(conversation.business_id, conversation.pk)
    return conversation


def create_inbound_message_notifications(conversation, message):
    from apps.notifications.routing import filter_notification_recipients

    priority = Notification.Priorities.HIGH if conversation.handoff_required else Notification.Priorities.NORMAL
    recipients = filter_notification_recipients(
        business=conversation.business, users=_chat_notification_recipients(conversation),
        category=Notification.Categories.MESSAGES, priority=priority,
    )
    if not recipients:
        return []

    title = conversation.client.full_name if conversation.client_id else conversation.external_user_id or "Новый клиент"
    channel = conversation.get_channel_display() if hasattr(conversation, "get_channel_display") else conversation.channel
    text = message.text.strip() or "Новое входящее сообщение"
    preview = text[:140]
    now = timezone.now()
    notifications = [
        Notification(
            business=conversation.business,
            recipient=user,
            client=conversation.client,
            channel=Notification.Channels.SYSTEM,
            category=Notification.Categories.MESSAGES,
            priority=priority,
            text=f"Новое сообщение в {channel}: {title} — {preview}",
            event_code="message-new",
            send_at=now,
            status=Notification.Statuses.PENDING,
            action_url=f"/app/conversations?conversation={conversation.id}",
            action_label="Открыть чат",
        )
        for user in recipients
    ]
    return Notification.objects.bulk_create(notifications)


def _chat_notification_recipients(conversation):
    if conversation.assigned_to_id:
        membership = BusinessMember.objects.filter(
            business=conversation.business,
            user=conversation.assigned_to,
            is_active=True,
            crm_access__notifications__receive_sales="business",
        ).select_related("user").first()
        recipient = available_fallback_user(membership)
        return [recipient] if recipient else []

    memberships = (
        BusinessMember.objects.select_related("user")
        .filter(business=conversation.business, is_active=True, crm_access__notifications__receive_sales="business")
        .exclude(user_id=conversation.business.owner_id)
    )
    return [membership.user for membership in memberships]


def mark_conversation_read(conversation):
    conversation.unread_count = 0
    conversation.save(update_fields=["unread_count", "updated_at"])
    return conversation


def assign_conversation(conversation, user, *, actor=None):
    if user is None:
        raise ValueError("Conversation assignee is required.")
    assert_assignment_allowed(
        actor=actor,
        business=conversation.business,
        target_user=user,
        resource=Resources.CONVERSATIONS,
    )
    previous_assignee_id = conversation.assigned_to_id
    previous_assignee = conversation.assigned_to
    if previous_assignee_id == user.id:
        return conversation
    conversation.assigned_to = user
    conversation.save(update_fields=["assigned_to", "updated_at"])
    _write_conversation_activity(
        conversation,
        event_type=ActivityEvents.CONVERSATION_ASSIGNED,
        actor=actor,
        text="Conversation assigned.",
        metadata={"from_user_id": previous_assignee_id, "to_user_id": user.id if user else None},
    )
    _write_conversation_audit(
        conversation,
        actor=actor,
        event_type=ActivityEvents.CONVERSATION_ASSIGNED,
        metadata={
            "kind": "assignment",
            "from_user_id": previous_assignee_id,
            "to_user_id": user.id,
        },
    )
    create_assignment_notifications(
        business=conversation.business,
        previous_user=previous_assignee,
        new_user=user,
        text="Conversation assigned.",
        action_url=f"/app/conversations?conversation={conversation.id}",
    )
    return conversation


@transaction.atomic
def handoff_conversation(conversation, reason="", *, actor=None):
    from apps.bots.safety_state import _locked
    from apps.bots.handoff_recovery import cancel_recovery, RECOVERY_FIELDS
    original = conversation
    conversation = _locked(conversation)
    if actor is not None:
        from apps.businesses.access import Actions, assert_can
        assert_can(actor, conversation.business, Resources.CONVERSATIONS, Actions.UPDATE, obj=conversation)
    if (conversation.handoff_required and not conversation.bot_enabled and conversation.handoff_reason == reason
            and (actor is not None or not conversation.handoff_resume_started_at)):
        original.refresh_from_db()
        return conversation
    new_handoff = not conversation.handoff_required
    cancel_recovery(conversation)
    conversation.handoff_required = True
    conversation.handoff_reason = reason
    conversation.bot_enabled = False
    conversation.metadata_json = dict(conversation.metadata_json or {})
    conversation.metadata_json.pop("customer_appointment_change", None)
    conversation.save(update_fields=["handoff_required", "handoff_reason", "bot_enabled", "metadata_json", *RECOVERY_FIELDS, "updated_at"])
    original.refresh_from_db()
    _write_conversation_activity(
        conversation,
        event_type=ActivityEvents.CONVERSATION_HANDOFF_REQUESTED,
        actor=actor,
        text="Conversation handed off to a manager.",
        metadata={"reason": reason, "bot_enabled": False},
    )
    _write_conversation_audit(
        conversation,
        actor=actor,
        event_type=ActivityEvents.CONVERSATION_HANDOFF_REQUESTED,
        metadata={"kind": "lifecycle", "reason": reason, "bot_enabled": False},
    )
    if not new_handoff:
        return conversation
    manager_members = conversation.business.members.filter(
        is_active=True,
    ).filter(Q(user_id=conversation.business.owner_id)
             | Q(crm_access__notifications__receive_handoff="business")).select_related("user")
    recipients = {available_fallback_user(member) for member in manager_members}
    for recipient in recipients - {None}:
        Notification.objects.create(
            business=conversation.business,
            recipient=recipient,
            category=Notification.Categories.MESSAGES,
            action_url=f"/app/conversations?conversation={conversation.id}",
            status=Notification.Statuses.PENDING,
            channel=Notification.Channels.SYSTEM,
            priority=Notification.Priorities.HIGH,
            event_code="message-human",
            text=f"Conversation handoff requires attention: {reason or 'operator requested manager help'}",
            send_at=timezone.now(),
            action_label="Open",
        )
    return conversation


def mark_conversation_unread(conversation, *, actor=None):
    if conversation.unread_count >= 1:
        return conversation
    previous_unread_count = conversation.unread_count
    conversation.unread_count = max(conversation.unread_count, 1)
    conversation.save(update_fields=["unread_count", "updated_at"])
    _write_conversation_activity(
        conversation,
        event_type=ActivityEvents.CONVERSATION_MARKED_UNREAD,
        actor=actor,
        text="Conversation marked unread.",
        metadata={"from_unread_count": previous_unread_count, "to_unread_count": conversation.unread_count},
    )
    from apps.automations.engine import run_conversation_unread_automations

    run_conversation_unread_automations(conversation)
    return conversation


def set_conversation_priority(conversation, priority, *, actor=None):
    previous_priority = conversation.priority
    if previous_priority == priority:
        return conversation
    conversation.priority = priority
    conversation.save(update_fields=["priority", "updated_at"])
    _write_conversation_activity(
        conversation,
        event_type=ActivityEvents.CONVERSATION_PRIORITY_CHANGED,
        actor=actor,
        text="Conversation priority changed.",
        metadata={"from_priority": previous_priority, "to_priority": priority},
    )
    _write_conversation_audit(
        conversation,
        actor=actor,
        event_type=ActivityEvents.CONVERSATION_PRIORITY_CHANGED,
        metadata={
            "kind": "priority",
            "from_priority": previous_priority,
            "to_priority": priority,
        },
    )
    return conversation


@transaction.atomic
def close_conversation(conversation, *, reason="", actor=None):
    from apps.bots.safety_state import _locked
    from apps.bots.handoff_recovery import cancel_recovery, RECOVERY_FIELDS
    conversation = _locked(conversation)
    if conversation.status == conversation.Statuses.CLOSED:
        return conversation
    previous_status = conversation.status
    conversation.status = conversation.Statuses.CLOSED
    conversation.close_reason = reason
    conversation.handoff_required = False
    conversation.bot_enabled = False
    cancel_recovery(conversation)
    conversation.save(update_fields=["status", "close_reason", "handoff_required", "bot_enabled", *RECOVERY_FIELDS, "updated_at"])
    BotMessage.objects.create(
        conversation=conversation,
        direction=BotMessage.Directions.OUTBOUND,
        sender_type=BotMessage.SenderTypes.SYSTEM,
        text="Conversation closed by manager.",
        status=BotMessage.Statuses.SENT,
    )
    _write_conversation_activity(
        conversation,
        event_type=ActivityEvents.CONVERSATION_CLOSED,
        actor=actor,
        text="Conversation closed.",
        metadata={"from_status": previous_status, "to_status": conversation.status, "reason": reason},
    )
    _write_conversation_audit(
        conversation,
        actor=actor,
        event_type=ActivityEvents.CONVERSATION_CLOSED,
        metadata={
            "kind": "lifecycle",
            "from_status": previous_status,
            "to_status": conversation.status,
            "reason": reason,
        },
    )
    return conversation


def reopen_conversation(conversation, *, actor=None, show_message=True):
    if conversation.status == conversation.Statuses.OPEN:
        return conversation
    previous_status = conversation.status
    conversation.status = conversation.Statuses.OPEN
    conversation.close_reason = ""
    conversation.save(update_fields=["status", "close_reason", "updated_at"])
    if show_message:
        BotMessage.objects.create(
            conversation=conversation,
            direction=BotMessage.Directions.OUTBOUND,
            sender_type=BotMessage.SenderTypes.SYSTEM,
            text="Conversation reopened.",
            status=BotMessage.Statuses.SENT,
        )
    _write_conversation_activity(
        conversation,
        event_type=ActivityEvents.CONVERSATION_REOPENED,
        actor=actor,
        text="Conversation reopened.",
        metadata={"from_status": previous_status, "to_status": conversation.status},
    )
    _write_conversation_audit(
        conversation,
        actor=actor,
        event_type=ActivityEvents.CONVERSATION_REOPENED,
        metadata={
            "kind": "lifecycle",
            "from_status": previous_status,
            "to_status": conversation.status,
        },
    )
    return conversation


def record_message_retry(conversation, *, original_message, retried_message, actor=None):
    _write_conversation_activity(
        conversation,
        event_type=ActivityEvents.MESSAGE_RETRIED,
        actor=actor,
        text="Outbound message retry requested.",
        metadata={
            "original_message_id": original_message.id,
            "retried_message_id": retried_message.id,
            "original_status": original_message.status,
        },
    )
    return conversation


def record_inbox_crm_activity(conversation, *, entity, event_type, actor=None, text="", metadata=None, category=None):
    create_activity_event(
        business=conversation.business,
        client=_activity_client(conversation, entity),
        actor=_activity_actor(actor),
        instance=entity,
        category=category,
        source="inbox",
        event_type=event_type,
        text=text,
        metadata={"event_type": event_type, "conversation_id": conversation.id, **(metadata or {})},
    )


def send_outbound_message(
    conversation,
    text,
    user,
    sender_type=BotMessage.SenderTypes.MANAGER,
    idempotency_key="",
    runtime_fingerprint="",
    handoff_notice=False,
):
    from apps.bots.outbound_delivery import create_outbound_message

    return create_outbound_message(
        conversation,
        text=text,
        user=user,
        sender_type=sender_type,
        idempotency_key=idempotency_key,
        runtime_fingerprint=runtime_fingerprint,
        handoff_notice=handoff_notice,
    )


@transaction.atomic
def send_inbox_staff_reply(conversation, *, text, user, idempotency_key):
    from rest_framework.exceptions import ValidationError
    from apps.bots.safety_state import _locked
    from apps.bots.outbound_delivery import _normalize_idempotency_key

    current = _locked(conversation)
    if current.is_archived or current.status == current.Statuses.ARCHIVED:
        raise ValidationError({"status": "Restore the archived conversation before replying."})
    key = _normalize_idempotency_key(idempotency_key)
    if current.status == current.Statuses.CLOSED and not (
        key and current.messages.filter(delivery_idempotency_key=key).exists()
    ):
        reopen_conversation(current, actor=user, show_message=False)
    return send_outbound_message(current, text=text, user=user, idempotency_key=key)


def _write_conversation_activity(conversation, *, event_type, actor=None, text="", metadata=None):
    create_activity_event(
        business=conversation.business,
        client=conversation.client,
        actor=_activity_actor(actor),
        instance=conversation,
        category=ActivityEvent.Categories.MESSAGE,
        source="inbox",
        event_type=event_type,
        text=text,
        metadata={"event_type": event_type, "conversation_id": conversation.id, **(metadata or {})},
    )


def _write_conversation_audit(conversation, *, actor, event_type, metadata):
    write_actor_audit_log(
        actor=actor,
        action=AuditLog.Actions.UPDATE,
        instance=conversation,
        metadata={"event_type": event_type, "source": "inbox", **metadata},
    )


def _activity_actor(actor):
    if actor and getattr(actor, "is_authenticated", False):
        return actor
    return None


def _activity_client(conversation, entity):
    if conversation.client_id:
        return conversation.client
    if entity is None:
        return None
    if entity.__class__.__name__ == "Client":
        return entity
    return getattr(entity, "client", None)
