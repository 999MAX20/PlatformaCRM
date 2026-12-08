import re
from urllib.parse import urlsplit

from django.core.exceptions import SuspiciousFileOperation

from apps.core.models import safe_original_filename
from apps.integrations.credential_encryption import encrypt_credential_value


FILE_KINDS = {"audio", "image", "video", "gif", "document", "sticker"}
OTHER_KINDS = {"contacts", "location", "interactive", "button", "reaction", "order", "unsupported"}
DOWNLOAD_PATH = re.compile(r"/v2/whatsapp/media/download/[0-9]{1,32}")


def valid_download_link(value):
    if not isinstance(value, str) or len(value) > 4096 or any(ord(char) < 33 for char in value):
        return False
    try:
        url = urlsplit(value)
        return (url.scheme == "https" and url.netloc == "api.ycloud.com" and not url.fragment
                and DOWNLOAD_PATH.fullmatch(url.path) is not None)
    except ValueError:
        return False


def _text(value, limit):
    return value.replace("\x00", "").strip()[:limit] if isinstance(value, str) else ""


def describe(data):
    kind = data.get("type")
    if not isinstance(kind, str) or kind not in FILE_KINDS | OTHER_KINDS:
        return None
    item = data.get(kind)
    if kind in FILE_KINDS and (not isinstance(item, dict) or not (item.get("id") or item.get("link"))):
        return None
    item = item if isinstance(item, dict) else {}
    caption = _text(item.get("caption"), 4096)
    if kind == "location":
        lat, lon = item.get("latitude"), item.get("longitude")
        coordinates = f"{lat:.6f}, {lon:.6f}" if type(lat) in (float, int) and type(lon) in (float, int) and -90 <= lat <= 90 and -180 <= lon <= 180 else ""
        caption = "\n".join(filter(None, (_text(item.get("name"), 255), _text(item.get("address"), 255), coordinates)))
    elif kind == "contacts" and isinstance(data.get("contacts"), list):
        contacts = []
        for contact in data["contacts"][:10]:
            if not isinstance(contact, dict):
                continue
            name, phones = contact.get("name"), contact.get("phones")
            values = [_text(name.get("formatted_name"), 120)] if isinstance(name, dict) else []
            if isinstance(phones, list):
                values.extend(_text(phone.get("phone"), 40) for phone in phones[:5] if isinstance(phone, dict))
            contacts.append(" · ".join(filter(None, values)))
        caption = "\n".join(filter(None, contacts))
    link = item.get("link")
    mime = _text(item.get("mime_type"), 128).split(";", 1)[0].strip().lower()
    if kind == "document" and mime.startswith("audio/"):
        kind = "audio"
    result = {"kind": kind, "caption": caption}
    if kind in FILE_KINDS:
        filename = _text(item.get("filename"), 255)
        try:
            filename = safe_original_filename(filename) if filename else ""
        except SuspiciousFileOperation:
            filename = ""
        result.update(filename=filename, mime=mime, sha256=_text(item.get("sha256"), 64),
            link=encrypt_credential_value(link) if valid_download_link(link) else "")
    return result
