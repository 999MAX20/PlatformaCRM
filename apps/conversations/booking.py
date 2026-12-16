from __future__ import annotations

import re
from dataclasses import dataclass
from datetime import datetime, timedelta
from typing import Any

from django.utils import timezone
from django.db import transaction

from apps.activities.services import create_activity_event
from apps.activities.taxonomy import ActivityEvents
from apps.bots.customer_facts import minimum_price_label
from apps.bots.models import BotConversation, BotMessage
from apps.businesses.access import Resources
from apps.businesses.models import Business
from apps.businesses.capabilities import assert_resource_enabled
from apps.core.audit import write_actor_audit_log
from apps.core.models import AuditLog
from apps.leads.services import can_mark_lead_appointment_created, mark_lead_appointment_created
from apps.scheduling.models import Appointment, Resource
from apps.scheduling.services import handle_appointment_created, validate_appointment_availability
from apps.scheduling.availability import business_zone
from apps.services.models import Service
from apps.conversations.booking_contact import (
    assert_intake_allowed, existing_booking_client, intake_fields, intake_prompt, intake_retry, parse_intake,
)
from apps.conversations.booking_reply import booking_interruption, explicit_option, intake_option


BOOKING_META_KEY = "auto_booking"


@dataclass
class BookingResult:
    status: str
    reason: str = ""
    appointment: Appointment | None = None
    confirmation_message: BotMessage | None = None


def store_offered_slots(*, conversation: BotConversation, scheduling_context: dict[str, Any], ai_log_id: int | None = None, runtime_fingerprint: str = "", offer_message_id: int | None = None) -> None:
    slots = scheduling_context.get("next_available_slots") or []
    metadata = dict(conversation.metadata_json or {})
    booking_meta = dict(metadata.get(BOOKING_META_KEY) or {})
    if slots:
        # A new numbered list supersedes any previous selection, not the replay ledger.
        for key in ("selected_slot", "status", "reason"):
            booking_meta.pop(key, None)
    booking_meta.update(
        {
            "offered_slots": slots[:8],
            "ai_log_id": ai_log_id,
            "offered_at": timezone.now().isoformat(),
            "runtime_fingerprint": runtime_fingerprint,
            "offer_message_id": offer_message_id,
        }
    )
    metadata[BOOKING_META_KEY] = booking_meta
    conversation.metadata_json = metadata
    conversation.save(update_fields=["metadata_json", "updated_at"])


def intake_cancellation_text(conversation):
    from apps.bots.customer_language import customer_reply_language

    return {"ru": "Запись не создана. Если захотите записаться, напишите снова.",
            "kk": "Жазылу жасалмады. Жазылғыңыз келсе, қайта жазыңыз.",
            "en": "No appointment was made. Message us again whenever you are ready to book."}[customer_reply_language(conversation)]


def maybe_create_appointment_from_reply(*, conversation: BotConversation, message: BotMessage) -> BookingResult:
    assert_resource_enabled(conversation.business, Resources.APPOINTMENTS)
    meta = (conversation.metadata_json or {}).get(BOOKING_META_KEY) or {}
    collecting = bool(intake_fields(conversation) and meta.get("status") == "needs_intake")
    from apps.branches.models import Branch
    if not collecting and Branch.objects.filter(business=conversation.business).exists():
        from apps.branches.bot_context import remember_branch_reply
        remember_branch_reply(conversation, message)
    if collecting and not explicit_option(message.text) and booking_interruption(message.text):
        from apps.bots.inbox_service import send_outbound_message
        store_offered_slots(conversation=conversation, scheduling_context={})
        _save_booking_meta(conversation, status="intake_cancelled")
        reply = send_outbound_message(conversation, intake_cancellation_text(conversation), user=None,
            sender_type=BotMessage.SenderTypes.SYSTEM, idempotency_key=f"booking-intake-cancel:{message.pk}")
        return BookingResult(status="intake_cancelled", confirmation_message=reply)
    slot = meta.get("selected_slot") if collecting else _select_offered_slot(conversation=conversation, text=message.text)
    if not slot:
        return BookingResult(status="skipped", reason="No offered slot matched the client reply.")
    from apps.conversations.auto_pipeline import resolve_auto_pipeline_config
    config = resolve_auto_pipeline_config(conversation=conversation)
    if config.appointment_creation_policy == "automatic":
        return _commit_selected_slot(conversation=conversation, message=message, slot=slot, collecting=collecting)
    if config.mode == "customer_actions":
        from apps.bots.inbox_service import send_outbound_message
        from apps.bots.runtime_configuration import agent_runtime_fingerprint
        from apps.bots.safety_content import safety_text

        offer = conversation.messages.filter(pk=meta.get("offer_message_id"), direction="outbound",
                                             status__in=(BotMessage.Statuses.SENT, BotMessage.Statuses.ACCEPTED)).first()
        fingerprint = agent_runtime_fingerprint(conversation)
        if not offer or offer.created_at + timedelta(hours=1) <= timezone.now() or meta.get("runtime_fingerprint") != fingerprint:
            store_offered_slots(conversation=conversation, scheduling_context={})
            reply = send_outbound_message(conversation, safety_text(conversation, "booking_expired"),
                user=None, sender_type=BotMessage.SenderTypes.SYSTEM, idempotency_key=f"booking-expired:{message.pk}")
            return BookingResult(status="selection_expired", confirmation_message=reply)
    # A client reply selects a preference; only staff may commit a booking.
    _save_booking_meta(conversation, status="requires_staff", slot=slot,
                       reason="An authorized staff member must create the appointment.")
    return BookingResult(status="requires_staff", reason="Staff booking is required.")


@transaction.atomic
def create_appointment_from_conversation(*, conversation: BotConversation, service_id: int, start_at, actor=None, resource_id: int | None = None, branch_id: int | None = None, notes: str = "", update_lead_status: bool = True, expected_terms: dict[str, Any] | None = None) -> Appointment:
    assert_resource_enabled(conversation.business, Resources.APPOINTMENTS)
    business = Business.objects.select_for_update().get(pk=conversation.business_id)
    if not conversation.client_id:
        raise ValueError("Conversation must be linked to a client before booking an appointment.")
    if conversation.client.business_id != business.pk:
        raise ValueError("Client must belong to the conversation business.")
    from apps.scheduling.record_commands import validate_responsible
    responsible = business.ai_booking_responsible_user if expected_terms is not None else actor
    validate_responsible(business=business, actor=actor, user=responsible)

    services = Service.objects.filter(id=service_id, business=conversation.business, is_active=True)
    if expected_terms is not None:
        # Catalog writes also take this row lock, keeping validation and creation on one version.
        services = services.select_for_update().filter(is_archived=False)
    service = services.first()
    if service is None:
        raise ValueError("Service was not found in this business.")

    resource = None
    if resource_id:
        resources = Resource.objects.filter(id=resource_id, business=conversation.business, is_active=True)
        if expected_terms is not None:
            resources = resources.filter(retired_at__isnull=True)
        resource = resources.first()
        if resource is None:
            raise ValueError("Resource was not found in this business.")

    from apps.branches.models import Branch
    from apps.branches.schedule import appointment_snapshot
    from apps.branches.access import assert_branch_access
    branch = Branch.objects.filter(business=conversation.business, pk=branch_id).first() if branch_id else None
    if branch_id and branch is None:
        raise ValueError("Branch was not found in this business.")
    snapshot = appointment_snapshot(conversation.business, service, resource, branch)
    if snapshot["branch"]:
        assert_branch_access(actor, conversation.business, snapshot["branch"], active=True)
        assert_branch_access(responsible, business, snapshot["branch"], active=True)
    if expected_terms is not None:
        price = snapshot["booked_price"]
        if (not {"price_from", "duration_minutes"}.issubset(expected_terms)
                or snapshot["booked_duration_minutes"] != expected_terms["duration_minutes"]
                or (str(price) if price is not None else None) != expected_terms["price_from"]):
            raise ValueError("Appointment terms changed. Review a fresh offer.")
    end_at = validate_appointment_availability(conversation.business, service, start_at, resource=resource, branch=snapshot["branch"])
    if conversation.lead_id:
        if conversation.lead.business_id != conversation.business_id:
            raise ValueError("Lead must belong to the conversation business.")
        if update_lead_status and not can_mark_lead_appointment_created(conversation.lead):
            raise ValueError(f"Cannot move lead from '{conversation.lead.status}' to appointment_created.")
    appointment = Appointment.objects.create(
        business=conversation.business,
        client=conversation.client,
        lead=conversation.lead,
        service=service,
        resource=resource,
        responsible_user=responsible,
        source_conversation=conversation,
        start_at=start_at,
        end_at=end_at,
        status=Appointment.Statuses.CREATED,
        source=_appointment_source(conversation.channel),
        **snapshot,
        notes=notes or f"Created from inbox conversation #{conversation.id}",
    )
    write_actor_audit_log(
        actor=actor,
        action=AuditLog.Actions.CREATE,
        instance=appointment,
        metadata={
            "event_type": ActivityEvents.APPOINTMENT_CREATED,
            "source": "inbox",
            "conversation_id": conversation.id,
            "service_id": service.id,
            "resource_id": resource.id if resource else None,
        },
    )
    if conversation.lead_id and update_lead_status:
        mark_lead_appointment_created(
            lead=conversation.lead,
            actor=actor if actor and getattr(actor, "is_authenticated", False) else None,
            service=service,
            appointment=appointment,
            resource=resource,
            source="inbox",
            activity_metadata={"conversation_id": conversation.id},
        )
    create_activity_event(
        business=conversation.business,
        client=conversation.client,
        actor=actor if actor and getattr(actor, "is_authenticated", False) else None,
        instance=appointment,
        event_type=ActivityEvents.APPOINTMENT_CREATED,
        category="appointment",
        source="inbox",
        text=f"Appointment created from inbox conversation #{conversation.id}",
        metadata={
            "event_type": ActivityEvents.APPOINTMENT_CREATED,
            "conversation_id": conversation.id,
            "service_id": service.id,
            "resource_id": resource.id if resource else None,
        },
    )
    handle_appointment_created(appointment)
    return appointment


def format_booking_offer(conversation, slots, *, information_only=False):
    """Only these server-rendered, unambiguous options can authorize a booking."""
    zone = business_zone(conversation.business)
    from apps.bots.customer_language import customer_reply_language
    language = customer_reply_language(conversation)
    title = {"ru": "Для записи выберите номер варианта:", "kk": "Жазылу үшін нұсқа нөмірін таңдаңыз:", "en": "To book, choose an option number:"}.get(language, "To book, choose an option number:")
    if information_only:
        title = {"ru": "Свободное время. Запись оформит администратор.",
                 "kk": "Бос уақыт. Қабылдауға әкімші жазады.",
                 "en": "Available times. A staff member can book your visit."}[language]
    common = len(slots) > 1 and len({(slot.get("service_id"), slot.get("branch_id"), slot.get("price_from"))
                                    for slot in slots}) == 1
    lines = [title]
    for index, slot in enumerate(slots, 1):
        local = datetime.fromisoformat(slot["start_at"]).astimezone(zone)
        location = f" · {slot['branch_name']} · {slot['branch_address']}" if slot.get("branch_id") else ""
        terms = ""
        if slot.get("price_from") not in (None, ""):
            price = minimum_price_label(slot["price_from"], conversation.business.currency, language)
            terms = f" · {price}"
        if common:
            if index == 1 and (location or terms):
                lines.append((location + terms).lstrip(" ·"))
            location = terms = ""
        prefix = "•" if information_only else f"{index}."
        lines.append(f"{prefix} {slot['service_name']} · {slot['resource_name']} · {local:%d.%m.%Y %H:%M}{location}{terms}")
    return "\n".join(lines)


def append_booking_offer(conversation, context, text, *, max_chars, enabled):
    slots = context.get("next_available_slots", [])[:3] if enabled else []
    while slots:
        offer = format_booking_offer(conversation, slots)
        if text.endswith("?"):
            # The model has already asked the customer to choose once.
            details = offer.partition("\n")[2]
            if len(text) + 2 + len(details) <= max_chars:
                return f"{text}\n\n{details}", slots
        if len(offer) <= max_chars:
            body = text if len(text) + 2 + len(offer) <= max_chars else ""
            return f"{body}\n\n{offer}".strip(), slots
        slots = slots[:-1]
    return text[:max_chars].rstrip(), []


def _ask_for_details(conversation, message, slot, fingerprint, *, collecting):
    from apps.bots.automation_policy import automatic_creation_actor
    from apps.bots.booking_dialogue import offered_slot_available
    from apps.bots.inbox_service import send_outbound_message

    actor = automatic_creation_actor(conversation, {"create_client", "create_appointment"}, expected_fingerprint=fingerprint)
    assert_intake_allowed(conversation, actor=actor, slot=slot)
    if not offered_slot_available(conversation, slot):
        raise ValueError("The selected slot is no longer available.")
    _save_booking_meta(conversation, status="needs_intake", slot=slot)
    question = intake_retry(conversation, slot, message.text) if collecting else intake_prompt(conversation, slot=slot)
    prompt = send_outbound_message(conversation, question, user=None, sender_type=BotMessage.SenderTypes.SYSTEM,
                                   idempotency_key=f"booking-intake:{message.pk}", runtime_fingerprint=fingerprint)
    return BookingResult(status="needs_intake", confirmation_message=prompt)


@transaction.atomic
def _commit_selected_slot(*, conversation, message, slot, collecting=False):
    from apps.bots.automation_policy import automatic_creation_actor
    from apps.bots.inbox_service import send_outbound_message
    from rest_framework.exceptions import APIException

    # Same business lock/order as availability writes; the conversation serializes replay.
    previous_offer = (conversation.metadata_json or {}).get(BOOKING_META_KEY)
    Business.objects.select_for_update().get(pk=conversation.business_id)
    conversation = BotConversation.objects.select_for_update(of=("self",)).select_related("business", "bot", "client", "lead").get(pk=conversation.pk)
    meta = (conversation.metadata_json or {}).get(BOOKING_META_KEY) or {}
    fingerprint = meta.get("runtime_fingerprint")
    replacement = None
    if collecting:
        if meta != previous_offer or meta.get("status") != "needs_intake" or meta.get("selected_slot") != slot:
            return BookingResult(status="requires_staff", reason="The booking selection has changed.")
        replacement = intake_option(message.text, meta.get("offered_slots") or [])
        if replacement:
            slot = replacement
    if not fingerprint or slot not in (meta.get("offered_slots") or []):
        return BookingResult(status="requires_staff", reason="Review current booking options before creating an appointment.")
    if not meta.get("offered_at") or datetime.fromisoformat(meta["offered_at"]) + timedelta(hours=1) <= timezone.now():
        _save_booking_meta(conversation, status="intake_expired")
        return BookingResult(status="requires_staff", reason="The booking offer expired. Select a new slot.")
    if not conversation.messages.filter(pk=meta.get("offer_message_id"), direction="outbound", status=BotMessage.Statuses.SENT).exists():
        return BookingResult(status="requires_staff", reason="Booking options have not been delivered.")
    try:
        from apps.bots.clinic_readiness import clinic_booking_blocked
        if clinic_booking_blocked(conversation.bot):
            return BookingResult(status="requires_staff", reason="Branch booking setup is incomplete.")
        actor = automatic_creation_actor(conversation, {"create_appointment"}, expected_fingerprint=fingerprint)
        start = datetime.fromisoformat(slot["start_at"])
        if timezone.is_naive(start) or start <= timezone.now() or not slot.get("resource_id") or not slot.get("service_id"):
            raise ValueError("The selected slot is no longer valid.")
        slot_key = _slot_key(slot)
        old_id = (meta.get("booked_slots") or {}).get(slot_key)
        if old_id and not collecting:
            appointment = Appointment.objects.filter(pk=old_id, business=conversation.business, client=conversation.client).first()
            if appointment:
                return BookingResult(status="booked", reason="Previously created appointment.", appointment=appointment)
        from apps.branches.models import Branch
        if Branch.objects.filter(business=conversation.business).exists():
            from apps.branches.bot_context import public_branches, selected_branch
            branches = list(public_branches(conversation))
            choice = selected_branch(conversation, branches, [])
            branch = next((item for item in branches if item.pk == slot.get("branch_id")), None)
            if branch is None or choice not in ("any", branch.pk):
                raise ValueError("Review the selected branch before booking.")
        with transaction.atomic():
            needs_contact = intake_fields(conversation) and not conversation.client_id
            if collecting and not needs_contact:
                raise ValueError("Booking intake is no longer enabled.")
            if needs_contact:
                data = parse_intake(conversation, message.text) if collecting and not replacement else None
                if collecting and data is None:
                    return _ask_for_details(conversation, message, slot, fingerprint, collecting=True)
                client = existing_booking_client(conversation)
                if client is None:
                    if data is None:
                        return _ask_for_details(conversation, message, slot, fingerprint, collecting=False)
                    automatic_creation_actor(conversation, {"create_client", "create_appointment"}, expected_fingerprint=fingerprint)
                    assert_intake_allowed(conversation, actor=actor, slot=slot)
                    from apps.conversations.booking_contact import create_booking_client
                    client = create_booking_client(conversation, actor=actor, data=data, slot=slot)
                from apps.businesses.access import Actions, assert_can
                assert_can(actor, conversation.business, Resources.CLIENTS, Actions.VIEW, obj=client)
                conversation.client = client
                conversation.save(update_fields=["client", "updated_at"])
            appointment = create_appointment_from_conversation(
                conversation=conversation, service_id=slot["service_id"], resource_id=slot["resource_id"], start_at=start,
                branch_id=slot.get("branch_id"),
                expected_terms=slot,
                actor=actor, update_lead_status=False, notes=f"Customer selected option in Inbox message #{message.id}",
            )
    except (ValueError, APIException) as exc:
        _save_booking_meta(conversation, status="requires_staff", slot=slot, reason=str(exc))
        return BookingResult(status="requires_staff", reason="The selected slot needs staff review.")
    meta = dict(meta)
    booked = dict(meta.get("booked_slots") or {})
    booked[_slot_key(slot)] = appointment.id
    meta["booked_slots"] = booked
    metadata = dict(conversation.metadata_json or {}); metadata[BOOKING_META_KEY] = meta
    conversation.metadata_json = metadata
    _save_booking_meta(conversation, status="booked", slot=slot, appointment=appointment)
    local = timezone.localtime(appointment.start_at, business_zone(conversation.business))
    from apps.bots.customer_language import customer_reply_language
    label = {"ru": "Запись создана", "kk": "Жазылу жасалды", "en": "Appointment booked"}[customer_reply_language(conversation)]
    location = f" · {appointment.branch_name} · {appointment.branch_address}" if appointment.branch_id else ""
    confirmation = send_outbound_message(conversation, f"{label}: {slot['service_name']} · {slot['resource_name']} · {local:%d.%m.%Y %H:%M}{location}.", user=None,
        sender_type=BotMessage.SenderTypes.SYSTEM, idempotency_key=f"automatic-booking:{appointment.id}")
    return BookingResult(status="booked", appointment=appointment, confirmation_message=confirmation)


def _slot_key(slot):
    prefix = f"{slot['branch_id']}:" if slot.get("branch_id") else ""
    return f"{prefix}{slot['service_id']}:{slot['resource_id']}:{slot['start_at']}"


def _select_offered_slot(*, conversation: BotConversation, text: str) -> dict[str, Any] | None:
    slots = ((conversation.metadata_json or {}).get(BOOKING_META_KEY) or {}).get("offered_slots") or []
    if not slots:
        return None
    normalized = (text or "").strip().lower()
    own = (conversation.bot.settings_json or {}).get("auto_crm_pipeline") or {}
    if own.get("creation_policy") == "automatic" or own.get("mode") == "customer_actions":
        # A number in a price/date/question/negation is not consent to book.
        from apps.conversations.booking_reply import explicit_option
        number = explicit_option(normalized)
        if number and number <= len(slots):
            return slots[number - 1]
        return None
    index_match = re.search(r"\b(?:вариант\s*)?([1-8])\b", normalized)
    if index_match:
        index = int(index_match.group(1)) - 1
        if 0 <= index < len(slots):
            return slots[index]
    if any(word in normalized for word in ["первый", "первое", "1-й"]):
        return slots[0]
    if len(slots) == 1 and normalized in {"да", "ок", "окей", "подходит", "подтверждаю"}:
        return slots[0]

    time_matches = set(re.findall(r"\b([01]?\d|2[0-3])[:.]([0-5]\d)\b", normalized))
    if not time_matches:
        return None
    matched = []
    for slot in slots:
        try:
            start_at = datetime.fromisoformat(str(slot["start_at"]))
        except (KeyError, ValueError, TypeError):
            continue
        local_start = timezone.localtime(start_at)
        if (str(local_start.hour), f"{local_start.minute:02d}") in time_matches or (f"{local_start.hour:02d}", f"{local_start.minute:02d}") in time_matches:
            matched.append(slot)
    return matched[0] if len(matched) == 1 else None


def _save_booking_meta(conversation: BotConversation, *, status: str, appointment: Appointment | None = None, slot=None, reason: str = "") -> None:
    metadata = dict(conversation.metadata_json or {})
    booking_meta = dict(metadata.get(BOOKING_META_KEY) or {})
    booking_meta.update(
        {
            "status": status,
            "appointment_id": appointment.id if appointment else booking_meta.get("appointment_id"),
            "selected_slot": slot or booking_meta.get("selected_slot"),
            "reason": reason,
            "updated_at": timezone.now().isoformat(),
        }
    )
    if status in {"intake_cancelled", "intake_expired"} or (
        status == "requires_staff" and (metadata.get(BOOKING_META_KEY) or {}).get("status") == "needs_intake"
    ):
        booking_meta.pop("selected_slot", None)
        booking_meta["offered_slots"] = []
    metadata[BOOKING_META_KEY] = booking_meta
    conversation.metadata_json = metadata
    conversation.save(update_fields=["metadata_json", "updated_at"])


def _appointment_source(channel: str) -> str:
    allowed = {choice[0] for choice in Appointment.Sources.choices}
    return channel if channel in allowed else Appointment.Sources.BOT
