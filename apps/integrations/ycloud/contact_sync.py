from django.utils import timezone
from django.utils.dateparse import parse_datetime
from rest_framework.exceptions import ValidationError

from apps.integrations.whatsapp.contact_book import apply_changes, contact_phone, normalize_changes
from apps.integrations.ycloud.models import YCloudConnection


EVENT_KIND = "whatsapp.smb.app.state.sync"
EVENT_KEY = "whatsappSmbAppStateSync"


def route(data):
    waba = data.get("wabaId")
    phone = contact_phone(data.get("phoneNumber"))
    if not isinstance(waba, str) or not waba or not phone:
        raise ValidationError("Invalid WhatsApp contacts route.")
    return YCloudConnection.objects.filter(waba_id=waba, phone_number=f"+{phone}", status="connected").first()


def confirmed(connection):
    return connection.onboarding_type == YCloudConnection.OnboardingTypes.APP and connection.contacts_confirmed


def prepare(connection, data, create_time):
    envelope_ms = 0
    if isinstance(create_time, str):
        try:
            event_time = parse_datetime(create_time)
        except ValueError:
            event_time = None
        if event_time and timezone.is_aware(event_time):
            envelope_ms = max(0, int(event_time.timestamp() * 1000))
    return {
        "revision": connection.setup_revision,
        "changes": normalize_changes(data.get("stateSync"), ycloud=True, removal_time_ms=envelope_ms),
    }


def record(connection, payload):
    from apps.integrations.ycloud.events import current_channel

    if not confirmed(connection) or connection.status != "connected" or connection.setup_revision != payload["revision"]:
        return
    channel = current_channel(connection, active=False)
    if channel.status in {"active", "paused"}:
        apply_changes(channel, connection.setup_revision, payload["changes"])
