"""Bounded transactional event processing, recovered by the periodic task."""
from django.db import IntegrityError, transaction
from django.utils import timezone
from django.utils.dateparse import parse_datetime
from rest_framework.exceptions import APIException

from apps.integrations.channel_boundary import lock_channel_business
from apps.bots.models import BotChannel, BotMessage
from apps.integrations.ycloud import client, contact_sync, onboarding
from apps.integrations.ycloud.message_envelope import open_message
from apps.integrations.ycloud.models import YCloudConnection, YCloudEvent


def current_channel(connection, *, active=True):
    channel = connection.channel
    config = channel.config_json or {}
    if (channel.bot.is_deleted or channel.bot.business.status not in {"active", "trial"}
            or config.get("provider_mode") != "ycloud"
            or config.get("setup_revision") != connection.setup_revision
            or (active and (channel.status != "active" or connection.status != "connected"))):
        raise client.YCloudError("channel_unavailable", retryable=channel.status == "paused")
    return channel


def process(event_id):
    if _store_event(event_id):
        _process_inbox_reply(event_id)


@transaction.atomic
def _store_event(event_id):
    initial = YCloudEvent.objects.select_related("connection__channel__bot__business").filter(pk=event_id).first()
    if initial is None:
        return False
    lock_channel_business(initial.connection.channel.bot.business_id)
    if not BotChannel.objects.select_for_update().filter(pk=initial.connection.channel_id).first():
        return False
    connection = YCloudConnection.objects.select_for_update().select_related("channel__bot__business", "initiated_by").filter(pk=initial.connection_id).first()
    event = YCloudEvent.objects.select_for_update().filter(pk=event_id).first()
    if not connection or not event or event.status != "pending" or event.next_attempt_at > timezone.now():
        return False
    if "inbox_reply" in event.payload:
        return True
    event.attempts += 1
    reply = {}

    def defer_reply(*, conversation, message, channel):
        reply.update(message_id=message.pk, setup_revision=connection.setup_revision)

    try:
        with transaction.atomic():
            payload = open_message(event)
            if event.kind == "whatsapp.business_account.updated":
                account = event.payload["whatsappBusinessAccount"]
                raw_time = event.payload.get("createTime")
                try:
                    event_time = parse_datetime(raw_time) if raw_time else None
                except ValueError:
                    event_time = None
                if event_time and (timezone.is_naive(event_time) or event_time > event.created_at + timezone.timedelta(minutes=5)):
                    event_time = None
                customer = account.get("partnerCustomerId")
                update = account.get("updateEvent")
                if update == "PARTNER_REMOVED" and customer in (None, str(connection.customer_id)):
                    onboarding.apply_partner_removal(connection, account, event_time)
                elif str(connection.customer_id) != customer:
                    raise client.YCloudError("setup_changed")
                elif update == "PARTNER_ADDED":
                    onboarding.confirm(connection, account, event_time=event_time or event.created_at)
            elif event.kind == "whatsapp.inbound_message.received":
                inbound(connection, payload["whatsappInboundMessage"], defer_pipeline=defer_reply)
            elif event.kind == "whatsapp.smb.history":
                from apps.integrations.ycloud.history import record_history
                record_history(connection, payload)
            elif event.kind == contact_sync.EVENT_KIND:
                contact_sync.record(connection, event.payload[contact_sync.EVENT_KEY])
                event.payload = {}
            elif event.kind in {"whatsapp.smb.message.echoes", "whatsapp.smb.message.created"}:
                from apps.integrations.ycloud.coexistence import record_app_message
                record_app_message(connection, payload["whatsappMessage"])
            else:
                from apps.integrations.ycloud.dispatch import apply_status
                apply_status(connection, payload["whatsappMessage"])
        # Keep the durable reply reference only. Failed events still need their envelope for retry.
        if "sealed_message" in event.payload:
            event.payload = {key: {} for key in payload}
            if reply:
                event.payload["whatsappInboundMessage"]["sendTime"] = payload["whatsappInboundMessage"]["sendTime"]
        event.status = "pending" if reply else "processed"
        if reply:
            event.payload["inbox_reply"] = reply
        event.error_code = ""
    except Exception as exc:
        reply.clear()
        event.error_code = exc.code if isinstance(exc, client.YCloudError) else "processing_rejected"
        retryable = exc.retryable if isinstance(exc, client.YCloudError) else not isinstance(exc, (APIException, IntegrityError))
        event.status = "pending" if retryable and event.attempts < 6 else "failed"
        event.next_attempt_at = timezone.now() + timezone.timedelta(seconds=min(30 * 2 ** event.attempts, 1800))
        if event.kind == "whatsapp.business_account.updated":
            YCloudConnection.objects.filter(pk=connection.pk).update(last_error=event.error_code)
    inbound_data = event.payload.get("whatsappInboundMessage", {})
    if event.status != "pending":
        inbound_data.pop("media", None)
    event.save(update_fields=["status", "attempts", "next_attempt_at", "error_code", "payload"])
    return bool(reply and event.status == "pending")


def _process_inbox_reply(event_id):
    from apps.ai_core.inbox_recovery import reply_expired, review_overdue, source_time
    from apps.integrations.whatsapp import maybe_run_auto_pipeline

    now = timezone.now()
    # Leave the handoff durable across a worker exit after the Inbox commit.
    # Claim it briefly without holding a database lock across model calls.
    lease = now + timezone.timedelta(minutes=5)
    pending = YCloudEvent.objects.filter(pk=event_id, status="pending", payload__has_key="inbox_reply")
    if not pending.filter(next_attempt_at__lte=now).update(next_attempt_at=lease):
        return
    event = pending.select_related("connection__channel__bot__business").filter(next_attempt_at=lease).first()
    if event is None:
        return
    reply = event.payload["inbox_reply"]
    try:
        channel = current_channel(event.connection)
        if reply["setup_revision"] != event.connection.setup_revision:
            raise client.YCloudError("setup_changed")
        message = BotMessage.objects.select_related("conversation__business", "conversation__bot").get(
            pk=reply["message_id"], direction=BotMessage.Directions.INBOUND, conversation__bot_id=channel.bot_id,
            conversation__business_id=channel.bot.business_id, conversation__channel=channel.channel,
        )
        # Older private intake messages retained the time only in the signed event.
        if not message.payload_json.get("inbox_source_at"):
            original = event.payload.get("whatsappInboundMessage", {}).get("sendTime")
            restored = {**message.payload_json, "inbox_source_at": original or event.created_at.isoformat()}
            if not BotMessage.objects.filter(pk=message.pk, payload_json=message.payload_json).update(payload_json=restored):
                raise client.YCloudError("message_changed", retryable=True)
            message.payload_json = restored
        reason = ""
        if reply_expired(message):
            reason = review_overdue(message)
        elif message.conversation.messages.filter(sender_type="manager", created_at__gte=source_time(message)).exists():
            reason = "inbox_staff_intervened"
        else:
            result = maybe_run_auto_pipeline(conversation=message.conversation, message=message, channel=channel)
            if result.status in {"skipped_preparing", "skipped_failed"}:
                raise client.YCloudError("reply_interrupted")
    except Exception as exc:
        event.attempts += 1
        event.error_code = exc.code if isinstance(exc, client.YCloudError) else "reply_processing_failed"
        retryable = exc.retryable if isinstance(exc, client.YCloudError) else not isinstance(exc, BotMessage.DoesNotExist)
        event.status = "pending" if retryable and event.attempts < 6 else "failed"
        event.next_attempt_at = now + timezone.timedelta(seconds=min(30 * 2 ** event.attempts, 1800))
    else:
        event.status = "processed"
        event.error_code = reason
        event.next_attempt_at = now
        event.payload.pop("inbox_reply")
    pending.filter(next_attempt_at=lease).update(status=event.status, attempts=event.attempts,
        next_attempt_at=event.next_attempt_at, error_code=event.error_code, payload=event.payload)


def inbound(connection, data, *, defer_pipeline):
    channel = current_channel(connection)
    if data.get("wabaId") != connection.waba_id or data.get("to") != connection.phone_number:
        raise client.YCloudError("binding_conflict")
    sender, message_id = data.get("from"), data.get("wamid") or data.get("id")
    if not isinstance(sender, str) or not sender or not isinstance(message_id, str) or not 0 < len(message_id) <= 255:
        raise client.YCloudError("invalid_message")
    sent_at = parse_datetime(data.get("sendTime", "")) if isinstance(data.get("sendTime"), str) else None
    if sent_at is None or not timezone.is_aware(sent_at) or sent_at > timezone.now() + timezone.timedelta(minutes=5):
        raise client.YCloudError("invalid_message_time")
    from apps.integrations.ycloud.visit_confirmation import apply_reply
    if apply_reply(connection, data):
        return
    media = data.get("media")
    if data.get("type") != "text" and (media is None or data.get("groupId")):
        raise client.YCloudError("unsupported_message_type")
    text = "[WhatsApp attachment]" if media else (
        data["text"].get("body") if isinstance(data.get("text"), dict) else None
    )
    if not isinstance(text, str) or not 0 < len(text) <= 4096:
        raise client.YCloudError("invalid_message")
    from apps.integrations.whatsapp import save_whatsapp_inbound_message
    from apps.integrations.whatsapp_routing import VerifiedWhatsAppWebhook
    # Reuse the existing Inbox/CRM/AI path after the YCloud route has been verified.
    profile = data.get("customerProfile")
    payload = {"phone_number_id": connection.phone_id, "message_id": message_id, "text": text, "ycloud_sent_at": sent_at.isoformat(),
        "contact": {"id": sender, "name": str(profile.get("name") or "")[:255] if isinstance(profile, dict) else ""}}
    conversation, message = save_whatsapp_inbound_message(payload, VerifiedWhatsAppWebhook(
        mode="ycloud", channel_id=channel.pk, bot_id=channel.bot_id, business_id=channel.bot.business_id,
    ), booking_contact_encrypted=data.get("booking_contact_encrypted", ""), inbound_media=media, defer_pipeline=defer_pipeline)
    if media and (message.payload_json or {}).get("inbound_media"):
        from apps.ai_core.inbox_recovery import reply_expired, review_overdue
        from apps.integrations.ycloud.media_jobs import enqueue
        if reply_expired(message):
            review_overdue(message)
        enqueue(connection, message, media)
    return conversation, message


def process_due(limit=100):
    if not client.configured():
        return 0
    ids = list(YCloudEvent.objects.filter(status="pending", next_attempt_at__lte=timezone.now()).order_by("pk").values_list("pk", flat=True)[:max(0, min(limit, 500))])
    for event_id in ids:
        process(event_id)
    return len(ids)
