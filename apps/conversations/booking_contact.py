"""Collect self-reported contact data for a single pending booking."""
import re
from datetime import date, datetime

from django.db.models import Q
from django.utils import timezone
from rest_framework.exceptions import ValidationError

from apps.clients.identity import normalize_phone
from apps.clients.models import Client
from apps.scheduling.availability import business_zone


FIELDS = ("full_name", "phone", "date_of_birth", "sex")
PRIVATE_MESSAGE = "Данные для записи получены."


def intake_pending(conversation):
    return ((conversation.metadata_json or {}).get("auto_booking") or {}).get("status") == "needs_intake"


def seal_intake_message(conversation, text):
    from apps.medical.identity_crypto import encrypt_medical_value
    return encrypt_medical_value(text, business_id=conversation.business_id, subject_id=conversation.pk, purpose="booking_contact")


def open_intake_message(conversation, envelope):
    from apps.medical.identity_crypto import decrypt_medical_value
    return decrypt_medical_value(envelope, business_id=conversation.business_id, subject_id=conversation.pk, purpose="booking_contact")

COPY = {
    "ru": ("Для записи пришлите данные одним сообщением, по одному пункту на строку:",
           "Фамилия Имя (отчество по желанию)", "Контактный номер с кодом страны", "Дата рождения (ДД.ММ.ГГГГ)",
           "Пол (женский или мужской)"),
    "kk": ("Жазылу үшін деректерді бір хабарламада, әр тармақты бөлек жолға жазыңыз:",
           "Тегі Аты (әкесінің аты міндетті емес)", "Ел коды бар байланыс нөмірі", "Туған күні (КК.АА.ЖЖЖЖ)",
           "Жынысы (әйел немесе ер)"),
    "en": ("To book, send the details in one message, one item per line:",
           "Last name First name (middle name optional)", "Contact number with country code", "Date of birth (DD.MM.YYYY)",
           "Sex (female or male)"),
}
SEX_COPIES = {"женский": "female", "әйел": "female", "female": "female",
              "мужской": "male", "ер": "male", "male": "male"}


def validate_booking_contact_fields(value):
    if not isinstance(value, list) or any(type(field) is not str or field not in FIELDS for field in value):
        raise ValidationError({"booking_contact_fields": "Select supported contact fields."})
    if len(set(value)) != len(value):
        raise ValidationError({"booking_contact_fields": "Select each contact field once."})
    if value and "full_name" not in value:
        raise ValidationError({"booking_contact_fields": "New clients need a first and last name."})
    return [field for field in FIELDS if field in value]


def intake_fields(conversation):
    if conversation.channel != "whatsapp":
        return ()
    fields = tuple((conversation.bot.settings_json or {}).get("booking_contact_fields") or ())
    if fields:
        return fields
    from django.conf import settings
    if not settings.YCLOUD_VISIT_CONFIRMATION_TEMPLATES:
        return ()
    from apps.integrations.ycloud.visit_confirmation import ready_binding
    channel = conversation.bot.channels.select_related("bot").filter(
        channel="whatsapp", status="active", config_json__provider_mode="ycloud",
    ).first()
    return ("full_name",) if channel and ready_binding(channel) else ()


def sender_phone(conversation):
    if conversation.channel == "whatsapp":
        return _phone(conversation.external_user_id)
    return ""


def existing_booking_client(conversation):
    if conversation.client_id:
        client = conversation.client
        if client.business_id != conversation.business_id or client.is_archived:
            raise ValidationError("Review the linked client before booking.")
        return client
    phone = sender_phone(conversation)
    if not phone:
        return None
    rows = list(Client.objects.filter(business_id=conversation.business_id, is_archived=False).filter(
        Q(whatsapp_id=conversation.external_user_id) | Q(normalized_phone=normalize_phone(phone))).order_by("pk")[:2])
    if len(rows) > 1:
        raise ValidationError("Review multiple client matches before booking.")
    return rows[0] if rows else None


def requested_fields(conversation):
    fields = intake_fields(conversation)
    if sender_phone(conversation):
        return tuple(field for field in fields if field != "phone")
    return fields


def intake_prompt(conversation, *, slot=None):
    from datetime import datetime
    from apps.bots.customer_language import customer_reply_language
    from apps.scheduling.availability import business_zone

    language = customer_reply_language(conversation)
    header, *labels = COPY[language]
    fields = requested_fields(conversation)
    if fields == ("full_name",):
        header = {"ru": "Как Вас записать? Напишите, пожалуйста, в формате «Фамилия Имя».",
                  "kk": "Жазылу үшін тегіңіз бен атыңызды жазып жібересіз бе?",
                  "en": "Could you share your last and first name for the booking?"}[language]
    if slot:
        local = datetime.fromisoformat(slot["start_at"]).astimezone(business_zone(conversation.business))
        name = slot.get("resource_name")
        when = f"{local:%d.%m.%Y %H:%M}" + (f" · {name}" if name else "")
        selected = {"ru": f"Вы выбрали {when}.", "kk": f"Сіз {when} уақытын таңдадыңыз.",
                    "en": f"You chose {when}."}[language]
        header = f"{selected}\n{header}"
    if fields == ("full_name",):
        return header
    return "\n".join((header, *(labels[FIELDS.index(field)] for field in fields)))


def intake_retry(conversation, slot, text):
    from apps.bots.customer_facts import minimum_price_label
    from apps.bots.customer_language import customer_reply_language
    from apps.conversations.booking_reply import intake_price_question

    prompt = intake_prompt(conversation, slot=slot)
    if not intake_price_question(text):
        return prompt
    language = customer_reply_language(conversation)
    value = slot.get("price_from")
    if value is None:
        answer = {"ru": "Стоимость услуги пока не указана.", "kk": "Қызмет бағасы көрсетілмеген.",
                  "en": "The service price is not listed yet."}[language]
    else:
        price = minimum_price_label(value, conversation.business.currency, language)
        answer = {"ru": f"Стоимость услуги — {price}.", "kk": f"Қызмет бағасы — {price}.",
                  "en": f"The service costs {price}."}[language]
    return f"{answer}\n{prompt}"


def assert_intake_allowed(conversation, *, actor, slot):
    from django.conf import settings
    from apps.medical.identity_crypto import MedicalKeyUnavailable, _key, _keyring
    if settings.MEDICAL_DATA_ACTIVE_KEY_ID not in _keyring():
        raise MedicalKeyUnavailable()
    if {"date_of_birth", "sex"}.intersection(intake_fields(conversation)):
        from apps.branches.models import Branch
        from apps.medical.role_access import assert_medical_branch_permission
        branch = Branch.objects.filter(pk=slot.get("branch_id"), business_id=conversation.business_id).first()
        assert_medical_branch_permission(actor, conversation.business, "medical_patients", "create", branch=branch)
        _key(settings.MEDICAL_IDENTITY_INDEX_KEY)


def _phone(value):
    if not re.fullmatch(r"\+?[0-9 ()-]{7,25}", value or ""):
        return ""
    digits = normalize_phone(value)
    return f"+{digits}" if 7 <= len(digits) <= 15 and digits[0] != "0" else ""


def parse_intake(conversation, text):
    fields = requested_fields(conversation)
    lines = [line.strip() for line in text.splitlines() if line.strip()]
    if len(lines) != len(fields):
        return None
    data = dict(zip(fields, lines))
    from apps.conversations.booking_reply import contact_name
    data["full_name"] = contact_name(data["full_name"])
    if not data["full_name"]:
        return None
    # A catalogue choice can look like a title-cased name. Compare locally
    # so contact input is never used as a lookup parameter in SQL logs.
    from apps.branches.models import Branch
    from apps.scheduling.models import Resource
    from apps.services.models import Service
    business_id = conversation.business_id
    catalogs = (
        Service.objects.filter(business_id=business_id, is_active=True, is_archived=False),
        Resource.objects.filter(business_id=business_id, resource_type="staff", is_active=True, retired_at__isnull=True),
        Branch.objects.filter(business_id=business_id),
    )
    candidate = data["full_name"].casefold()
    if any(" ".join(name.split()).casefold() == candidate
           for catalog in catalogs for name in catalog.values_list("name", flat=True).iterator()):
        return None
    data["phone"] = (sender_phone(conversation) or _phone(data.get("phone"))) if "phone" in intake_fields(conversation) else ""
    if "phone" in fields and not data["phone"]:
        return None
    if "date_of_birth" in data:
        raw = data["date_of_birth"]
        try:
            birthday = date.fromisoformat(raw) if re.fullmatch(r"\d{4}-\d{2}-\d{2}", raw) else datetime.strptime(raw, "%d.%m.%Y").date()
        except ValueError:
            return None
        if birthday > timezone.localdate(timezone=business_zone(conversation.business)):
            return None
        data["date_of_birth"] = birthday.isoformat()
    if "sex" in data:
        data["sex"] = SEX_COPIES.get(data["sex"].casefold())
        if not data["sex"]:
            return None
    return data


def create_booking_client(conversation, *, actor, data, slot):
    """Executed in the booking transaction under the business lock."""
    from apps.activities.services import create_activity_event
    from apps.clients.serializers import ClientSerializer
    from apps.core.audit import write_actor_audit_log
    from apps.core.models import AuditLog
    from apps.medical.patient_services import create_patient_profile

    business = conversation.business
    if data["phone"] and Client.objects.filter(business=business, normalized_phone=normalize_phone(data["phone"])).exists():
        raise ValidationError("Review the existing contact number before booking.")
    serializer = ClientSerializer(data={"business": business.pk, "full_name": data["full_name"], "phone": data["phone"]},
                                  context={"actor": actor})
    serializer.is_valid(raise_exception=True)
    channel = conversation.channel
    identity = {f"{channel}_id": conversation.external_user_id} if channel in {"whatsapp", "telegram", "instagram"} else {}
    source = channel if channel in Client.Sources.values else Client.Sources.OTHER
    client = serializer.save(source=source, **identity)
    if any(field in data for field in ("date_of_birth", "sex")):
        last, first, *middle = data["full_name"].split()
        values = {"first_name": first, "last_name": last, "middle_name": " ".join(middle)}
        values.update({key: data[key] for key in ("date_of_birth", "sex") if key in data})
        create_patient_profile(actor=actor, business_id=business.pk, client_id=client.pk,
            branch_id=slot.get("branch_id"), demographics=values, idempotency_key=f"inbox-booking:{conversation.pk}:{client.pk}")
    write_actor_audit_log(actor=actor, action=AuditLog.Actions.CREATE, instance=client, business=business,
                          metadata={"conversation_id": conversation.pk, "source": "booking_intake"})
    create_activity_event(actor=actor, business=business, event_type="client.created", instance=client)
    return client
