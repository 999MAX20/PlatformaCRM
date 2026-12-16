"""Authenticated durable intake. Provider data never chooses a CRM Business directly."""
import hashlib
import hmac
import json
import re
from functools import partial
from uuid import UUID

from django.conf import settings
from django.db import transaction
from django.utils import timezone
from rest_framework.exceptions import PermissionDenied, ValidationError

from apps.core.domain_errors import TemporaryServiceFailure
from apps.integrations.ycloud import client, contact_sync
from apps.integrations.ycloud.models import YCloudConnection, YCloudEvent


KINDS = {
    "whatsapp.business_account.updated": "whatsappBusinessAccount",
    "whatsapp.inbound_message.received": "whatsappInboundMessage",
    "whatsapp.message.updated": "whatsappMessage",
    "whatsapp.smb.message.echoes": "whatsappMessage",
    "whatsapp.smb.message.created": "whatsappMessage",
    "whatsapp.smb.history": "whatsappMessage",
    contact_sync.EVENT_KIND: contact_sync.EVENT_KEY,
}


class MessageRouteNotReady(TemporaryServiceFailure):
    default_detail = "Message route is not ready. Retry delivery later."
    error_code = "message_route_not_ready"
    default_code = error_code
    retry_after_seconds = 30


def authenticate(body, header):
    if not client.configured() or len(body) > 1024 * 1024:
        raise PermissionDenied("Webhook unavailable.")
    fields = [part.strip().split("=", 1) for part in str(header).split(",")]
    timestamps = [value for pair in fields if len(pair) == 2 for key, value in [pair] if key == "t"]
    signatures = [value for pair in fields if len(pair) == 2 for key, value in [pair] if key == "s"]
    if len(timestamps) != 1 or not re.fullmatch(r"[0-9]{1,12}", timestamps[0]):
        raise PermissionDenied("Invalid signature.")
    timestamp = timestamps[0]
    if abs(timezone.now().timestamp() - int(timestamp)) > 300:
        raise PermissionDenied("Expired signature.")
    expected = hmac.new(settings.YCLOUD_WEBHOOK_SECRET.encode(), timestamp.encode() + b"." + body, hashlib.sha256).hexdigest()
    if not any(re.fullmatch(r"[a-fA-F0-9]{64}", value) and hmac.compare_digest(expected, value.lower()) for value in signatures):
        raise PermissionDenied("Invalid signature.")


def accept(body, header, *, dispatch_inbound=False):
    authenticate(body, header)
    try:
        payload = json.loads(body)
    except (ValueError, UnicodeError):
        raise ValidationError("Invalid event.") from None
    if not isinstance(payload, dict):
        raise ValidationError("Invalid event.")
    event_id, kind = payload.get("id"), payload.get("type")
    if not isinstance(event_id, str) or not 0 < len(event_id) <= 255 or not isinstance(kind, str) or len(kind) > 80:
        raise ValidationError("Invalid event identity.")
    key = KINDS.get(kind)
    if key is None:
        return None
    if kind == "whatsapp.smb.history":
        keys = [name for name in ("whatsappMessage", "whatsappInboundMessage") if name in payload]
        if not keys:
            # Documented progress-only events have no WABA/number. Never attribute
            # them to a tenant or infer that any customer's import is complete.
            return None
        if len(keys) != 1:
            raise ValidationError("Ambiguous history direction.")
        key = keys[0]
    data = payload.get(key)
    if not isinstance(data, dict):
        raise ValidationError("Invalid event object.")
    if kind == "whatsapp.business_account.updated":
        customer = data.get("partnerCustomerId")
        waba = data.get("id")
        if customer is None and data.get("updateEvent") == "PARTNER_REMOVED" and isinstance(waba, str) and waba:
            connection = YCloudConnection.objects.filter(waba_id=waba, status="connected").first()
        else:
            try:
                customer_id = UUID(str(customer))
            except ValueError:
                return None  # Another partner customer, not a route into this CRM.
            connection = YCloudConnection.objects.filter(customer_id=customer_id).first()
    elif kind == contact_sync.EVENT_KIND:
        connection = contact_sync.route(data)
    else:
        number = data.get("to") if key == "whatsappInboundMessage" else data.get("from")
        if not isinstance(number, str) or not number or not isinstance(data.get("wabaId"), str) or not data["wabaId"]:
            raise ValidationError("Invalid message route.")
        connection = YCloudConnection.objects.filter(waba_id=data["wabaId"], phone_number=number, status="connected").first()
    if connection is None:
        if kind != "whatsapp.business_account.updated":
            # Binding and message callbacks can arrive out of order. A 2xx here
            # would permanently discard a legitimate message before setup commits.
            raise MessageRouteNotReady()
        return None
    if kind == contact_sync.EVENT_KIND and not contact_sync.confirmed(connection):
        return None
    fields = ({"id", "partnerCustomerId", "updateEvent", "paymentMethodAttached"}
        if kind == "whatsapp.business_account.updated" else
        {"id", "wamid", "wabaId", "from", "to", "type", "text", "customerProfile", "sendTime",
         "status", "updateTime", "deliverTime", "readTime", "externalId", "errorCode"})
    from apps.integrations.sanitization import sanitize_config
    incoming = data
    data = sanitize_config({name: value for name, value in incoming.items() if name in fields})
    if kind == "whatsapp.inbound_message.received":
        group_id = incoming.get("groupId")
        if isinstance(group_id, str) and group_id:
            data["groupId"] = group_id[:255]
        for field, subkey in (("context", "id"), ("button", "payload")):
            item = incoming.get(field)
            value = item.get(subkey) if isinstance(item, dict) else None
            if isinstance(value, str) and 0 < len(value) <= 255:
                data[field] = {subkey: value}
        from apps.integrations.ycloud.media_payload import describe
        media = describe(incoming)
        if media is not None:
            data["media"] = media
    if kind == "whatsapp.inbound_message.received" and (data.get("type") == "text" or data.get("media", {}).get("caption")):
        from apps.bots.models import BotConversation
        from apps.conversations.booking_contact import PRIVATE_MESSAGE, seal_intake_message
        text = data.get("text")
        sender = data.get("from")
        has_text = isinstance(text, dict) and isinstance(text.get("body"), str) and 0 < len(text["body"]) <= 4096
        if isinstance(sender, str) and ("text" in data or "media" in data):
            bot = connection.channel.bot
            from apps.integrations.message_idempotency import find_existing_inbound_message
            from apps.conversations.booking_contact import intake_pending
            conversation = BotConversation.objects.filter(
                business_id=bot.business_id, bot=bot, channel="whatsapp", external_user_id=sender,
            ).only("id", "business_id", "metadata_json").first()
            message_id = data.get("wamid") or data.get("id")
            if conversation and (intake_pending(conversation) or (
                isinstance(message_id, str) and 0 < len(message_id) <= 255
                and (prior := find_existing_inbound_message(conversation, message_id))
                and (prior.payload_json or {}).get("booking_contact_input")
            )):
                # A new event ID may refer to an already completed private reply.
                # Do not depend on the current intake flag or trust the replay body.
                data.pop("customerProfile", None)
                data.pop("text", None)
                if "media" in data:
                    data["media"]["caption"] = ""
                elif has_text:
                    if intake_pending(conversation):
                        data["booking_contact_encrypted"] = seal_intake_message(conversation, text["body"])
                    data["text"] = {"body": PRIVATE_MESSAGE}
    # Whitelist the provider object: do not retain arbitrary top-level secrets/headers.
    stored_payload = {key: data}
    if kind == contact_sync.EVENT_KIND:
        stored_payload[key] = contact_sync.prepare(connection, incoming, payload.get("createTime"))
    if kind == "whatsapp.business_account.updated" and isinstance(payload.get("createTime"), str):
        stored_payload["createTime"] = payload["createTime"][:64]
    def persist(identifier):
        from apps.integrations.ycloud.message_envelope import seal_message

        protected = stored_payload
        if key in {"whatsappInboundMessage", "whatsappMessage"}:
            protected = seal_message(connection.pk, identifier, kind, key, data)
        return YCloudEvent.objects.get_or_create(external_id=identifier, defaults={
            "connection": connection, "kind": kind, "payload": protected, "next_attempt_at": timezone.now(),
        })

    event, created = persist(event_id)
    if (event.connection_id != connection.pk and kind == event.kind == "whatsapp.inbound_message.received"):
        # Preserve legacy keys. The same external envelope ID on a different verified
        # connection must not suppress that tenant's own inbound message.
        scoped = hashlib.sha256(f"{connection.pk}:{event_id}".encode()).hexdigest()
        event, created = persist(f"inbound:{scoped}")
    if event.connection_id != connection.pk or event.kind != kind:
        raise ValidationError("Event identity conflict.")
    if dispatch_inbound and created and kind in {"whatsapp.inbound_message.received", "whatsapp.message.updated", contact_sync.EVENT_KIND}:
        from apps.integrations.tasks import dispatch_ycloud_inbound

        transaction.on_commit(partial(dispatch_ycloud_inbound, event.pk))
    return event
