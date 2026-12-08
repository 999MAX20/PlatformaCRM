"""Reception waitlist and booking of a specific, explicitly accepted opening."""
from datetime import datetime, time, timedelta

from django.db import transaction
from django.db.models import Exists, OuterRef, Q
from django.shortcuts import get_object_or_404
from django.utils import timezone
from rest_framework.exceptions import PermissionDenied, ValidationError

from apps.branches.access import accessible_branches
from apps.branches.schedule import appointment_snapshot, booking_terms, room_shift_matches
from apps.businesses.access import Actions, Resources, assert_can, can, scope_queryset
from apps.businesses.capabilities import assert_resource_enabled
from apps.businesses.models import Business
from apps.businesses.profiles import profile_spec
from apps.clients.models import Client
from apps.core.audit import write_actor_audit_log
from apps.core.domain_errors import InvalidTransition, ScheduleConflict, TemporaryServiceFailure
from apps.core.models import AuditLog
from apps.core.permissions import user_can_access_business
from apps.services.models import Service

from .availability import appointment_duration_minutes, business_zone, validate_appointment_availability
from .models import Appointment, AppointmentResource, Resource, WaitlistEntry, WaitlistOffer
from .record_commands import create_record
from .record_workspace import PLANNED_STATUSES
from .services import reschedule_appointment


ACTIVE_OFFERS = (WaitlistOffer.States.OFFERED, WaitlistOffer.States.ACCEPTED)


def _business(actor, business_id, *, write=False):
    businesses = Business.objects.select_for_update() if write else Business.objects.all()
    business = get_object_or_404(businesses, pk=business_id, business_type="dentistry")
    if not actor.is_merchant_user or not user_can_access_business(actor, business) or profile_spec(business) is None:
        raise PermissionDenied()
    for resource in (Resources.APPOINTMENTS, Resources.CLIENTS):
        assert_resource_enabled(business, resource)
        assert_can(actor, business, resource, Actions.VIEW)
    if write:
        assert_can(actor, business, Resources.APPOINTMENTS, Actions.CREATE)
    return business


def _clients(business, actor):
    return scope_queryset(Client.objects.filter(business=business, is_archived=False), actor, business, Resources.CLIENTS)


def _entries(business, actor):
    return WaitlistEntry.objects.filter(business=business, branch__in=accessible_branches(actor, business, active_only=True),
        client_id__in=_clients(business, actor).order_by().values("pk")).select_related("client", "branch", "service", "resource")


def _visits(business, actor):
    return scope_queryset(Appointment.objects.filter(business=business, is_archived=False), actor, business, Resources.APPOINTMENTS)


def queue_entry(entry, *, booking_id=None, active_state=None, moved=False):
    state = ("moved" if moved else "booked") if entry.appointment_id else "closed" if entry.closed_at else active_state or "waiting"
    return {"id": entry.pk, "client": entry.client.full_name, "branch": entry.branch.name, "service": entry.service.name,
            "resource": entry.resource.name if entry.resource else None, "from_date": entry.from_date, "to_date": entry.to_date,
            "from_time": entry.from_time, "to_time": entry.to_time, "state": state,
            "appointment_id": booking_id}


def list_waitlist(actor, business_id, *, before=None):
    business = _business(actor, business_id)
    entries = _entries(business, actor)
    if before is not None:
        entries = entries.filter(pk__lt=before)
    rows = list(entries.order_by("-pk")[:51])
    visible_appointments = set(_visits(business, actor).filter(pk__in=[row.appointment_id for row in rows if row.appointment_id])
                               .values_list("pk", flat=True))
    states = dict(_visible_offers(business, actor, WaitlistOffer.objects.filter(
        entry_id__in=[row.pk for row in rows], state__in=ACTIVE_OFFERS, starts_at__gt=timezone.now()))
        .values_list("entry_id", "state"))
    moved_entries = set(WaitlistOffer.objects.filter(entry_id__in=[row.pk for row in rows],
        state=WaitlistOffer.States.BOOKED, source_appointment_id__in=visible_appointments).values_list("entry_id", flat=True))
    return {"items": [queue_entry(row, booking_id=row.appointment_id if row.appointment_id in visible_appointments else None,
                                   active_state=states.get(row.pk), moved=row.pk in moved_entries)
                      for row in rows[:50]], "next_before": rows[49].pk if len(rows) > 50 else None}


def _audit(actor, entry, kind, offer=None):
    metadata = {"kind": kind, "branch_id": entry.branch_id}
    if offer is not None:
        metadata.update(offer_id=offer.pk, cancelled_visit_id=offer.cancelled_visit_id)
        if offer.source_appointment_id:
            metadata["source_appointment_id"] = offer.source_appointment_id
    write_actor_audit_log(actor=actor, action=AuditLog.Actions.UPDATE if offer or entry.closed_at else AuditLog.Actions.CREATE,
                         instance=entry, metadata=metadata)


@transaction.atomic
def add_to_waitlist(actor, business_id, *, branch, client, service, resource=None, **preferences):
    business = _business(actor, business_id, write=True)
    branch = get_object_or_404(accessible_branches(actor, business, active_only=True), pk=branch)
    client = get_object_or_404(_clients(business, actor), pk=client)
    service = get_object_or_404(Service.objects.filter(business=business, is_active=True, is_archived=False), pk=service)
    resource = get_object_or_404(Resource.objects.filter(business=business, resource_type="staff", is_active=True,
                                 retired_at__isnull=True), pk=resource) if resource else None
    try:
        booking_terms(business, service, resource, branch)
    except ValueError as exc:
        raise ValidationError({"service": str(exc)}) from exc
    entry, created = WaitlistEntry.objects.get_or_create(business=business, branch=branch, client=client, service=service,
        closed_at=None, defaults={"created_by": actor, "resource": resource, **preferences})
    if not created and (entry.resource_id != getattr(resource, "pk", None) or
                        any(getattr(entry, key) != value for key, value in preferences.items())):
        raise InvalidTransition("An active entry already exists for this patient, branch and service.")
    if created:
        _audit(actor, entry, "waitlist_added")
    return entry, created


def _slot(business, actor, slot_id):
    return get_object_or_404(_visits(business, actor).filter(branch__in=accessible_branches(actor, business, active_only=True))
                             .select_related("branch", "resource", "service"), pk=slot_id)


def _visible_offers(business, actor, offers):
    visits = _visits(business, actor).order_by().values("pk")
    return offers.filter(cancelled_visit_id__in=visits).filter(
        Q(source_appointment__isnull=True) | Q(source_appointment_id__in=visits))


def _slot_terms(business, slot, source=None, *, allow_calendar_fetch=True):
    if slot.status != Appointment.Statuses.CANCELLED or slot.start_at <= timezone.now() or not slot.resource_id:
        raise ScheduleConflict()
    if not slot.service.is_active or slot.service.is_archived or not slot.resource.is_active or slot.resource.retired_at:
        raise ScheduleConflict()
    try:
        snapshot = appointment_snapshot(business, slot.service, slot.resource, slot.branch, appointment=source)
        if source is not None and snapshot["booked_price"] != source.booked_price:
            raise ScheduleConflict("The booked price would change.")
        duration = appointment_duration_minutes(source) if source is not None else snapshot["booked_duration_minutes"]
        starts = slot.start_at
        ends = starts + timedelta(minutes=duration)
        if ends > slot.end_at:
            raise ScheduleConflict()
        room = slot.reserved_resources.filter(resource__resource_type="room").values_list("resource_id", flat=True).first()
        busy = Appointment.objects.filter(business=business, is_archived=False, status__in=PLANNED_STATUSES,
                                          start_at__lt=ends, end_at__gt=starts)
        if source is not None:
            busy = busy.exclude(pk=source.pk)
        if busy.filter(resource_id=slot.resource_id).exists() or (
            room and AppointmentResource.objects.filter(resource_id=room, appointment__in=busy).exists()
        ):
            raise ScheduleConflict()
        if room:
            zone = business_zone(business)
            start, end = starts.astimezone(zone), ends.astimezone(zone)
            if (start.date() != end.date() or duration % 15 or start.minute % 15 or start.second or start.microsecond
                    or not room_shift_matches(slot.branch, slot.resource, room, start.date(), start.strftime("%H:%M"), end.strftime("%H:%M"))):
                raise ScheduleConflict()
        checked_end = validate_appointment_availability(business, slot.service, starts, resource=slot.resource,
            branch=slot.branch, duration_minutes=duration, room_id=room, exclude_appointment=source,
            allow_calendar_fetch=allow_calendar_fetch)
    except (ValueError, ValidationError) as exc:
        raise ScheduleConflict() from exc
    if checked_end != ends:
        raise ScheduleConflict()
    return starts, ends, room, snapshot["booked_price"]


def _matching_entries(business, actor, slot):
    start = slot.start_at.astimezone(business_zone(business))
    return (_entries(business, actor).filter(branch_id=slot.branch_id, service_id=slot.service_id, closed_at__isnull=True,
            from_date__lte=start.date(), to_date__gte=start.date())
            .filter(Q(resource__isnull=True) | Q(resource_id=slot.resource_id))
            .filter(Q(from_time__isnull=True) | Q(from_time__lte=start.time(), to_time__gt=start.time())))


def _patient_visits(entry):
    return Appointment.objects.filter(business_id=entry.business_id, client_id=entry.client_id,
                                      is_archived=False, status__in=PLANNED_STATUSES)


def _source_visit(business, actor, entry, slot):
    visits = list(_patient_visits(entry).filter(service_id=entry.service_id, start_at__gte=timezone.now())
                  .order_by("pk")[:2])
    if not visits:
        return None
    if (len(visits) != 1 or visits[0].branch_id != slot.branch_id or visits[0].resource_id != slot.resource_id
            or visits[0].start_at <= slot.start_at):
        raise InvalidTransition("No single later visit matches this opening.")
    source = visits[0]
    if not can(actor, business, Resources.APPOINTMENTS, Actions.VIEW, obj=source).allowed:
        raise PermissionDenied()
    assert_can(actor, business, Resources.APPOINTMENTS, Actions.RESCHEDULE, obj=source)
    return source


def _candidate_terms(business, entry, slot, source, *, allow_calendar_fetch=True):
    starts, ends, room, price = _slot_terms(business, slot, source, allow_calendar_fetch=allow_calendar_fetch)
    start, end = starts.astimezone(business_zone(business)), ends.astimezone(business_zone(business))
    visits = _patient_visits(entry).filter(start_at__lt=ends, end_at__gt=starts)
    if source is not None:
        visits = visits.exclude(pk=source.pk)
    if (start.date() != end.date() or (entry.to_time is not None and end.time() > entry.to_time) or visits.exists()):
        raise InvalidTransition("The patient no longer matches this opening.")
    return starts, ends, room, price


def _move_payload(appointment_id, starts, updated_at=None):
    return {"id": appointment_id, "start_at": starts, "updated_at": updated_at} if appointment_id else None


def offer_payload(offer):
    return {"id": offer.pk, "entry_id": offer.entry_id, "client": offer.entry.client.full_name, "state": offer.state,
            "start_at": offer.starts_at, "end_at": offer.ends_at, "consent_channel": offer.consent_channel,
            "source": _move_payload(offer.source_appointment_id, offer.source_start_at, offer.source_updated_at)}


def list_openings(actor, business_id, day):
    business = _business(actor, business_id)
    zone = business_zone(business)
    start = datetime.combine(day, time.min, tzinfo=zone)
    end = datetime.combine(day + timedelta(days=1), time.min, tzinfo=zone)
    eligible = _entries(business, actor).filter(branch_id=OuterRef("branch_id"), service_id=OuterRef("service_id"),
        closed_at__isnull=True, from_date__lte=day, to_date__gte=day)
    slots = (_visits(business, actor).filter(status=Appointment.Statuses.CANCELLED, resource__isnull=False,
                start_at__gte=max(start, timezone.now()), start_at__lt=end,
                branch__in=accessible_branches(actor, business, active_only=True))
             .filter(Exists(eligible)).select_related("branch", "resource", "service").order_by("start_at", "pk").distinct())
    active_entries = WaitlistOffer.objects.filter(state__in=ACTIVE_OFFERS, starts_at__gt=timezone.now())
    visible_entries = _entries(business, actor).order_by().values("pk")
    visible_active = _visible_offers(business, actor, active_entries.filter(entry_id__in=visible_entries))
    can_write = can(actor, business, Resources.APPOINTMENTS, Actions.CREATE).allowed
    result = []
    for slot in slots[:50]:
        active = visible_active.filter(cancelled_visit=slot).select_related("entry__client").first()
        if active is not None:
            starts, ends = active.starts_at, active.ends_at
            try:
                _check_offer(business, actor, active, slot, allow_calendar_fetch=False)
                available = True
            except (ScheduleConflict, TemporaryServiceFailure, InvalidTransition, PermissionDenied):
                available = False
            candidates = []
        else:
            if active_entries.filter(cancelled_visit=slot).exists():
                continue
            candidates = _opening_candidates(business, actor, slot, active_entries, can_move=can_write)
            if not candidates:
                continue
            starts, ends, available = slot.start_at, candidates[0]["end_at"], True
        result.append({"id": slot.pk, "branch": slot.branch.name, "resource": slot.resource.name, "service": slot.service.name,
                       "start_at": starts, "end_at": ends, "available": available, "candidates": candidates,
                       "offer": offer_payload(active) if active else None})
        if len(result) == 12:
            break
    return result


def _opening_candidates(business, actor, slot, active_entries, *, can_move):
    attempted = WaitlistOffer.objects.filter(cancelled_visit=slot).order_by().values("entry_id")
    entries = (_matching_entries(business, actor, slot).exclude(pk__in=attempted)
        .exclude(pk__in=active_entries.order_by().values("entry_id")).order_by("created_at", "pk"))
    candidates = []
    for entry in entries.iterator(chunk_size=50):
        try:
            source = _source_visit(business, actor, entry, slot)
            if source is not None and not can_move:
                continue
            _, ends, _, _ = _candidate_terms(business, entry, slot, source, allow_calendar_fetch=False)
        except (ScheduleConflict, TemporaryServiceFailure, InvalidTransition, PermissionDenied):
            continue
        candidates.append({"id": entry.pk, "client": entry.client.full_name, "end_at": ends,
            "source": _move_payload(source.pk, source.start_at, source.updated_at) if source is not None else None})
        if len(candidates) == 5:
            break
    return candidates


@transaction.atomic
def propose_opening(actor, business_id, entry_id, slot_id, source_appointment_id=None, source_updated_at=None):
    business = _business(actor, business_id, write=True)
    entry = get_object_or_404(_entries(business, actor).filter(closed_at__isnull=True), pk=entry_id)
    slot = _slot(business, actor, slot_id)
    now = timezone.now()
    entry.offers.filter(state__in=ACTIVE_OFFERS, starts_at__lte=now).update(state=WaitlistOffer.States.CLOSED, updated_at=now)
    previous = WaitlistOffer.objects.filter(entry=entry, cancelled_visit=slot).first()
    if previous is None and WaitlistOffer.objects.filter(Q(entry=entry) | Q(cancelled_visit=slot), state__in=ACTIVE_OFFERS).exists():
        raise InvalidTransition("The slot or patient already has a proposal.")
    if not _matching_entries(business, actor, slot).filter(pk=entry.pk).exists():
        raise InvalidTransition("The patient no longer matches this opening.")
    source = _source_visit(business, actor, entry, slot)
    if _source_version(source) != (source_appointment_id, source_updated_at):
        raise InvalidTransition("The current appointment changed. Reload the proposal.")
    if previous is not None:
        if previous.state not in ACTIVE_OFFERS:
            raise InvalidTransition("The slot or patient already has a proposal.")
        _check_offer(business, actor, previous, slot)
        return previous
    starts, ends, room, price = _candidate_terms(business, entry, slot, source)
    offer = WaitlistOffer.objects.create(entry=entry, cancelled_visit=slot, room_id=room, starts_at=starts, ends_at=ends,
        price=price, offered_by=actor, source_appointment=source, source_updated_at=source_updated_at,
        source_start_at=source.start_at if source is not None else None)
    _audit(actor, entry, "waitlist_offer_prepared", offer)
    return offer


def _offer(actor, business, offer_id):
    offers = WaitlistOffer.objects.filter(entry_id__in=_entries(business, actor).order_by().values("pk"))
    offer = get_object_or_404(_visible_offers(business, actor, offers).select_related("entry__client"), pk=offer_id)
    return offer, _slot(business, actor, offer.cancelled_visit_id)


def _source_version(source):
    return (source.pk, source.updated_at) if source is not None else (None, None)


def _check_offer(business, actor, offer, slot, *, allow_calendar_fetch=True):
    if not _matching_entries(business, actor, slot).filter(pk=offer.entry_id).exists():
        raise InvalidTransition("The patient no longer matches this opening.")
    source = _source_visit(business, actor, offer.entry, slot)
    if _source_version(source) != (offer.source_appointment_id, offer.source_updated_at):
        raise InvalidTransition("The current appointment changed. Prepare a new proposal.")
    terms = _candidate_terms(business, offer.entry, slot, source, allow_calendar_fetch=allow_calendar_fetch)
    if (offer.starts_at, offer.ends_at, offer.room_id, offer.price) != terms:
        raise ScheduleConflict("The agreed interval, room or booking terms have changed.")
    return source


@transaction.atomic
def record_waitlist_consent(actor, business_id, offer_id, channel):
    business = _business(actor, business_id, write=True)
    offer, slot = _offer(actor, business, offer_id)
    if offer.state == WaitlistOffer.States.ACCEPTED and offer.consent_channel == channel:
        _check_offer(business, actor, offer, slot)
        return offer
    if offer.state != WaitlistOffer.States.OFFERED or channel not in WaitlistOffer.Channels.values:
        raise InvalidTransition()
    _check_offer(business, actor, offer, slot)
    offer.state = WaitlistOffer.States.ACCEPTED
    offer.consent_at, offer.consent_by, offer.consent_channel = timezone.now(), actor, channel
    offer.save(update_fields=["state", "consent_at", "consent_by", "consent_channel", "updated_at"])
    _audit(actor, offer.entry, "waitlist_patient_consent_recorded", offer)
    return offer


@transaction.atomic
def close_waitlist_item(actor, business_id, *, entry_id=None, offer_id=None):
    business = _business(actor, business_id, write=True)
    if offer_id is not None:
        offer, _ = _offer(actor, business, offer_id)
        if offer.state == WaitlistOffer.States.CLOSED:
            return
        if offer.state not in ACTIVE_OFFERS:
            raise InvalidTransition()
        offer.state = WaitlistOffer.States.CLOSED
        offer.save(update_fields=["state", "updated_at"])
        _audit(actor, offer.entry, "waitlist_offer_closed", offer)
        return
    entry = get_object_or_404(_entries(business, actor), pk=entry_id)
    if entry.closed_at is None:
        entry.closed_at = timezone.now()
        entry.save(update_fields=["closed_at", "updated_at"])
        entry.offers.filter(state__in=ACTIVE_OFFERS).update(state=WaitlistOffer.States.CLOSED, updated_at=entry.closed_at)
        _audit(actor, entry, "waitlist_entry_closed")


@transaction.atomic
def book_waitlist_opening(actor, business_id, offer_id):
    business = _business(actor, business_id, write=True)
    offer, slot = _offer(actor, business, offer_id)
    entry = offer.entry
    if offer.state == WaitlistOffer.States.BOOKED:
        appointment = _slot(business, actor, entry.appointment_id)
        if offer.source_appointment_id:
            assert_can(actor, business, Resources.APPOINTMENTS, Actions.RESCHEDULE, obj=appointment)
        return appointment
    if offer.state != WaitlistOffer.States.ACCEPTED:
        raise InvalidTransition("Record the patient's consent before booking.")
    source = _check_offer(business, actor, offer, slot)
    if source is not None:
        appointment = reschedule_appointment(appointment=source, actor=actor, branch=slot.branch, resource=slot.resource,
            start_at=offer.starts_at, reason="waitlist", expected_updated_at=offer.source_updated_at,
            expected_end_at=offer.ends_at, room_id=offer.room_id)
    else:
        appointment = create_record(business=business, actor=actor, client=entry.client, branch=slot.branch,
            service=slot.service, resource=slot.resource, start_at=offer.starts_at, expected_price=offer.price,
            expected_duration_minutes=int((offer.ends_at - offer.starts_at).total_seconds() // 60),
            calendar_booking={"room": offer.room_id, "end_at": offer.ends_at} if offer.room_id else None)
    entry.appointment = appointment
    entry.closed_at = timezone.now()
    entry.save(update_fields=["appointment", "closed_at", "updated_at"])
    offer.state = WaitlistOffer.States.BOOKED
    offer.save(update_fields=["state", "updated_at"])
    _audit(actor, entry, "waitlist_offer_moved" if source is not None else "waitlist_offer_booked", offer)
    return appointment
