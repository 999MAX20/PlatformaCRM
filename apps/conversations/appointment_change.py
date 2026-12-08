"""Execute narrowly scoped WhatsApp changes confirmed by the customer."""
from datetime import date, datetime, time, timedelta
import re
from secrets import randbelow

from django.contrib.auth import get_user_model
from django.db import transaction
from django.db.models import Q
from django.utils import timezone
from django.utils.dateparse import parse_datetime
from rest_framework.exceptions import PermissionDenied

from apps.ai_core.inbox_runtime import assert_current_inbound, inbound_binding
from apps.bots.customer_language import customer_reply_language
from apps.bots.inbox_service import send_outbound_message
from apps.bots.lifecycle import conversation_ai_block_reason
from apps.bots.models import Bot, BotConversation, BotMessage
from apps.bots.runtime_configuration import agent_runtime_fingerprint
from apps.bots.safety_state import _locked
from apps.branches.access import assert_branch_access
from apps.branches.bot_context import public_branches
from apps.businesses.access import Actions, Resources, assert_can
from apps.businesses.capabilities import assert_resource_enabled
from apps.clients.models import Client
from apps.clients.identity import normalize_phone
from apps.conversations.appointment_requests import has_appointment_preference, original_slot, requested_slot
from apps.conversations.booking_contact import sender_phone
from apps.scheduling.availability import business_zone, get_available_slots
from apps.scheduling.models import Appointment
from apps.scheduling.services import cancel_appointment, reschedule_appointment


STATE_KEY = "customer_appointment_change"
CONFIRM_WORD = {"ru": "подтверждаю", "kk": "растаймын", "en": "confirm"}
POLICY = {"reschedule": "auto_reschedule", "cancel": "auto_cancel"}
ACTIVE = (Appointment.Statuses.CREATED, Appointment.Statuses.CONFIRMED, Appointment.Statuses.RESCHEDULED)
COPY = {
    "ru": (
        "Уточните дату и время текущей записи, например с 2026-12-01 в 12:00, и повторите запрос.",
        "Перенести запись с {old} на {new}? Для подтверждения ответьте: {code}",
        "Отменить запись на {old}? Для подтверждения ответьте: {code}",
        "Запись перенесена на {new}.", "Запись на {old} отменена.",
    ),
    "kk": (
        "Қазіргі жазылу күні мен уақытын көрсетіңіз (мысалы, с 2026-12-01 в 12:00) және сұрауыңызды қайталаңыз.",
        "Жазылуды {old} уақытынан {new} уақытына ауыстырайын ба? Растау үшін жауап беріңіз: {code}",
        "{old} уақытындағы жазылудан бас тартасыз ба? Растау үшін жауап беріңіз: {code}",
        "Жазылу {new} уақытына ауыстырылды.", "{old} уақытындағы жазылу жойылды.",
    ),
    "en": (
        "Please repeat your request with the current appointment date and time, for example from 2026-12-01 at 12:00.",
        "Move your appointment from {old} to {new}? To confirm, reply: {code}",
        "Cancel your appointment at {old}? To confirm, reply: {code}",
        "Your appointment was moved to {new}.", "Your appointment at {old} was cancelled.",
    ),
}


def is_change_confirmation(text):
    return re.fullmatch(r"(?:confirm|подтверждаю|растаймын) [0-9]{6}", text.strip(), re.IGNORECASE) is not None


def _save_state(conversation, state=None):
    metadata = dict(conversation.metadata_json or {})
    metadata.pop(STATE_KEY, None)
    if state:
        metadata[STATE_KEY] = state
    conversation.metadata_json = metadata
    conversation.save(update_fields=["metadata_json", "updated_at"])


def _actor(current, kind):
    if kind not in POLICY or current.bot.settings_json.get(POLICY[kind]) is not True:
        raise PermissionDenied()
    actor = get_user_model().objects.filter(
        pk=current.bot.settings_json.get("_appointment_change_actor_id"), is_active=True,
    ).first()
    if actor is None:
        raise PermissionDenied()
    business = current.business
    assert_resource_enabled(business, Resources.APPOINTMENTS)
    assert_can(actor, business, Resources.AI_AUTOMATION, Actions.MANAGE)
    assert_can(actor, business, Resources.CONVERSATIONS, Actions.UPDATE, obj=current)
    assert_can(actor, business, Resources.APPOINTMENTS, Actions.UPDATE)
    return actor


def _client(current, message, actor):
    phone = sender_phone(current)
    if (current.channel != BotConversation.Channels.WHATSAPP or not phone
            or not message.external_message_id
            or message.payload_json.get("whatsapp_sender_id") != current.external_user_id):
        raise PermissionDenied()
    candidates = list(Client.objects.filter(business=current.business, is_archived=False).filter(
        Q(normalized_phone=normalize_phone(phone)) | Q(whatsapp_id=current.external_user_id),
    ).order_by("pk")[:2])
    if len(candidates) != 1 or current.client_id not in (None, candidates[0].pk):
        raise PermissionDenied()
    client = candidates[0]
    assert_can(actor, current.business, Resources.CLIENTS, Actions.VIEW, obj=client)
    return client


def _appointments(current, client):
    return Appointment.objects.filter(
        business=current.business, client=client, is_archived=False, status__in=ACTIVE,
        start_at__gt=timezone.now(),
    ).select_related("service", "resource", "branch")


def _check_appointment(current, appointment, actor):
    for action in (Actions.VIEW, Actions.UPDATE):
        assert_can(actor, current.business, Resources.APPOINTMENTS, action, obj=appointment)
    if appointment.branch_id:
        assert_branch_access(actor, current.business, appointment.branch, active=True)
        if not public_branches(current).filter(pk=appointment.branch_id).exists():
            raise PermissionDenied()
    elif current.bot.settings_json.get("branch_ids") is not None:
        raise PermissionDenied()
    if (hasattr(appointment, "visit_plan_step") or hasattr(appointment, "medical_encounter")
            or appointment.payments.exists() or appointment.payment_allocations.exists()):
        raise PermissionDenied()


def _date_time(value, zone):
    return value.astimezone(zone).strftime("%Y-%m-%d"), value.astimezone(zone).strftime("%H:%M")


def _new_time(current, appointment, requested, zone):
    if not appointment.resource_id:
        raise PermissionDenied()
    now = timezone.now()
    today = now.astimezone(zone).date()
    days = [date.fromisoformat(requested[0])] if requested else [today + timedelta(days=n) for n in range(7)]
    for day in days:
        available = get_available_slots(
            current.business, appointment.service, day, resource=appointment.resource,
            branch=appointment.branch, exclude_appointment=appointment,
        )
        available = [slot for slot in available if slot > now and slot != appointment.start_at]
        if requested:
            matches = [slot for slot in available if _date_time(slot, zone) == requested]
            if len(matches) == 1:
                return matches[0]
        elif available:
            return min(available)
    raise PermissionDenied()


def _reply(current, message, text, fingerprint, *, committed=False):
    return send_outbound_message(
        current, text, user=None, sender_type=BotMessage.SenderTypes.SYSTEM if committed else BotMessage.SenderTypes.BOT,
        idempotency_key=f"appointment-change:{message.pk}", runtime_fingerprint=fingerprint,
    )


@transaction.atomic
def handle_appointment_change(conversation, message, *, kind, fingerprint):
    current = _locked(conversation)
    assert_current_inbound(current)
    current.bot = Bot.objects.select_for_update().get(pk=current.bot_id, business=current.business)
    from apps.conversations.auto_pipeline import resolve_auto_pipeline_config

    config = resolve_auto_pipeline_config(conversation=current)
    if (conversation_ai_block_reason(current) or not config.enabled or not config.auto_send_reply
            or config.mode != "customer_actions" or fingerprint != agent_runtime_fingerprint(current)):
        raise PermissionDenied()
    state = current.metadata_json.get(STATE_KEY)
    binding = inbound_binding()
    if not binding:
        raise PermissionDenied()
    confirming = kind is None
    kind = state.get("kind") if confirming and isinstance(state, dict) else kind
    actor = _actor(current, kind)
    client = _client(current, message, actor)
    appointments = _appointments(current, client)
    zone = business_zone(current.business)
    language = customer_reply_language(current)
    copy = COPY[language]
    if confirming:
        if (message.text.strip().casefold() != state.get("confirmation")
                or state.get("fingerprint") != fingerprint or state.get("bot_version") != current.bot.updated_at.isoformat()
                or state.get("epoch") != binding["epoch"]
                or state.get("revision") != binding["revision"] - 1):
            raise PermissionDenied()
        prompt = current.messages.filter(pk=state["prompt"], sender_type=BotMessage.SenderTypes.BOT,
                                         status=BotMessage.Statuses.SENT).first()
        if (prompt is None or timezone.now() - prompt.created_at > timedelta(minutes=15)
                or not prompt.delivered_at and not prompt.read_at
                or current.messages.filter(sender_type=BotMessage.SenderTypes.MANAGER, pk__gt=prompt.pk).exists()):
            raise PermissionDenied()
        appointment = appointments.filter(pk=state["appointment"], updated_at=parse_datetime(state["version"])).first()
        if appointment is None:
            raise PermissionDenied()
        _check_appointment(current, appointment, actor)
        old = " ".join(_date_time(appointment.start_at, zone))
        if kind == "reschedule":
            new_time = parse_datetime(state["new_time"])
            if new_time <= timezone.now():
                raise PermissionDenied()
            reschedule_appointment(appointment=appointment, actor=actor, start_at=new_time,
                                   resource=appointment.resource, branch=appointment.branch,
                                   expected_updated_at=appointment.updated_at,
                                   reason="Confirmed by the customer in WhatsApp.")
            text = copy[3].format(new=" ".join(_date_time(new_time, zone)))
        else:
            cancel_appointment(appointment=appointment, actor=actor, expected_updated_at=appointment.updated_at,
                               reason="Confirmed by the customer in WhatsApp.", activity_source="inbox",
                               activity_metadata={"conversation_id": current.pk, "confirmation_message_id": message.pk})
            text = copy[4].format(old=old)
        _save_state(current)
        return "appointment_change_applied", _reply(current, message, text, fingerprint, committed=True)

    today = timezone.now().astimezone(zone).date()
    normalized = message.text.strip().casefold()
    original = original_slot(normalized, today)
    if original is None and (" с " in normalized or " from " in normalized):
        raise PermissionDenied()
    if kind == "cancel":
        original = original or requested_slot(normalized, today)
        if original is None and has_appointment_preference(normalized, kind):
            raise PermissionDenied()
    candidates = appointments.order_by("start_at", "pk")
    if original:
        original_day = date.fromisoformat(original[0])
        midnight = timezone.make_aware(datetime.combine(original_day, time.min), zone)
        candidates = [item for item in candidates.filter(start_at__gte=midnight, start_at__lt=midnight + timedelta(days=1))
                      if _date_time(item.start_at, zone) == original]
    else:
        candidates = list(candidates[:2])
    if len(candidates) != 1:
        if candidates:
            _save_state(current)
            return "appointment_change_clarification", _reply(current, message, copy[0], fingerprint)
        raise PermissionDenied()

    appointment = candidates[0]
    _check_appointment(current, appointment, actor)
    new_time = None
    if kind == "reschedule":
        requested = requested_slot(normalized, today)
        if requested is None and original is None and has_appointment_preference(message.text, kind):
            raise PermissionDenied()
        if requested is None and original is not None and (" на " in message.text.casefold() or " to " in message.text.casefold()):
            raise PermissionDenied()
        new_time = _new_time(current, appointment, requested, zone)
    confirmation = f"{CONFIRM_WORD[language]} {randbelow(900000) + 100000}"
    text = copy[1 if new_time else 2].format(
        old=" ".join(_date_time(appointment.start_at, zone)),
        new=" ".join(_date_time(new_time, zone)) if new_time else "",
        code=confirmation.upper(),
    )
    prompt = _reply(current, message, text, fingerprint)
    _save_state(current, {
        "kind": kind, "appointment": appointment.pk, "version": appointment.updated_at.isoformat(),
        "new_time": new_time.isoformat() if new_time else None, "confirmation": confirmation,
        "prompt": prompt.pk, "fingerprint": fingerprint, "bot_version": current.bot.updated_at.isoformat(),
        "epoch": binding["epoch"], "revision": binding["revision"],
    })
    return "appointment_change_confirmation", prompt
