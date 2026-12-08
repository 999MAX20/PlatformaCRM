import requests

from django.conf import settings

from apps.core.domain_errors import ProviderUnavailable


class SmsUnavailable(ProviderUnavailable):
    default_detail = "SMS delivery is temporarily unavailable."


def send_consent_code(phone, code):
    _send(phone, f"PlatformaCRM: kod podtverzhdeniya {code}", valid="00:05")


def document_link_message(url):
    return f"PlatformaCRM: dokument dlya podpisaniya: {url}"


def send_document_link(phone, url):
    _send(phone, document_link_message(url), valid="00:20")


def _send(phone, message, *, valid):
    key = settings.MEDICAL_SMSC_API_KEY
    if not key:
        raise SmsUnavailable()
    payload = {
        "apikey": key,
        "phones": f"+{phone}",
        "mes": message,
        "valid": valid,
        "maxsms": 1,
    }
    if settings.MEDICAL_SMSC_SENDER:
        payload["sender"] = settings.MEDICAL_SMSC_SENDER
    try:
        response = requests.post(
            "https://smsc.kz/rest/send/", json=payload, timeout=(3, 7), allow_redirects=False,
        )
        if response.status_code != 200:
            raise SmsUnavailable()
        data = response.json()
        if not isinstance(data, dict) or data.get("error_code") or not data.get("id"):
            raise SmsUnavailable()
    except (requests.RequestException, ValueError):
        raise SmsUnavailable() from None
