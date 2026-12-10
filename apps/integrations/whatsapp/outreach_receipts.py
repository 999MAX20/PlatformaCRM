from uuid import UUID

from django.db import transaction
from django.db.models import F

from apps.clients.identity import normalize_phone
from apps.integrations.sanitization import sanitize_error_text
from apps.notifications.models import Notification
from apps.outreach.models import OutreachCampaign, OutreachRecipient


@transaction.atomic
def apply_outreach_receipt(channel, item, *, ranks):
    from apps.integrations.whatsapp import _whatsapp_status_error, _whatsapp_timestamp
    from apps.outreach.services import refresh_campaign_status

    business_id = channel.bot.business_id
    message_id = item["id"]
    if not isinstance(message_id, str) or len(message_id) > 255:
        return 0
    correlation = item.get("biz_opaque_callback_data")
    recipients = OutreachRecipient.objects.filter(
        business_id=business_id, campaign__business_id=business_id,
        campaign__workspace__sender=channel.pk, campaign__channel="whatsapp",
        client__business_id=business_id, notification__business_id=business_id,
        notification__client_id=F("client_id"),
        notification__category=Notification.Categories.OUTREACH, notification__channel=Notification.Channels.WHATSAPP,
        notification__provider_attempt_id__isnull=False,
    )
    if correlation:
        try:
            attempt_id = UUID(correlation.removeprefix("outreach:"))
        except ValueError:
            return 0
        recipients = recipients.filter(notification__provider_attempt_id=attempt_id)
    else:
        recipients = recipients.filter(notification__provider_reference=message_id)
    matches = list(recipients.values_list("pk", "campaign_id", "notification_id")[:2])
    if len(matches) != 1:
        return 0

    recipient_id, campaign_id, notification_id = matches[0]
    campaign = OutreachCampaign.objects.select_for_update().filter(pk=campaign_id).first()
    if campaign is None:
        return 0
    notification = Notification.objects.select_for_update().filter(pk=notification_id).first()
    recipient = recipients.filter(pk=recipient_id, notification_id=notification_id).first()
    if notification is None or recipient is None or notification.status == Notification.Statuses.CANCELLED:
        return 0
    if notification.provider_reference and notification.provider_reference != message_id:
        return 0
    address = item.get("recipient_id")
    if address and normalize_phone(str(address)) != normalize_phone(recipient.recipient_id):
        return 0

    status = item["status"]
    if ranks[status] <= ranks.get(notification.provider_delivery_status, 0):
        return 0
    timestamp = _whatsapp_timestamp(item.get("timestamp"))
    notification.provider_reference = message_id
    notification.provider_delivery_status = status
    notification.status = Notification.Statuses.FAILED if status == "failed" else Notification.Statuses.SENT
    notification.last_error = sanitize_error_text(_whatsapp_status_error(item)) if status == "failed" else ""
    notification.failed_at = timestamp if status == "failed" else None
    if status in {"delivered", "read"} and notification.delivered_at is None:
        notification.delivered_at = timestamp
    notification.locked_at = notification.next_retry_at = None
    notification.save(update_fields=["provider_reference", "provider_delivery_status", "status", "last_error",
        "failed_at", "delivered_at", "locked_at", "next_retry_at", "updated_at"])
    refresh_campaign_status(campaign, notification_id=notification.pk)
    return 1
