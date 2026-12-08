"""Normalize contact-only payloads and project them under the provider's channel lock."""
import re

from rest_framework.exceptions import ValidationError

from apps.clients.identity import normalize_phone
from apps.integrations.whatsapp_coexistence_models import WhatsAppBookContact


def contact_phone(value):
    if not isinstance(value, str) or not re.fullmatch(r"\+?[0-9\s().-]{8,32}", value):
        return ""
    number = normalize_phone(value)
    return number if re.fullmatch(r"[1-9][0-9]{7,14}", number) else ""


def normalize_changes(items, *, ycloud=False, removal_time_ms=0):
    if not isinstance(items, list):
        raise ValidationError("Invalid WhatsApp contact batch.")
    changes = []
    for item in items:
        if not isinstance(item, dict) or (not ycloud and item.get("type") != "contact"):
            continue
        contact = item.get("contact")
        action = item.get("action")
        if not isinstance(contact, dict) or action not in ("add", "remove"):
            continue
        number = contact_phone(contact.get("phoneNumber" if ycloud else "phone_number"))
        if not number:
            continue  # WhatsApp can supply a business-scoped ID with no phone number.
        metadata = item.get("metadata")
        raw_time = item.get("timestamp") if ycloud else (
            metadata.get("timestamp") if isinstance(metadata, dict) else None)
        time_text = str(raw_time)
        timestamp = int(time_text) if re.fullmatch(r"[0-9]{1,13}", time_text) else 0
        if not ycloud:
            timestamp *= 1000
        if not timestamp and action == "remove":
            timestamp = removal_time_ms
        name = (contact.get("fullName" if ycloud else "full_name") or
                contact.get("firstName" if ycloud else "first_name"))
        changes.append({
            "phone": number, "time": timestamp, "removed": action == "remove",
            "name": name.replace("\0", "").strip()[:255] if isinstance(name, str) and action == "add" else "",
        })
    return changes


def apply_changes(channel, revision, changes):
    business_phone = contact_phone((channel.config_json or {}).get("display_phone_number"))
    for change in changes:
        if change["phone"] == business_phone:
            continue
        values = {"name": change["name"], "source_time_ms": change["time"], "removed": change["removed"]}
        contact, created = WhatsAppBookContact.objects.get_or_create(
            channel=channel, setup_revision=revision, phone=change["phone"], defaults=values,
        )
        # A removal wins a timestamp tie. Older deliveries cannot revive a deleted contact.
        if created or (change["time"], change["removed"]) <= (contact.source_time_ms, contact.removed):
            continue
        for field, value in values.items():
            setattr(contact, field, value)
        contact.save(update_fields=values.keys())
