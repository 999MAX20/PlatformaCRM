"""YCloud utility message for one managed appointment confirmation."""
import re
from uuid import UUID

from django.conf import settings
from django.db import connection as database, transaction
from django.utils import timezone

from apps.bots.models import Bot
from apps.clients.identity import normalize_phone
from apps.integrations.channel_boundary import lock_channel_for_setup
from apps.integrations.ycloud import client
from apps.integrations.ycloud.confirmation_models import YCloudVisitConfirmation
from apps.integrations.ycloud.models import YCloudConnection
from apps.notifications.models import Notification
from apps.scheduling.availability import business_zone
from apps.scheduling.message_settings import appointment_notification_scenario
from apps.scheduling.models import Appointment
from apps.scheduling.services import confirm_appointment


PREFIX = "visit_confirm:"
OPEN_STATUSES = (Appointment.Statuses.CREATED, Appointment.Statuses.RESCHEDULED)


def template_for(binding):
    templates = settings.YCLOUD_VISIT_CONFIRMATION_TEMPLATES
    item = templates.get(binding.waba_id) if isinstance(templates, dict) else None
    if not isinstance(item, dict):
        return None
    name, language = item.get("name"), item.get("language")
    if (isinstance(name, str) and re.fullmatch(r"[a-z0-9_]{1,512}", name)
            and isinstance(language, str) and re.fullmatch(r"[a-z]{2,3}(?:_[A-Z]{2})?", language)):
        return name, language
    return None


def ready_binding(channel):
    from apps.integrations.ycloud.events import current_channel

    if not client.configured() or channel.bot.status != Bot.Statuses.ACTIVE:
        return None
    binding = YCloudConnection.objects.select_related("channel__bot__business").filter(channel=channel).first()
    if not binding or not binding.phone_number or not template_for(binding):
        return None
    try:
        current_channel(binding)
    except client.YCloudError:
        return None
    return binding


def _current_visit(notification):
    return Appointment.objects.select_related("business", "client").filter(
        pk=notification.appointment_id, business_id=notification.business_id, client_id=notification.client_id,
        client__business_id=notification.business_id, client__is_archived=False, is_archived=False,
        status__in=OPEN_STATUSES, start_at__gt=timezone.now(),
    ).first()


def _phone(value):
    if not isinstance(value, str) or not re.fullmatch(r"\+?[1-9][0-9]{7,14}", value):
        return ""
    return normalize_phone(value)


def _recipient(visit):
    digits = _phone(visit.client.whatsapp_id)
    return "+" + digits if digits else ""


def _body(binding, request, visit):
    name, language = template_for(binding)
    local = timezone.localtime(visit.start_at, business_zone(visit.business))
    address = (visit.branch_address if visit.branch_id else visit.business.address or "").strip()
    if not address:
        raise client.YCloudError("visit_address_missing")
    return {"from": binding.phone_number, "to": request.recipient, "externalId": str(request.pk),
        "type": "template", "template": {"name": name, "language": {"code": language}, "components": [
            {"type": "body", "parameters": [{"type": "text", "text": value}
                for value in (local.strftime("%d.%m.%Y"), local.strftime("%H:%M"), address)]},
            {"type": "button", "sub_type": "quick_reply", "index": 0,
             "parameters": [{"type": "payload", "payload": PREFIX + str(request.pk)}]},
        ]}}


@transaction.atomic
def _prepare(channel, claimed):
    channel = lock_channel_for_setup(channel)
    binding = ready_binding(channel)
    notification = Notification.objects.select_for_update().filter(
        pk=claimed.pk, business_id=channel.bot.business_id, channel="whatsapp",
        status="sending", attempts=claimed.attempts, locked_at=claimed.locked_at,
    ).first()
    if not binding or not notification or appointment_notification_scenario(notification) != "confirmation":
        raise client.YCloudError("visit_confirmation_unavailable")
    from apps.scheduling.message_settings import appointment_notification_is_current

    visit = _current_visit(notification)
    if not visit or not appointment_notification_is_current(notification, "confirmation") or not _recipient(visit):
        raise client.YCloudError("visit_confirmation_unavailable")
    if YCloudVisitConfirmation.objects.filter(notification__appointment=visit,
            appointment_revision=visit.updated_at).exclude(state="rejected").exists():
        raise client.YCloudError("visit_confirmation_already_requested")
    if YCloudVisitConfirmation.objects.filter(notification=notification).exists():
        raise client.YCloudError("visit_confirmation_already_requested")
    request = YCloudVisitConfirmation.objects.create(notification=notification, connection=binding,
        setup_revision=binding.setup_revision, appointment_revision=visit.updated_at, recipient=_recipient(visit))
    return request.pk, _body(binding, request, visit)


def send(channel, notification):
    if database.in_atomic_block:
        return {"ok": False, "reason": "Confirmation requires a committed queue.", "retryable": False}
    try:
        request_id, body = _prepare(channel, notification)
    except client.YCloudError as exc:
        return {"ok": False, "reason": exc.code, "retryable": False}
    try:
        result = client.call("POST", "/whatsapp/messages", body)
        if not _identifier(result.get("id")):
            raise client.YCloudError("invalid_provider_response", ambiguous=True)
    except client.YCloudError as exc:
        YCloudVisitConfirmation.objects.filter(pk=request_id, state="submitting").update(
            state="unknown" if exc.ambiguous else "rejected")
        if exc.ambiguous:
            return {"deferred": True}
        return {"ok": False, "reason": exc.code, "retryable": False}
    with transaction.atomic():
        request = YCloudVisitConfirmation.objects.select_for_update().get(pk=request_id)
        if not request.provider_id or request.provider_id == result["id"]:
            request.provider_id = result["id"]
            if request.state == "submitting":
                request.state = "accepted"
            wamid = _identifier(result.get("wamid"))
            if not request.wamid and wamid.startswith("wamid."):
                request.wamid = wamid
            request.save(update_fields=["provider_id", "state", "wamid"])
    return {"deferred": True}


def _uuid(value):
    if not isinstance(value, str):
        return None
    try:
        return UUID(value)
    except ValueError:
        return None


def _identifier(value):
    return value if isinstance(value, str) and 0 < len(value) <= 255 else ""


def _mark_sent(request, notification):
    if notification.status in {"sending", "failed"}:
        Notification.objects.filter(pk=notification.pk, status__in=["sending", "failed"]).update(
            status="sent", locked_at=None, next_retry_at=None, failed_at=None, last_error="",
            provider_reference=request.provider_id, delivered_at=timezone.now(), updated_at=timezone.now())


def apply_receipt(binding, data):
    """Called under the same Business lock as the YCloud webhook processor."""
    requests = YCloudVisitConfirmation.objects.select_for_update().filter(connection=binding, setup_revision=binding.setup_revision)
    key = _uuid(data.get("externalId"))
    provider_id = _identifier(data.get("id"))
    request = requests.filter(pk=key).first() if key else None
    if request is None and provider_id:
        request = requests.filter(provider_id=provider_id).first()
    if request is None:
        return False
    if (not provider_id or data.get("to") != request.recipient
            or (request.provider_id and request.provider_id != provider_id)):
        raise client.YCloudError("binding_conflict")
    state = data.get("status")
    ranking = {"accepted": 1, "sent": 2, "delivered": 3, "read": 4}
    request.provider_id = provider_id
    wamid = _identifier(data.get("wamid"))
    if wamid.startswith("wamid."):
        if request.wamid and request.wamid != wamid:
            raise client.YCloudError("binding_conflict")
        request.wamid = wamid
    if state == "failed" and not request.responded_at and ranking.get(request.state, 0) < 2:
        request.state = "rejected"
        Notification.objects.filter(pk=request.notification_id, status="sending").update(
            status="failed", locked_at=None, failed_at=timezone.now(), last_error="provider_rejected", updated_at=timezone.now())
    elif isinstance(state, str) and state in ranking and request.state != "rejected" and ranking[state] > ranking.get(request.state, 0):
        request.state = state
    request.save(update_fields=["state", "provider_id", "wamid"])
    if ranking.get(request.state, 0) >= 2:
        _mark_sent(request, request.notification)
    return True


def apply_reply(binding, data):
    """True means this event was handled here and must not enter the AI pipeline."""
    if data.get("groupId"):
        return False
    kind = data.get("type")
    button = data.get("button")
    text = data.get("text")
    context = data.get("context")
    cited = _identifier(context.get("id")) if isinstance(context, dict) else ""
    if kind == "button":
        token = button.get("payload") if isinstance(button, dict) else None
        key = _uuid(token.removeprefix(PREFIX)) if isinstance(token, str) and token.startswith(PREFIX) else None
        if not key:
            return False
    else:
        from apps.notifications.delivery import POSITIVE_CONFIRMATION_WORDS, _normalize_reply
        body = text.get("body") if isinstance(text, dict) else None
        if kind != "text" or not cited.startswith("wamid.") or not isinstance(body, str):
            return False
        if _normalize_reply(body) not in POSITIVE_CONFIRMATION_WORDS | {"иә", "растаймын"}:
            return False
        key = None
    if not cited.startswith("wamid."):
        return True
    requests = YCloudVisitConfirmation.objects.select_for_update().filter(connection=binding, setup_revision=binding.setup_revision)
    request = requests.filter(pk=key).first() if key else requests.filter(wamid=cited).first()
    if request is None:
        return bool(key)
    notification = request.notification
    if (request.responded_at or request.state == "rejected" or notification.status == "cancelled"
            or not _phone(data.get("from")) or _phone(data["from"]) != _phone(request.recipient)
            or (request.wamid and request.wamid != cited)):
        return True
    visit = _current_visit(notification)
    if not visit or visit.updated_at != request.appointment_revision or _recipient(visit) != request.recipient:
        return True
    from apps.scheduling.message_settings import appointment_notification_is_current

    if not appointment_notification_is_current(notification, "confirmation"):
        return True
    request.responded_at, request.wamid = timezone.now(), cited
    request.state = request.state if request.state in {"delivered", "read"} else "sent"
    request.save(update_fields=["responded_at", "wamid", "state"])
    _mark_sent(request, notification)
    confirm_appointment(appointment=visit, actor=None, expected_updated_at=request.appointment_revision,
        activity_source="whatsapp", activity_metadata={"confirmation_request_id": str(request.pk)})
    return True
