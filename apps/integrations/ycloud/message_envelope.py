"""Keep routing and message content private while a signed event awaits processing."""
import json

from apps.integrations.credential_encryption import decrypt_credential_value, encrypt_credential_value
from apps.integrations.ycloud.client import YCloudError


def seal_message(connection_id, external_id, kind, key, data):
    from apps.conversations.booking_contact import PRIVATE_MESSAGE

    sealed = encrypt_credential_value(json.dumps([connection_id, external_id, kind, key, data]))
    # Preserve the existing private intake marker and its separately encrypted value.
    public = {}
    if data.get("text") == {"body": PRIVATE_MESSAGE}:
        public["text"] = {"body": PRIVATE_MESSAGE}
        if data.get("booking_contact_encrypted"):
            public["booking_contact_encrypted"] = data["booking_contact_encrypted"]
    return {key: public, "sealed_message": sealed}


def open_message(event):
    if "sealed_message" not in event.payload:
        return event.payload  # Pending events from the previous release.
    connection_id, external_id, kind, key, data = json.loads(decrypt_credential_value(event.payload["sealed_message"]))
    if (connection_id, external_id, kind) != (event.connection_id, event.external_id, event.kind) or key not in event.payload:
        raise YCloudError("binding_conflict")
    return {key: data}
