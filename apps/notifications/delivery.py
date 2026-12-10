import logging
from uuid import uuid4

from django.conf import settings
from django.core.mail import send_mail
from django.db import transaction
from django.db.models import F, Q
from django.utils import timezone
from rest_framework.exceptions import ValidationError

from apps.activities.services import create_activity_event
from apps.bots.models import BotChannel
from apps.businesses.access import Actions, Resources, assert_can
from apps.core.audit import write_actor_audit_log
from apps.core.models import AuditLog
from apps.integrations.providers import send_message
from apps.integrations.sanitization import sanitize_error_payload, sanitize_error_text
from apps.notifications.models import Notification
from apps.notifications.delivery_selectors import stale_external_deliveries
from apps.notifications.personal_selectors import personal_business
from apps.notifications.routing import OPERATIONS_GRANT, TECHNICAL_GRANT, create_staff_notification
from apps.scheduling.models import Appointment
from apps.scheduling.services import cancel_appointment, confirm_appointment
from apps.tasks.models import Task


logger = logging.getLogger(__name__)


POSITIVE_CONFIRMATION_WORDS = {"да", "подтверждаю", "подтвердить", "в силе", "ок", "окей", "yes", "confirm"}
CANCEL_WORDS = {"нет", "отмена", "отменить", "не приду", "cancel"}
RESCHEDULE_WORDS = {"перенести", "перенос", "другое время", "другой день", "reschedule"}


def process_due_notifications(*, limit=100):
    if limit <= 0:
        return []
    now = timezone.now()
    results = recover_stale_notifications(now=now, limit=limit)
    notification_ids = list(
        Notification.objects.filter(
            Q(status=Notification.Statuses.PENDING, send_at__lte=now)
            | Q(status=Notification.Statuses.RETRY_SCHEDULED, next_retry_at__lte=now)
        )
        .exclude(channel=Notification.Channels.SYSTEM)
        .order_by("send_at", "id")
        .values_list("id", flat=True)[:limit - len(results)]
    )
    for notification_id in notification_ids:
        notification = claim_notification(notification_id, now=now)
        if notification is not None:
            results.append(deliver_notification(notification, claimed=True))
    return results


def recover_stale_notifications(*, now=None, limit=100):
    now = now or timezone.now()
    if limit <= 0:
        return []
    candidates = stale_external_deliveries(now=now).select_related("business", "client", "appointment").order_by("pk")[:limit]
    results = []
    reason = "Delivery result is unknown after the worker lock expired. Check the provider before retrying."
    for notification in candidates:
        result = {"reason": reason, "delivery_outcome": "unknown", "recovered": True}
        status = _record_delivery_failure(notification, reason=reason, retryable=False, result=result)
        if status != "skipped":
            results.append({"notification_id": notification.pk, "status": status, "reason": reason})
    return results


def retry_notification(notification, *, actor):
    business = personal_business(actor=actor, business_id=notification.business_id)
    assert_can(actor, business, Resources.NOTIFICATIONS, Actions.VIEW, obj=notification)
    assert_can(actor, business, Resources.NOTIFICATIONS, Actions.MANAGE, obj=notification)
    if notification.channel == Notification.Channels.SYSTEM or notification.kind == Notification.Kinds.ANNOUNCEMENT:
        raise ValidationError("Internal notifications cannot be retried through external delivery.")
    if notification.category == Notification.Categories.OUTREACH and notification.outreach_recipients.filter(
        campaign__workspace__isnull=False,
    ).exists():
        raise ValidationError("Check the campaign delivery result before sending another message.")
    from apps.integrations.ycloud.confirmation_models import YCloudVisitConfirmation
    if YCloudVisitConfirmation.objects.filter(notification=notification).exists():
        raise ValidationError("Check the outcome of the original WhatsApp confirmation request before sending again.")
    now = timezone.now()
    with transaction.atomic():
        # Compare the failure generation too: a stale request must not retry a
        # newer failure produced by another request which has already sent.
        changed = Notification.objects.filter(
            pk=notification.pk, business=business, status=Notification.Statuses.FAILED,
            updated_at=notification.updated_at, failed_at=notification.failed_at,
            attempts=notification.attempts,
        ).exclude(channel=Notification.Channels.SYSTEM).update(
            status=Notification.Statuses.SENDING, send_at=now, attempts=1,
            locked_at=now, last_attempt_at=now, next_retry_at=None,
            failed_at=None, last_error="", updated_at=now,
        )
        if not changed:
            return None
        claimed = Notification.objects.select_related("business", "client", "appointment").get(pk=notification.pk)
        write_actor_audit_log(actor=actor, action=AuditLog.Actions.UPDATE, instance=claimed,
                              metadata={"kind": "notification_manual_retry", "previous_attempts": notification.attempts})
    return deliver_notification(claimed, claimed=True)


def claim_notification(notification_id, *, now=None):
    now = now or timezone.now()
    claimed = (
        Notification.objects.filter(id=notification_id).exclude(channel=Notification.Channels.SYSTEM)
        .filter(
            Q(status=Notification.Statuses.PENDING, send_at__lte=now)
            | Q(status=Notification.Statuses.RETRY_SCHEDULED, next_retry_at__lte=now)
        )
        .update(
            status=Notification.Statuses.SENDING,
            locked_at=now,
            last_attempt_at=now,
            attempts=F("attempts") + 1,
            next_retry_at=None,
            last_error="",
            updated_at=now,
        )
    )
    if not claimed:
        return None
    return Notification.objects.select_related("business", "client", "appointment").get(id=notification_id)


def deliver_notification(notification, *, claimed=False):
    if notification.channel == Notification.Channels.SYSTEM:
        return {"notification_id": notification.id, "status": "skipped", "reason": "Internal notifications are published through the personal feed."}
    if not claimed:
        notification_id = notification.id
        notification = claim_notification(notification_id)
        if notification is None:
            current_status = Notification.objects.filter(id=notification_id).values_list("status", flat=True).first()
            return {"notification_id": notification_id, "status": "skipped", "reason": f"Notification is {current_status or 'missing'}."}
    if notification.status != Notification.Statuses.SENDING:
        return {"notification_id": notification.id, "status": "skipped", "reason": "Notification is not pending."}
    claim = _owned_claim(notification)
    if not claim.exists():
        return {"notification_id": notification.id, "status": "skipped", "reason": "Notification claim was revoked."}
    from apps.scheduling.message_settings import appointment_notification_is_current, appointment_notification_scenario
    scenario = appointment_notification_scenario(notification)
    if scenario and not appointment_notification_is_current(notification, scenario):
        claim.update(status=Notification.Statuses.CANCELLED, locked_at=None, next_retry_at=None, updated_at=timezone.now())
        return {"notification_id": notification.id, "status": "cancelled", "reason": "Appointment message is no longer applicable."}

    # Prepared recipients are a snapshot, not continuing consent to send.
    # Recheck on every claimed attempt, including delayed deliveries and retries.
    if notification.category == Notification.Categories.OUTREACH and notification.channel != Notification.Channels.SYSTEM:
        from apps.outreach.models import OutreachCampaign
        from apps.outreach.services import can_receive_campaign
        recipient = notification.outreach_recipients.select_related("campaign").filter(
            business_id=notification.business_id,
            client_id=notification.client_id,
            campaign__business_id=notification.business_id,
            campaign__channel=notification.channel,
        ).first()
        if recipient is None or notification.client_id is None or notification.client.business_id != notification.business_id:
            allowed, reason = False, "Outreach delivery context is invalid."
        elif recipient.campaign.status == OutreachCampaign.Statuses.CANCELLED:
            allowed, reason = False, "Campaign cancelled."
        else:
            allowed, reason = can_receive_campaign(notification.client, recipient.campaign)
        if not allowed:
            claim.update(status=Notification.Statuses.CANCELLED, locked_at=None, next_retry_at=None,
                last_error=reason, updated_at=timezone.now())
            _write_delivery_activity(notification, status="cancelled", result={"reason": reason})
            return {"notification_id": notification.id, "status": "cancelled", "reason": reason}

    try:
        result = _deliver(notification)
    except Exception as exc:
        logger.exception("notifications.delivery_failed", extra={"notification_id": notification.id})
        reason = sanitize_error_text(exc)
        attempt_started = notification.provider_attempt_id is not None
        result = {"reason": reason, "delivery_outcome": "unknown"} if attempt_started else None
        status = _record_delivery_failure(notification, reason=reason, retryable=not attempt_started, result=result)
        return {"notification_id": notification.id, "status": status, "reason": reason}

    if result.get("deferred"):
        return {"notification_id": notification.id, "status": Notification.objects.get(pk=notification.pk).status}
    if result.get("ok"):
        notification.status = Notification.Statuses.SENT
        notification.delivered_at = None if notification.provider_attempt_id else timezone.now()
        notification.failed_at = None
        notification.locked_at = None
        notification.last_error = ""
        notification.provider_reference = str(
            result.get("provider_reference") or result.get("provider_message_id") or result.get("message_id") or result.get("id") or ""
        )[:255]
        changed = claim.update(status=notification.status, delivered_at=notification.delivered_at,
            failed_at=None, locked_at=None, last_error="", provider_reference=notification.provider_reference, updated_at=timezone.now())
        if not changed:
            _write_delivery_activity(notification, status="claim_revoked", result={"provider_acknowledged": True})
            return {"notification_id": notification.id, "status": "skipped", "reason": "Claim revoked during delivery; provider acknowledged the attempt."}
        _write_delivery_activity(notification, status="sent", result=result)
        return {"notification_id": notification.id, "status": "sent", "result": result}

    safe_result = sanitize_error_payload(result)
    reason = sanitize_error_text(safe_result.get("reason") or safe_result.get("error") or "Delivery failed.")
    status = _record_delivery_failure(notification, reason=reason, retryable=_is_retryable_result(result), result=safe_result)
    return {"notification_id": notification.id, "status": status, "result": safe_result}


@transaction.atomic
def _record_delivery_failure(notification, *, reason, retryable, result=None):
    claim = _owned_claim(notification)
    notification.last_error = reason
    notification.locked_at = None
    if retryable and notification.attempts < notification.max_attempts:
        delay_seconds = min(3600, 60 * (2 ** max(notification.attempts - 1, 0)))
        notification.status = Notification.Statuses.RETRY_SCHEDULED
        notification.next_retry_at = timezone.now() + timezone.timedelta(seconds=delay_seconds)
        notification.failed_at = None
    else:
        notification.status = Notification.Statuses.FAILED
        notification.next_retry_at = None
        notification.failed_at = timezone.now()
    changed = claim.update(status=notification.status, last_error=notification.last_error, locked_at=None,
        next_retry_at=notification.next_retry_at, failed_at=notification.failed_at, updated_at=timezone.now())
    if not changed:
        return "skipped"
    result = result or {"reason": reason}
    if notification.status == Notification.Statuses.FAILED:
        _notify_delivery_failure(notification, result)
    _write_delivery_activity(notification, status=notification.status, result=result)
    return notification.status


def _owned_claim(notification):
    return Notification.objects.filter(pk=notification.pk, status=Notification.Statuses.SENDING,
        attempts=notification.attempts, locked_at=notification.locked_at)


def _is_retryable_result(result):
    if "retryable" in result:
        return bool(result["retryable"])
    status_code = result.get("status_code") or result.get("http_status")
    return status_code in {408, 425, 429, 500, 502, 503, 504}


def handle_appointment_followup_reply(*, business, channel, external_user_id, text):
    if channel == "whatsapp" and BotChannel.objects.filter(bot__business=business, channel="whatsapp",
            status="active", config_json__provider_mode="ycloud").exists():
        return {"status": "skipped", "reason": "YCloud replies require a specific confirmation request."}
    client = _client_from_channel(business=business, channel=channel, external_user_id=external_user_id)
    if client is None:
        return {"status": "skipped", "reason": "Client was not found for reply."}

    appointment = (
        Appointment.objects.select_related("business", "client", "lead", "service", "resource")
        .filter(
            business=business,
            client=client,
            start_at__gte=timezone.now(),
            status__in=[Appointment.Statuses.CREATED, Appointment.Statuses.CONFIRMED],
        )
        .order_by("start_at")
        .first()
    )
    if appointment is None:
        return {"status": "skipped", "reason": "Future appointment was not found."}

    normalized = _normalize_reply(text)
    if normalized in POSITIVE_CONFIRMATION_WORDS:
        if appointment.status != Appointment.Statuses.CONFIRMED:
            try:
                appointment = confirm_appointment(
                    appointment=appointment,
                    actor=None,
                    activity_metadata=_reply_lifecycle_metadata(channel=channel, text=text, action="confirm"),
                    activity_source=channel,
                )
            except ValueError:
                return {
                    "status": "skipped",
                    "reason": "The appointment can no longer be confirmed.",
                    "appointment_id": appointment.id,
                }
        _notify_manager_for_reply(appointment, f"Клиент подтвердил запись: {client.full_name}", event_code="patient-confirmed")
        return {"status": "confirmed", "appointment_id": appointment.id}

    if normalized in CANCEL_WORDS:
        try:
            appointment = cancel_appointment(
                appointment=appointment,
                actor=None,
                reason=_client_reply_cancellation_reason(channel=channel, text=text),
                activity_metadata=_reply_lifecycle_metadata(channel=channel, text=text, action="cancel"),
                activity_source=channel,
            )
        except ValueError:
            return {
                "status": "skipped",
                "reason": "The appointment can no longer be cancelled.",
                "appointment_id": appointment.id,
            }
        _notify_manager_for_reply(appointment, f"Клиент отменил запись: {client.full_name}", event_code="patient-cancelled")
        return {"status": "cancelled", "appointment_id": appointment.id}

    if normalized in RESCHEDULE_WORDS:
        task = Task.objects.create(
            business=business,
            client=client,
            lead=appointment.lead,
            appointment=appointment,
            title=f"Перенести запись: {client.full_name}",
            description=f"Клиент попросил перенести запись. Ответ: {text}",
            priority=Task.Priorities.HIGH,
            due_at=timezone.now() + timezone.timedelta(minutes=30),
        )
        _notify_manager_for_reply(appointment, f"Клиент просит перенести запись: {client.full_name}", task=task, event_code="patient-reschedule")
        return {"status": "reschedule_requested", "appointment_id": appointment.id, "task_id": task.id}

    _notify_manager_for_reply(appointment, f"Неясный ответ по записи: {client.full_name} — {text}", event_code="patient-unclear")
    return {"status": "needs_review", "appointment_id": appointment.id}


def _deliver(notification):
    from apps.scheduling.message_settings import appointment_notification_scenario
    scenario = appointment_notification_scenario(notification)
    managed_followup = scenario is not None
    if notification.channel == Notification.Channels.SYSTEM:
        return {"ok": True, "provider": "system"}
    if notification.channel == Notification.Channels.EMAIL:
        from apps.notifications.channels import email_delivery_configured
        if managed_followup and not email_delivery_configured():
            return {"ok": False, "reason": "Email delivery is not configured."}
        email = notification.client.email if notification.client_id else ""
        if not email:
            return {"ok": False, "reason": "Client email is missing."}
        sent = send_mail(
            subject="PlatformaCRM: напоминание о записи",
            message=notification.text,
            from_email=None,
            recipient_list=[email],
            fail_silently=False,
        )
        return {"ok": bool(sent), "provider": "email", "sent": sent}
    if notification.channel in {Notification.Channels.TELEGRAM, Notification.Channels.WHATSAPP}:
        from apps.notifications.channels import active_delivery_channel
        channel = active_delivery_channel(notification.business, notification.channel, scenario=scenario) if managed_followup else _active_bot_channel(notification.business, notification.channel)
        if channel is None:
            return {"ok": False, "reason": f"{notification.channel} channel is not connected."}
        if scenario == "confirmation" and (channel.config_json or {}).get("provider_mode") == "ycloud":
            from apps.integrations.ycloud.visit_confirmation import send
            return send(channel, notification)
        recipient_id = _recipient_id(notification)
        payload = _delivery_payload(notification)
        if notification.category == Notification.Categories.OUTREACH:
            recipient = notification.outreach_recipients.select_related("client", "campaign__business").first()
            if recipient and recipient.campaign.workspace is not None:
                from apps.outreach.workspace import workspace_delivery_parameters, workspace_delivery_target

                if not settings.WHATSAPP_ENABLED:
                    return {"ok": False, "retryable": False, "reason": "WhatsApp campaign delivery is disabled."}
                recipient_id = workspace_delivery_target(recipient, channel)
                if not recipient_id:
                    return {"ok": False, "retryable": False, "reason": "The reviewed WhatsApp recipient, sender or template changed."}
                if recipient.campaign.workspace.get("message_revision"):
                    parameters = workspace_delivery_parameters(recipient)
                    if parameters is None:
                        return {"ok": False, "retryable": False, "reason": "The reviewed WhatsApp message changed."}
                    payload["template_parameters"] = parameters
                elif "{client_name}" not in recipient.campaign.message_text:
                    payload["template_parameters"] = []
                return _send_workspace_campaign(notification, channel, recipient_id, payload)
        if not recipient_id:
            return {"ok": False, "reason": "Client channel id is missing."}
        return send_message(channel, recipient_id, notification.text, payload=payload)
    if notification.channel == Notification.Channels.SMS:
        return {"ok": False, "reason": "SMS provider is not configured."}
    return {"ok": False, "reason": f"Unsupported channel: {notification.channel}."}


def _send_workspace_campaign(notification, channel, recipient_id, payload):
    attempt_id = uuid4()
    if not _owned_claim(notification).update(provider_attempt_id=attempt_id, provider_reference="", provider_delivery_status=""):
        return {"deferred": True}
    notification.provider_attempt_id = attempt_id
    result = send_message(channel, recipient_id, notification.text, payload={**payload, "meta_attempt_id": f"outreach:{attempt_id}"})
    if result.get("mock"):
        return {"ok": False, "retryable": False, "reason": "WhatsApp campaign delivery is disabled."}
    if result.get("ok") and not (result.get("provider_message_id") or result.get("message_id")):
        return {"ok": False, "retryable": False, "delivery_outcome": "unknown", "reason": "WhatsApp did not confirm acceptance."}
    return result


def _delivery_payload(notification):
    payload = {"notification_id": notification.id, "appointment_id": notification.appointment_id}
    if notification.category != Notification.Categories.OUTREACH:
        return payload

    recipient = notification.outreach_recipients.select_related("campaign").first()
    if not recipient:
        return payload

    campaign = recipient.campaign
    payload.update(
        {
            "outreach_campaign_id": campaign.id,
            "outreach_recipient_id": recipient.id,
            "campaign_type": campaign.campaign_type,
            "whatsapp_template_name": campaign.whatsapp_template_name,
            "whatsapp_template_language": campaign.whatsapp_template_language,
            "whatsapp_template_status": campaign.whatsapp_template_status,
            "template_parameters": _template_parameters(notification),
        }
    )
    return payload


def _template_parameters(notification):
    if not notification.client_id:
        return []
    return [notification.client.full_name or notification.client.phone or ""]


def _active_bot_channel(business, channel):
    return (
        BotChannel.objects.select_related("bot")
        .filter(bot__business=business, channel=channel, status=BotChannel.Statuses.ACTIVE)
        .exclude(bot__status="paused")
        .order_by("-updated_at")
        .first()
    )


def _recipient_id(notification):
    if not notification.client_id:
        return ""
    if notification.channel == Notification.Channels.TELEGRAM:
        return notification.client.telegram_id
    if notification.channel == Notification.Channels.WHATSAPP:
        return notification.client.whatsapp_id or notification.client.phone
    return ""


def _client_from_channel(*, business, channel, external_user_id):
    from apps.clients.models import Client

    if channel == Notification.Channels.TELEGRAM:
        return Client.objects.filter(business=business, telegram_id=external_user_id, is_archived=False).first()
    if channel == Notification.Channels.WHATSAPP:
        return Client.objects.filter(business=business, whatsapp_id=external_user_id, is_archived=False).first() or Client.objects.filter(
            business=business,
            phone=external_user_id,
            is_archived=False,
        ).first()
    return None


def _normalize_reply(text):
    return " ".join((text or "").strip().lower().split())


def _reply_lifecycle_metadata(*, channel, text, action):
    return {
        "source": "client_reply",
        "channel": channel,
        "reply": text,
        "reply_action": action,
    }


def _client_reply_cancellation_reason(*, channel, text):
    return f"Client reply via {channel}: {(text or '').strip()}"


def _notify_manager_for_reply(appointment, text, *, task=None, event_code=""):
    preferred_user = appointment.lead.responsible_user if appointment.lead_id and appointment.lead.responsible_user_id else None
    notifications = create_staff_notification(
        business=appointment.business,
        client=appointment.client,
        appointment=appointment,
        category=Notification.Categories.SALES,
        priority=Notification.Priorities.HIGH,
        text=text,
        event_code=event_code,
        action_url=f"/app/tasks?task={task.id}" if task else f"/app/calendar?appointment={appointment.id}",
        action_label="Открыть",
        preferred_user=preferred_user,
        grant=OPERATIONS_GRANT,
    )
    return notifications[0] if notifications else None


def _notify_delivery_failure(notification, result):
    create_staff_notification(
        business=notification.business,
        client=notification.client,
        appointment=notification.appointment,
        category=Notification.Categories.SYSTEM,
        priority=Notification.Priorities.HIGH,
        text=f"Не удалось отправить уведомление клиенту: {result.get('reason') or result}",
        action_url=f"/app/calendar?appointment={notification.appointment_id}" if notification.appointment_id else "/app/settings",
        action_label="Проверить",
        grant=TECHNICAL_GRANT,
    )


def _write_delivery_activity(notification, *, status, result):
    create_activity_event(
        business=notification.business,
        client=notification.client,
        instance=notification.appointment or notification,
        event_type=f"notification_{status}",
        category="notification",
        source=notification.channel,
        text=f"Notification {status}: {notification.action_label or notification.channel}",
        metadata={"notification_id": notification.id, "result": result},
    )
