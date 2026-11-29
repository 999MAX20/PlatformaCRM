from datetime import time, timedelta
import re
from apps.scheduling.availability import business_zone

from django.utils import timezone

from apps.scheduling.models import Resource
from apps.scheduling.services import get_available_slots
from apps.services.models import Service


def booking_search_window(messages, *, today, days):
    """Resolve supported local-time preferences from recent inbound turns."""
    latest = messages[0].casefold() if messages else ""
    offsets = [2] if "послезавтра" in latest else [1] if "завтра" in latest else [0] if "сегодня" in latest else range(days)
    weekdays_only = any(re.search(r"\b(?:по\s+будням|в\s+будни|в\s+будни[йе]\s+(?:день|дни)|weekdays)\b", text.casefold()) for text in messages)
    cutoff = next((match for text in messages if (match := re.search(
        r"\b(после|after)\s+([01]?\d|2[0-3])[:.]([0-5]\d)\b", text.casefold()))), None)
    after = time(int(cutoff[2]), int(cutoff[3])) if cutoff else None
    dates = [today + timedelta(days=offset) for offset in offsets]
    return [day for day in dates if not weekdays_only or day.weekday() < 5], after


def eligible_booking_starts(slots, *, after, zone, limit):
    now = timezone.now()
    return [slot for slot in slots if slot > now and (
        after is None or timezone.localtime(slot, zone).time() > after)][:limit]


def build_bot_scheduling_context(conversation, *, qualification=None, days=5, slots_per_resource=3, message_context=None, booking_only=False):
    from apps.branches.models import Branch
    if Branch.objects.filter(business=conversation.business).exists():
        from apps.branches.bot_context import build_branch_context
        return build_branch_context(conversation, qualification=qualification, days=days,
            slots_per_resource=slots_per_resource, message_context=message_context, booking_only=booking_only)
    business = conversation.business
    messages = (
        [message["text"] for message in reversed(message_context) if message["direction"] == "inbound"][:8]
        if message_context is not None else
        list(conversation.messages.filter(direction="inbound").order_by("-created_at", "-id").values_list("text", flat=True)[:8])
    )
    message_text = (messages[0] if messages else "").lower()
    services = list(Service.objects.filter(business=business, is_active=True).order_by("name")[:20])
    resources = list(Resource.objects.filter(business=business, is_active=True, resource_type=Resource.ResourceTypes.STAFF).order_by("name")[:20])

    matched_service = _match_service(services, message_text, qualification=qualification)
    if not matched_service:
        matched_service = _match_service(services, " ".join(messages[1:]).lower(), qualification=qualification)
    matched_resource = _remembered_resource(resources, messages)
    required_questions = _required_questions(matched_service=matched_service, matched_resource=matched_resource, resources=resources)
    booking_intent = getattr(qualification, "intent", None) == "appointment_request" if qualification else any(
        re.search(r"запис|брон|свободн.{0,12}(?:врем|окн)|слот|вариант|жазыл|бронда|бос.{0,12}уақыт|\bbook|appointment|available.{0,12}(?:time|slot)", message.casefold())
        for message in messages[:3])
    zone = business_zone(business)
    today = timezone.localtime(timezone.now(), zone).date()

    context = {
        "currency": business.currency,
        "timezone": business.timezone,
        "local_date": today.isoformat(),
        "services": [_service_payload(service) for service in services],
        "resources": [_resource_payload(resource) for resource in resources],
        "matched_service": _service_payload(matched_service) if matched_service else None,
        "matched_resource": _resource_payload(matched_resource) if matched_resource else None,
        "next_available_slots": [],
        "required_questions": required_questions,
        "booking_intent": booking_intent,
    }
    if booking_only and not booking_intent:
        # Prices remain available for questions; unrequested scheduling choices
        # must not steer every reply into a booking conversation.
        context.update(resources=[], matched_resource=None, required_questions=[])
        return context
    if not matched_service:
        return context

    slot_resources = [matched_resource] if matched_resource else resources[:5]
    if not slot_resources:
        context["required_questions"].append("Передать запрос администратору: активный специалист не найден.")
        return context

    dates, after = booking_search_window(messages, today=today, days=days)
    context["searched_dates"] = [day.isoformat() for day in dates]
    for slot_date in dates:
        for resource in slot_resources:
            try:
                slots = get_available_slots(business, matched_service, slot_date, resource=resource)
            except ValueError:
                continue
            for slot in eligible_booking_starts(slots, after=after, zone=zone, limit=slots_per_resource):
                context["next_available_slots"].append(
                    {
                        "service_id": matched_service.id,
                        "service_name": matched_service.name,
                        "resource_id": resource.id if resource else None,
                        "resource_name": resource.name if resource else "",
                        "duration_minutes": matched_service.duration_minutes,
                        "price_from": str(matched_service.price_from) if matched_service.price_from is not None else None,
                        "start_at": slot.isoformat(),
                        "end_at": (slot + timedelta(minutes=matched_service.duration_minutes)).isoformat(),
                    }
                )
    context["next_available_slots"] = sorted(context["next_available_slots"], key=lambda slot: slot["start_at"])[:8]
    if not context["next_available_slots"]:
        context["required_questions"].append("Предложить клиенту другой день: свободных окон для выбранной услуги/специалиста не найдено.")
    return context


def _match_service(services, message_text, *, qualification=None):
    qualification_service = (getattr(qualification, "service_name", "") or "").strip().lower()
    for service in services:
        if qualification_service and service.name.lower() == qualification_service:
            return service
    for service in services:
        if service.name.lower() in message_text:
            return service
    matches = [service for service in services if _name_matches(service.name, message_text)]
    if len(matches) == 1:
        return matches[0]
    if len(services) == 1:
        return services[0]
    return None


def _match_resource(resources, message_text):
    for resource in resources:
        if resource.name.lower() in message_text:
            return resource
    matches = [resource for resource in resources if _name_matches(resource.name, message_text)]
    if len(matches) == 1:
        return matches[0]
    return None


def _remembered_resource(resources, messages):
    for message in messages:
        text = message.casefold()
        if re.search(r"любо[йму]+.{0,15}(?:врач|специалист)|неважно.{0,15}(?:кто|врач)|any (?:doctor|specialist)|кез келген.{0,15}(?:дәрігер|маман)", text):
            return None
        matched = _match_resource(resources, text)
        if matched:
            return matched
    return None


def _name_matches(name, text):
    """Conservative inflection matching; ambiguous matches require clarification."""
    words = re.findall(r"[^\W_]+", text.lower())
    name_words = re.findall(r"[^\W_]+", name.lower())
    return bool(name_words) and all(
        any(word.startswith(part[:max(3, min(5, len(part) - 1))]) for word in words)
        for part in name_words
    )


def _required_questions(*, matched_service, matched_resource, resources):
    questions = []
    if not matched_service:
        questions.append("Уточнить услугу, на которую клиент хочет записаться.")
    if resources and not matched_resource:
        questions.append("Уточнить, нужен ли конкретный специалист/ресурс, или можно подобрать ближайшее свободное окно.")
    questions.append("Уточнить удобный день и время, если клиент не выбрал конкретный слот.")
    return questions


def _service_payload(service):
    return {
        "id": service.id,
        "name": service.name,
        "duration_minutes": service.duration_minutes,
        "price_from": str(service.price_from) if service.price_from is not None else "",
    }


def _resource_payload(resource):
    return {
        "id": resource.id,
        "name": resource.name,
        "resource_type": resource.resource_type,
    }
