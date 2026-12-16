import hashlib
import json
import logging

from django.conf import settings
from django.db import IntegrityError, transaction
from django.db.models import F, Min, Q
from django.utils import timezone
from rest_framework.exceptions import ValidationError

from apps.billing.entitlements import EntitlementMetrics, assert_entitlement_allows
from apps.bots.models import BotChannel, BotMessage
from apps.integrations.providers import send_message
from apps.integrations.sanitization import sanitize_error_payload, sanitize_error_text


logger = logging.getLogger(__name__)


CLAIMABLE_STATUSES = {
    BotMessage.Statuses.QUEUED,
    BotMessage.Statuses.RETRY_SCHEDULED,
}
ACTIVE_DELIVERY_STATUSES = CLAIMABLE_STATUSES | {BotMessage.Statuses.DELIVERING}
PERMANENT_FAILURE_MARKERS = (
    "disabled",
    "missing",
    "not connected",
    "external recipient",
    "credentials",
    "require a recent inbound",
    "approved template",
    "invalid recipient",
    "unauthorized",
    "forbidden",
)


def _normalize_idempotency_key(value):
    return str(value or "").strip()[:128]


def _request_hash(*, conversation_id, text, sender_type):
    payload = json.dumps(
        {
            "conversation_id": conversation_id,
            "sender_type": sender_type,
            "text": text,
        },
        sort_keys=True,
        ensure_ascii=False,
        separators=(",", ":"),
    )
    return hashlib.sha256(payload.encode("utf-8")).hexdigest()


def _max_attempts():
    return max(1, getattr(settings, "OUTBOUND_DELIVERY_MAX_ATTEMPTS", 5))


def create_outbound_message(
    conversation,
    *,
    text,
    user,
    sender_type=BotMessage.SenderTypes.MANAGER,
    idempotency_key="",
    runtime_fingerprint="",
    handoff_notice=False,
):
    assert_entitlement_allows(conversation.business, EntitlementMetrics.BOT_MESSAGES)
    normalized_key = _normalize_idempotency_key(idempotency_key)
    request_hash = _request_hash(
        conversation_id=conversation.id,
        text=text,
        sender_type=sender_type,
    )

    if normalized_key:
        existing = BotMessage.objects.filter(
            conversation=conversation,
            delivery_idempotency_key=normalized_key,
        ).first()
        if existing:
            _assert_matching_request(existing, request_hash)
            return existing

    from apps.bots.inbox_service import register_bot_message
    from apps.ai_core.conversation_access import memory_access_fingerprint
    from apps.ai_core.inbox_runtime import inbound_binding, assert_current_inbound
    memory_fingerprint = memory_access_fingerprint(business=conversation.business, agent=conversation.bot)
    notice_binding = inbound_binding() if handoff_notice else None
    system_binding = inbound_binding() if sender_type == BotMessage.SenderTypes.SYSTEM and user is None else None
    if handoff_notice:
        if sender_type != BotMessage.SenderTypes.SYSTEM or user is not None or not notice_binding:
            raise ValidationError("Customer handoff notices require a current automatic inbound request.")
        assert_current_inbound(conversation)
    binding = inbound_binding() if sender_type == BotMessage.SenderTypes.BOT else None
    batch_ids = (binding or system_binding or {}).get("batch_message_ids")
    if binding:
        assert_current_inbound(conversation)
    if sender_type == BotMessage.SenderTypes.BOT and not runtime_fingerprint:
        from apps.bots.runtime_configuration import agent_runtime_fingerprint
        runtime_fingerprint = agent_runtime_fingerprint(conversation)

    if sender_type == BotMessage.SenderTypes.BOT or handoff_notice:
        from apps.ai_core.communication_policy import apply_formal_address
        text = apply_formal_address(text)

    try:
        with transaction.atomic():
            message = BotMessage.objects.create(
                conversation=conversation,
                direction=BotMessage.Directions.OUTBOUND,
                sender_type=sender_type,
                text=text,
                status=BotMessage.Statuses.QUEUED,
                delivery_max_attempts=_max_attempts(),
                delivery_idempotency_key=normalized_key,
                delivery_request_hash=request_hash,
                payload_json={
                    "sent_by_user_id": user.id if user and user.is_authenticated else None,
                    "delivery_mode": "outbox",
                    "memory_access_fingerprint": memory_fingerprint,
                    **({"automatic_batch_ids": batch_ids} if batch_ids else {}),
                    **({"automatic_inbound_id": system_binding["message_id"]} if system_binding else {}),
                    **({"customer_handoff_notice": notice_binding["message_id"],
                        "customer_handoff_epoch": notice_binding["epoch"]} if notice_binding else {}),
                    **({"in_reply_to_message_id": binding["message_id"], "memory_epoch": binding["epoch"], "memory_revision": binding["revision"]} if binding else {}),
                    **({"batch_staff_message_id": binding["batch_staff_message_id"]} if binding and binding.get("batch_staff_message_id") is not None else {}),
                    **({"agent_runtime_fingerprint": runtime_fingerprint} if runtime_fingerprint else {}),
                },
            )
            register_bot_message(message, actor=user)
    except IntegrityError:
        if not normalized_key:
            raise
        message = BotMessage.objects.get(
            conversation=conversation,
            delivery_idempotency_key=normalized_key,
        )
        _assert_matching_request(message, request_hash)
        return message

    schedule_outbound_delivery(message)
    message.refresh_from_db()
    return message


def _assert_matching_request(message, request_hash):
    if message.delivery_request_hash != request_hash:
        raise ValidationError(
            {"idempotency_key": "This idempotency key was already used with different message data."}
        )


def schedule_outbound_delivery(message):
    if message.status not in CLAIMABLE_STATUSES:
        return message
    if getattr(settings, "OUTBOUND_MESSAGES_RUN_INLINE", True):
        if BotChannel.objects.filter(bot_id=message.conversation.bot_id, channel="whatsapp", config_json__provider_mode__in=["ycloud", "meta_cloud"]).exists():
            # Persist the outbox before making a non-idempotent provider request.
            transaction.on_commit(lambda: deliver_outbound_message(message.id))
            return message
        return deliver_outbound_message(message.id)

    from apps.bots.tasks import process_outbound_message_task

    transaction.on_commit(lambda: process_outbound_message_task.delay(message.id))
    return message


def claim_outbound_message(message_id, *, now=None):
    now = now or timezone.now()
    due = Q(status=BotMessage.Statuses.QUEUED) | Q(
        status=BotMessage.Statuses.RETRY_SCHEDULED,
        delivery_next_retry_at__lte=now,
    )
    claimed = (
        BotMessage.objects.filter(
            Q(id=message_id),
            due,
            direction=BotMessage.Directions.OUTBOUND,
        )
        .update(
            status=BotMessage.Statuses.DELIVERING,
            delivery_attempts=F("delivery_attempts") + 1,
            delivery_locked_at=now,
            delivery_next_retry_at=None,
        )
    )
    if not claimed:
        return None
    return BotMessage.objects.select_related(
        "conversation",
        "conversation__business",
        "conversation__bot",
    ).get(id=message_id)


def staff_replied_since_request(message):
    """Immediate replies have no batch checkpoint. Anchor them to the inbound row."""
    payload = message.payload_json or {}
    checkpoint = payload.get("batch_staff_message_id")
    if checkpoint is None:
        checkpoint = payload.get("in_reply_to_message_id") or message.pk
    return message.conversation.messages.filter(
        direction=BotMessage.Directions.OUTBOUND, sender_type=BotMessage.SenderTypes.MANAGER,
        pk__gt=checkpoint,
    ).exists()


def deliver_outbound_message(message_id):
    message = claim_outbound_message(message_id)
    if message is None:
        return BotMessage.objects.filter(id=message_id).first()

    conversation = message.conversation
    payload = message.payload_json or {}
    origin = payload.get("in_reply_to_message_id") or payload.get("customer_handoff_notice") or payload.get("automatic_inbound_id")
    if origin and message.sender_type != BotMessage.SenderTypes.MANAGER:
        from apps.ai_core.inbox_recovery import reply_expired, review_overdue
        inbound = conversation.messages.filter(pk=origin, direction="inbound").first()
        if not inbound or reply_expired(inbound, payload.get("automatic_batch_ids", ())):
            if inbound:
                review_overdue(inbound, exclude_outbound=message.pk)
            return _finish_delivery(message, result={"ok": False, "retryable": False,
                "reason": "Automatic reply expired. Review the conversation before responding."})
    if (message.payload_json or {}).get("customer_handoff_notice"):
        from apps.bots.handoff_notice import notice_is_current
        if not notice_is_current(message):
            return _finish_delivery(message, result={"ok": False,
                "reason": "Customer handoff notice is no longer current.", "retryable": False})
    if message.sender_type == BotMessage.SenderTypes.BOT:
        from apps.bots.lifecycle import conversation_ai_block_reason
        from apps.bots.runtime_configuration import agent_runtime_fingerprint

        fingerprint = (message.payload_json or {}).get("agent_runtime_fingerprint")
        inbound_id = (message.payload_json or {}).get("in_reply_to_message_id")
        latest = conversation.messages.filter(direction=BotMessage.Directions.INBOUND).order_by("-created_at", "-pk").values_list("pk", flat=True).first() if inbound_id else None
        stale = bool(inbound_id and latest != inbound_id)
        stale = stale or staff_replied_since_request(message)
        if inbound_id:
            from apps.ai_core.models import AgentConversation
            stale = stale or not AgentConversation.objects.filter(inbox_conversation=conversation,
                memory_epoch=message.payload_json.get("memory_epoch")).exists()
            revision = message.payload_json.get("memory_revision")
            if revision is not None:
                stale = stale or not AgentConversation.objects.filter(inbox_conversation=conversation, revision=revision).exists()
        if stale or conversation_ai_block_reason(conversation) or (fingerprint and fingerprint != agent_runtime_fingerprint(conversation)):
            return _finish_delivery(
                message,
                result={"ok": False, "reason": "Automatic reply stopped because AI is no longer eligible.", "retryable": False},
            )
    channel = BotChannel.objects.filter(
        bot=conversation.bot,
        channel=conversation.channel,
    ).first()
    if channel is None:
        return _finish_delivery(
            message,
            result={"ok": False, "reason": "Channel provider is not connected.", "retryable": False},
        )
    if not conversation.external_user_id:
        return _finish_delivery(
            message,
            result={
                "ok": False,
                "reason": "Conversation does not have an external recipient id.",
                "retryable": False,
            },
        )

    meta_attempt_id = None
    if channel.channel == "whatsapp" and (channel.config_json or {}).get("provider_mode") == "meta_cloud":
        from apps.integrations.whatsapp.meta_delivery import begin_attempt

        try:
            meta_attempt_id = begin_attempt(message, channel)
        except ValidationError as exc:
            return _finish_delivery(message, result={"ok": False, "reason": str(exc.detail), "retryable": False})
    try:
        result = send_message(
            channel,
            conversation.external_user_id,
            message.text,
            payload={"zani_message_id": message.id, **({"meta_attempt_id": meta_attempt_id} if meta_attempt_id else {})},
        )
    except Exception as exc:
        logger.exception("bots.outbound_delivery_failed", extra={"message_id": message.id})
        result = {
            "ok": False,
            "reason": sanitize_error_text(exc),
            "retryable": not bool(meta_attempt_id),
            "delivery_unknown": bool(meta_attempt_id),
        }
    if meta_attempt_id:
        result = {**result, "meta_attempt_id": meta_attempt_id}
    return _finish_delivery(message, result=result)


@transaction.atomic
def _finish_delivery(message, *, result):
    if result.get("meta_attempt_id"):
        from apps.integrations.whatsapp.meta_delivery import finish_attempt

        return finish_attempt(message, result)
    if result.get("transport") == "ycloud":
        # The adapter persists a durable attempt and monotonic provider state itself.
        # Never overwrite a status webhook which arrived before the HTTP response.
        message.refresh_from_db()
        return message
    if message.sender_type == BotMessage.SenderTypes.MANAGER:
        from apps.bots.safety_state import _locked
        message.conversation = _locked(message.conversation)
    now = timezone.now()
    safe_result = sanitize_error_payload(result or {})
    payload = {
        **(message.payload_json or {}),
        "delivery_mode": "provider",
        "provider_result": safe_result,
    }
    update_fields = [
        "payload_json",
        "status",
        "error_text",
        "external_message_id",
        "sent_at",
        "delivery_next_retry_at",
        "delivery_locked_at",
    ]
    message.payload_json = payload
    message.delivery_locked_at = None
    message.delivery_next_retry_at = None

    if result.get("ok") and not result.get("mock"):
        message.status = BotMessage.Statuses.SENT
        message.error_text = ""
        message.external_message_id = _provider_message_id(result)
        message.sent_at = now
    else:
        reason = sanitize_error_text(
            result.get("reason")
            or ("Provider is running in mock mode." if result.get("mock") else "Provider delivery failed.")
        )
        message.error_text = reason
        retryable = _is_retryable(result, reason)
        if retryable and message.delivery_attempts < message.delivery_max_attempts:
            message.status = BotMessage.Statuses.RETRY_SCHEDULED
            message.delivery_next_retry_at = now + timezone.timedelta(
                seconds=_retry_delay_seconds(message.delivery_attempts)
            )
        else:
            message.status = BotMessage.Statuses.FAILED

    message.save(update_fields=update_fields)
    return message


def _provider_message_id(result):
    value = result.get("provider_message_id")
    if value:
        return str(value)
    nested = result.get("result")
    if isinstance(nested, dict) and nested.get("message_id"):
        return str(nested["message_id"])
    return ""


def _is_retryable(result, reason):
    if result.get("mock"):
        return False
    if "retryable" in result:
        return bool(result["retryable"])
    lowered = reason.lower()
    return not any(marker in lowered for marker in PERMANENT_FAILURE_MARKERS)


def _retry_delay_seconds(attempt):
    base = max(1, getattr(settings, "OUTBOUND_DELIVERY_RETRY_BASE_SECONDS", 30))
    maximum = max(base, getattr(settings, "OUTBOUND_DELIVERY_RETRY_MAX_SECONDS", 3600))
    return min(maximum, base * (2 ** max(0, attempt - 1)))


def retry_outbound_message(message, *, actor=None, idempotency_key=""):
    normalized_key = _normalize_idempotency_key(idempotency_key)
    message.refresh_from_db()

    if (message.payload_json or {}).get("historical"):
        raise ValidationError({"message_id": "Imported historical messages cannot be resent."})
    if message.status == BotMessage.Statuses.CANCELLED:
        raise ValidationError({"message_id": "Cancelled messages cannot be retried."})
    if normalized_key and message.delivery_last_retry_key == normalized_key:
        return message, False
    if message.status in ACTIVE_DELIVERY_STATUSES:
        raise ValidationError({"message_id": "Message delivery is already scheduled."})
    if message.status == BotMessage.Statuses.SENT:
        raise ValidationError({"message_id": "Sent messages do not need retry."})
    if message.status in {BotMessage.Statuses.ACCEPTED, BotMessage.Statuses.DELIVERY_UNKNOWN}:
        raise ValidationError({"message_id": "Wait for provider confirmation before sending again."})
    if message.direction != BotMessage.Directions.OUTBOUND:
        raise ValidationError({"message_id": "Only outbound messages can be retried."})
    if message.sender_type == BotMessage.SenderTypes.SYSTEM:
        raise ValidationError({"message_id": "System messages cannot be retried."})

    payload = {
        **(message.payload_json or {}),
        "retry_of_message_id": message.id,
        "manual_retry_count": int((message.payload_json or {}).get("manual_retry_count") or 0) + 1,
        "retried_by_user_id": actor.id if actor and actor.is_authenticated else None,
    }
    updated = BotMessage.objects.filter(id=message.id, status=message.status).update(
        status=BotMessage.Statuses.QUEUED,
        error_text="",
        delivery_attempts=0,
        delivery_next_retry_at=None,
        delivery_locked_at=None,
        delivery_last_retry_key=normalized_key,
        payload_json=payload,
    )
    if not updated:
        message.refresh_from_db()
        if normalized_key and message.delivery_last_retry_key == normalized_key:
            return message, False
        if message.status in ACTIVE_DELIVERY_STATUSES:
            raise ValidationError({"message_id": "Message delivery is already scheduled."})
        if message.status == BotMessage.Statuses.SENT:
            raise ValidationError({"message_id": "Sent messages do not need retry."})
        raise ValidationError({"message_id": "Message state changed. Refresh and retry."})
    message.refresh_from_db()
    schedule_outbound_delivery(message)
    message.refresh_from_db()
    return message, True


def recover_stale_outbound_messages(*, now=None):
    now = now or timezone.now()
    stale_before = now - timezone.timedelta(
        seconds=max(60, getattr(settings, "OUTBOUND_DELIVERY_STALE_LOCK_SECONDS", 900))
    )
    base = BotMessage.objects.filter(
        direction=BotMessage.Directions.OUTBOUND,
        status=BotMessage.Statuses.DELIVERING,
        delivery_locked_at__lt=stale_before,
    )
    # A committed Meta intent may already have reached the provider before a crash.
    base.filter(payload_json__meta_attempt__isnull=False).exclude(
        payload_json__meta_attempt__state__in=["rejected", "rate_limited", "failed"],
    ).update(
        status=BotMessage.Statuses.DELIVERY_UNKNOWN,
        delivery_next_retry_at=None, delivery_locked_at=None,
        error_text="WhatsApp delivery outcome is unknown. Wait for provider confirmation.",
    )
    failed = base.filter(delivery_attempts__gte=F("delivery_max_attempts")).update(
        status=BotMessage.Statuses.FAILED,
        delivery_next_retry_at=None,
        delivery_locked_at=None,
        error_text="Delivery worker lock expired at the attempt limit.",
    )
    retried = base.filter(delivery_attempts__lt=F("delivery_max_attempts")).update(
        status=BotMessage.Statuses.RETRY_SCHEDULED,
        delivery_next_retry_at=now,
        delivery_locked_at=None,
        error_text="Delivery worker lock expired; retry scheduled.",
    )
    return {"retry_scheduled": retried, "failed": failed}


def process_due_outbound_messages(*, limit=100):
    if limit <= 0:
        return []
    now = timezone.now()
    recover_stale_outbound_messages(now=now)
    message_ids = list(
        BotMessage.objects.filter(
            Q(status=BotMessage.Statuses.QUEUED)
            | Q(
                status=BotMessage.Statuses.RETRY_SCHEDULED,
                delivery_next_retry_at__lte=now,
            ),
            direction=BotMessage.Directions.OUTBOUND,
        )
        .order_by("delivery_next_retry_at", "created_at", "id")
        .values_list("id", flat=True)[: min(limit, 500)]
    )
    return [deliver_outbound_message(message_id) for message_id in message_ids]


def outbound_delivery_health():
    now = timezone.now()
    stale_before = now - timezone.timedelta(
        seconds=max(60, getattr(settings, "OUTBOUND_DELIVERY_STALE_LOCK_SECONDS", 900))
    )
    queryset = BotMessage.objects.filter(direction=BotMessage.Directions.OUTBOUND)
    pending_queryset = queryset.filter(status__in=CLAIMABLE_STATUSES)
    due_retry_queryset = queryset.filter(
        status=BotMessage.Statuses.RETRY_SCHEDULED,
        delivery_next_retry_at__lte=now,
    )
    oldest_pending_at = pending_queryset.aggregate(value=Min("created_at"))["value"]
    oldest_due_retry_at = due_retry_queryset.aggregate(value=Min("delivery_next_retry_at"))["value"]
    return {
        "queued": queryset.filter(status=BotMessage.Statuses.QUEUED).count(),
        "retry_scheduled": queryset.filter(status=BotMessage.Statuses.RETRY_SCHEDULED).count(),
        "due_retry": due_retry_queryset.count(),
        "delivering": queryset.filter(status=BotMessage.Statuses.DELIVERING).count(),
        "stale_delivering": queryset.filter(
            status=BotMessage.Statuses.DELIVERING,
            delivery_locked_at__lt=stale_before,
        ).count(),
        "failed": queryset.filter(status=BotMessage.Statuses.FAILED).count(),
        "oldest_pending_age_seconds": _age_seconds(oldest_pending_at, now),
        "oldest_due_retry_age_seconds": _age_seconds(oldest_due_retry_at, now),
    }


def _age_seconds(value, now):
    if value is None:
        return 0
    return max(0, int((now - value).total_seconds()))
