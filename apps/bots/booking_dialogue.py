"""Read-only follow-ups to the most recent verified booking offer, shared by preview and Inbox."""
import re
from datetime import datetime, timedelta

from django.utils import timezone
from rest_framework.exceptions import APIException, ValidationError

from apps.bots.customer_language import customer_reply_language
from apps.bots.customer_intent import PRICE_QUESTION, public_topics
from apps.bots.models import BotMessage
from apps.bots.readiness import automatic_booking_unavailable
from apps.bots.scheduling_context import DATE_ISO, DATE_RELATIVE, DATE_TEXT, TIME_TEXT, booking_search_window
from apps.branches.bot_context import public_branches, selection_from_text
from apps.branches.models import Branch
from apps.branches.schedule import booking_terms
from apps.businesses.access import Resources
from apps.businesses.capabilities import resource_is_enabled
from apps.conversations.appointment_requests import appointment_request_kind
from apps.conversations.booking import append_booking_offer
from apps.conversations.booking_reply import ambiguous_option, explicit_option, interrupt_offer
from apps.scheduling.availability import business_zone, get_available_slots
from apps.scheduling.models import Resource
from apps.services.models import Service


def _current_options(conversation, config, offer, fingerprint):
    """Use server metadata or the verified preview token, never options from chat prose."""
    if not (offer and config.enabled and config.mode == "customer_actions" and config.auto_send_reply
            and config.create_appointment and resource_is_enabled(conversation.business, Resources.APPOINTMENTS)):
        return []
    if conversation.pk is None:
        if offer.get("configuration") != fingerprint:
            return []
        return [offer["selected_slot"]] if offer.get("selected_slot") else offer.get("slots", [])
    if (offer.get("runtime_fingerprint") != fingerprint or not offer.get("offered_slots")
            or offer.get("status") in {"booked", "requires_staff", "intake_expired"}):
        return []
    if not conversation.messages.filter(pk=offer.get("offer_message_id"), direction="outbound",
            status=BotMessage.Statuses.SENT, created_at__gt=timezone.now() - timedelta(hours=1)).exists():
        return []
    if offer.get("status") == "needs_intake":
        return [offer["selected_slot"]] if offer.get("selected_slot") in offer["offered_slots"] else []
    return offer["offered_slots"]


def follow_up(conversation, config, offer, fingerprint, text, *, pending, collecting, single=True):
    """Resolve the same turn before either channel attempts intake or calls a model."""
    conversation._booking_options = ()
    interruption = interrupt_offer(text, pending=pending)
    if not pending or not single or interruption == "declined":
        return interruption, None
    options = _current_options(conversation, config, offer, fingerprint)
    if not options:
        return interruption, None
    preference = ""
    if collecting:
        # Never send a private intake message to a provider, even if it seems conversational.
        choice = explicit_option(text)
        if choice:
            slots = offer.get("slots" if conversation.pk is None else "offered_slots", [])
            return ("", None) if choice <= len(slots) else ("changed", None)
        if ambiguous_option(text):
            return "changed", None
        if re.search(r"\b(?:попозже|позднее|later|кейінірек)\b", text.casefold()):
            preference = "later"
        elif re.search(r"\b(?:пораньше|раньше|earlier|ертерек)\b", text.casefold()):
            preference = "earlier"
    if updated := revise_time(conversation, config, options, text, preference=preference):
        return "", updated
    if not collecting and conversation.bot.settings_json.get("memory_enabled", True):
        conversation._booking_options = options
        return "", None
    return interruption, None


def offered_slot_available(conversation, slot):
    """Revalidate an exact offered choice before asking for private details or quoting its price."""
    business = conversation.business
    service = Service.objects.filter(pk=slot["service_id"], business=business, is_active=True, is_archived=False).first()
    resource = Resource.objects.filter(pk=slot["resource_id"], business=business, resource_type="staff",
                                       is_active=True, retired_at__isnull=True).first()
    branch = public_branches(conversation).filter(pk=slot.get("branch_id")).first() if slot.get("branch_id") else None
    if not service or not resource or (slot.get("branch_id") and not branch):
        return False
    if branch is None and Branch.objects.filter(business=business).exists():
        return False
    start = datetime.fromisoformat(slot["start_at"])
    if start <= timezone.now():
        return False
    try:
        _, duration, price = booking_terms(business, service, resource, branch)
        if duration != slot.get("duration_minutes") or (str(price) if price is not None else None) != slot.get("price_from"):
            return False
        return start in get_available_slots(business, service, start.astimezone(business_zone(business)).date(),
                                            resource=resource, branch=branch)
    except (ValueError, ValidationError):
        return False


def _available(conversation, slots, day, text):
    """Re-read terms and calendar. A choice of doctor/branch stays scoped to that offer."""
    business = conversation.business
    branches = list(public_branches(conversation))
    location = selection_from_text(text, branches)
    has_branches = bool(branches) or Branch.objects.filter(business=business).exists()
    now = timezone.now()
    result = []
    checked = set()
    for slot in slots:
        branch_id = slot.get("branch_id")
        keys = slot["service_id"], slot["resource_id"], branch_id
        if keys in checked or location not in {None, "any", branch_id}:
            continue
        checked.add(keys)
        branch = next((item for item in branches if item.pk == branch_id), None)
        if branch is None and (has_branches or branch_id):
            continue
        service = Service.objects.filter(business=business, pk=keys[0], is_active=True, is_archived=False).first()
        doctor = Resource.objects.filter(business=business, pk=keys[1], resource_type="staff",
                                         is_active=True, retired_at__isnull=True).first()
        if not service or not doctor:
            continue
        try:
            _, duration, price = booking_terms(business, service, doctor, branch)
            times = get_available_slots(business, service, day, resource=doctor, branch=branch)
        except (APIException, ValueError):
            continue
        for start in times:
            if start > now:
                result.append((start, {
                    "service_id": service.pk, "service_name": service.name,
                    "resource_id": doctor.pk, "resource_name": doctor.name,
                    "branch_id": branch_id, "branch_name": branch.name if branch else "",
                    "branch_address": branch.address if branch else "",
                    "start_at": start.isoformat(), "end_at": (start + timedelta(minutes=duration)).isoformat(),
                    "duration_minutes": duration, "price_from": str(price) if price is not None else None,
                }))
    return sorted(result, key=lambda pair: pair[0])


def revise_time(conversation, config, options, text, *, preference=""):
    """Search, never book. Private intake input is processed locally and never sent to a model."""
    if not options or appointment_request_kind(text, allow_short=False):
        return None
    normalized = text.casefold()
    times = list(TIME_TEXT.finditer(normalized))
    if ((not preference and len(times) != 1) or len(times) > 1 or PRICE_QUESTION.search(text)
            or public_topics(normalized) or times and re.search(r"\b(?:не|вместо|not|instead of|емес)\b", normalized)):
        return None
    if automatic_booking_unavailable(conversation, config):
        return None
    zone = business_zone(conversation.business)
    if preference.startswith("option:"):
        index = int(preference[-1]) - 1
        if index >= len(options):
            return None
        options = [options[index]]
        preference = datetime.fromisoformat(options[0]["start_at"]).astimezone(zone).strftime("%H:%M")
    original = [datetime.fromisoformat(item["start_at"]).astimezone(zone) for item in options]
    today = timezone.localdate(timezone=zone)
    dates, after, exact = booking_search_window([normalized, preference], today=today, days=1)
    if not any(pattern.search(normalized) for pattern in (DATE_ISO, DATE_TEXT, DATE_RELATIVE)):
        dates = sorted({stamp.date() for stamp in original if stamp.date() >= today})
    if len(dates) != 1:
        return None
    day = dates[0]
    available = _available(conversation, options, day, text)
    language = customer_reply_language(conversation)
    intro = ""
    if preference == "later" or after:
        cutoff = after or max(original).time()
        matches = [pair for pair in available if pair[0].astimezone(zone).time() > cutoff]
    elif preference == "earlier":
        matches = [pair for pair in available if pair[0].astimezone(zone).time() < min(original).time()][-3:]
    elif exact:
        requested = datetime.combine(day, exact, tzinfo=zone)
        matches = [pair for pair in available if pair[0] == requested]
        if not matches and available:
            nearest = sorted(available, key=lambda pair: abs(pair[0] - requested))[:3]
            matches = sorted(nearest, key=lambda pair: pair[0])
            intro = {"ru": f"На {day:%d.%m} в {exact:%H:%M} свободного времени нет. Подойдёт что-то из ближайших вариантов?",
                     "en": f"{day:%d.%m} at {exact:%H:%M} is unavailable. Would any of these nearby times work?",
                     "kk": f"{day:%d.%m} күні {exact:%H:%M} бос емес. Жақын уақыттардың біреуі ыңғайлы ма?"}[language]
    else:
        return None
    if not matches:
        intro = {"ru": "На это время свободных мест нет. Какой ещё день или время Вам подходит?",
                 "en": "That time isn't available. Would another day or time work for you?",
                 "kk": "Бұл уақыт бос емес. Басқа қай күн немесе уақыт ыңғайлы?"}[language]
    elif not intro:
        intro = {"ru": "Вам подходит это время?" if len(matches) == 1 else "Какое время Вам подходит?",
                 "en": "Would this work for you?" if len(matches) == 1 else "Which time works for you?",
                 "kk": "Бұл уақыт ыңғайлы ма?" if len(matches) == 1 else "Қай уақыт Сізге ыңғайлы?"}[language]
    text, slots = append_booking_offer(conversation, {"next_available_slots": [item for _, item in matches]},
                                       intro, max_chars=config.max_auto_reply_chars, enabled=True)
    if not text:
        return None
    return text, slots, None, "booking_time_changed"


def interpreted_search(conversation, config, decision, text):
    """A semantic reference may present a fresh offer. It cannot select or mutate anything."""
    qualification = decision.qualification
    if (decision.fixed_reply_code or decision.status == "safety_handoff" or not qualification
            or not qualification.booking_preference or qualification.confidence < 0.7
            or qualification.intent != "appointment_request" or qualification.request_kind != "business"
            or qualification.requires_human_review or qualification.is_fallback or qualification.directed_abuse):
        return None
    options = getattr(conversation, "_booking_options", ())
    return revise_time(conversation, config, options, text, preference=qualification.booking_preference)
