from datetime import datetime, time, timedelta

from django.db import transaction
from django.db.models import F, Prefetch
from django.utils import timezone
from rest_framework.exceptions import PermissionDenied, ValidationError

from apps.branches.access import accessible_branches
from apps.businesses.models import Business, BusinessMember
from apps.scheduling.availability import business_zone
from apps.scheduling.models import AppointmentResource
from .assistant_access import assert_assistant_appointment_basis
from .assistant_context import assistant_management_context
from .assistant_lifecycle import appointment_basis_end_reason
from .audit import write_patient_audit
from .models import AppointmentAssistant
from .role_access import assert_medical_branch_permission, assert_medical_role_permission


def _pagination(before_id, limit):
    if (type(limit) is not int or not 1 <= limit <= 50 or
            (before_id is not None and (type(before_id) is not int or before_id <= 0))):
        raise ValidationError({"pagination": "Provide a valid cursor and a limit from 1 to 50."})


@transaction.atomic
def list_assistant_candidates(*, actor, business_id, patient_id, appointment_id, before_id=None, limit=20, query=""):
    _pagination(before_id, limit)
    if not isinstance(query, str) or len(query) > 100:
        raise ValidationError({"query": "Provide at most 100 characters."})
    actor, business, patient, appointment, primary = assistant_management_context(actor=actor,
        business_id=business_id, patient_id=patient_id, appointment_id=appointment_id)
    open_members = AppointmentAssistant.objects.filter(business=business, appointment=appointment,
        state__in=["pending", "active"]).values("assistant_id")
    members = BusinessMember.objects.select_related("user").filter(business=business, is_active=True,
        user__is_active=True, staff_position="assistant").exclude(user_id=actor.pk).exclude(pk=primary.pk).exclude(pk__in=open_members)
    if query.strip():
        members = members.filter(user__full_name__icontains=query.strip())
    if before_id is not None:
        members = members.filter(pk__lt=before_id)
    page = list(members.order_by("-pk")[:limit + 1])
    rows = []
    for member in page[:limit]:
        try:
            recipient = assert_medical_branch_permission(member.user, business, "medical_records", "view", branch=appointment.branch)
        except PermissionDenied:
            continue
        if recipient.kind == "assistant":
            rows.append({"member_id": member.pk, "name": member.user.full_name})
    write_patient_audit(actor=actor, business=business, patient=patient, action="read")
    return {"results": rows, "appointment_updated_at": appointment.updated_at,
            "next_before_id": page[limit - 1].pk if len(page) > limit else None}


@transaction.atomic
def list_appointment_assistants(*, actor, business_id, appointment_id, patient_id=None, before_id=None, limit=20):
    _pagination(before_id, limit)
    actor, business, patient, appointment, _ = assistant_management_context(actor=actor,
        business_id=business_id, patient_id=patient_id, appointment_id=appointment_id)
    items = AppointmentAssistant.objects.select_related("assistant__user", "invited_by").filter(
        business=business, appointment=appointment, patient=patient, assistant__business=business)
    if before_id is not None:
        items = items.filter(pk__lt=before_id)
    page = list(items.order_by("-pk")[:limit + 1])
    write_patient_audit(actor=actor, business=business, patient=patient, action="read")
    return {"results": [{"id": item.pk, "member_id": item.assistant_id,
        "name": item.assistant.user.full_name, "state": item.state, "revision": item.revision,
        "invited_at": item.invited_at, "accepted_at": item.accepted_at, "closed_at": item.closed_at,
        "inviter_name": item.invited_by.full_name} for item in page[:limit]],
        "appointment_updated_at": appointment.updated_at, "patient_id": patient.pk,
        "next_before_id": page[limit - 1].pk if len(page) > limit else None}


def _my_assistant_invitations(actor, business_id):
    if type(business_id) is not int or business_id <= 0:
        raise ValidationError({"business": "Provide a valid business identifier."})
    business = Business.objects.select_for_update().filter(pk=business_id).first()
    if business is None:
        raise PermissionDenied()
    role = assert_medical_role_permission(actor, business, "medical_records", "view")
    if role.kind != "assistant":
        raise PermissionDenied()
    branches = accessible_branches(actor, business).filter(is_active=True, archived_at__isnull=True)
    if not role.all_branches:
        branches = branches.filter(pk__in=role.branch_ids)
    items = AppointmentAssistant.objects.select_related("branch", "appointment__resource", "patient",
        "primary_clinician__user", "invited_by").filter(business=business, assistant_id=role.member_id,
        assistant__user_id=role.user_id, branch_id__in=branches.values("pk"),
        appointment__business=business, patient__business=business, patient__client__business=business,
        primary_clinician__business=business)
    return business, items


@transaction.atomic
def list_my_assistant_invitations(*, actor, business_id, before_id=None, limit=20):
    _pagination(before_id, limit)
    business, items = _my_assistant_invitations(actor, business_id)
    if before_id is not None:
        items = items.filter(pk__lt=before_id)
    page = list(items.order_by("-pk")[:limit + 1])
    rows = []
    for item in page[:limit]:
        can_accept, can_open = False, False
        if item.state == "pending" and item.invited_at <= timezone.now() and appointment_basis_end_reason(item) is None:
            try:
                primary = assert_medical_branch_permission(item.primary_clinician.user, business,
                    "medical_records", "view", branch=item.branch)
                can_accept = primary.kind in ("doctor", "head")
            except PermissionDenied:
                pass
        if item.state == "active":
            try:
                assert_assistant_appointment_basis(actor=actor, business=business, patient_id=item.patient_id,
                    appointment_id=item.appointment_id, invitation_id=item.pk)
                can_open = True
            except PermissionDenied:
                pass
        rows.append({"id": item.pk, "state": item.state, "revision": item.revision,
            "branch_name": item.branch.name, "clinician_name": item.primary_clinician.user.full_name,
            "inviter_name": item.invited_by.full_name, "start_at": item.appointment.start_at,
            "invited_at": item.invited_at, "can_accept": can_accept, "can_open": can_open})
    return {"results": rows, "next_before_id": page[limit - 1].pk if len(page) > limit else None}


def _assigned_calendar_items(actor, business, invitations, start, end):
    rooms = AppointmentResource.objects.filter(resource__business=business,
        resource__branch_id=F("appointment__branch_id"), resource__resource_type="room",
        resource__is_active=True, resource__retired_at__isnull=True).select_related("resource").order_by("resource_id")
    appointments = invitations.filter(state="active", appointment__start_at__gte=start, appointment__start_at__lt=end,
        appointment__is_archived=False, appointment__status__in=("created", "confirmed", "rescheduled"))
    appointments = appointments.prefetch_related(Prefetch("appointment__reserved_resources", queryset=rooms,
        to_attr="preparation_rooms")).order_by("appointment__start_at", "pk")
    for item in appointments.iterator(chunk_size=20):
        try:
            assert_assistant_appointment_basis(actor=actor, business=business, patient_id=item.patient_id,
                appointment_id=item.appointment_id, invitation_id=item.pk)
        except PermissionDenied:
            continue
        yield item


@transaction.atomic
def list_assistant_preparation(*, actor, business_id, period="today"):
    business, invitations = _my_assistant_invitations(actor, business_id)
    zone = business_zone(business)
    now = timezone.now()
    day = timezone.localdate(now, zone) + timedelta(days=int(period == "tomorrow"))
    start = max(now, datetime.combine(day, time.min, tzinfo=zone))
    end = datetime.combine(day + timedelta(days=1), time.min, tzinfo=zone)
    rows = []
    for item in _assigned_calendar_items(actor, business, invitations, start, end):
        if len(rows) == 12:
            return {"day": day, "results": rows, "has_more": True}
        write_patient_audit(actor=actor, business=business, patient=item.patient, action="read")
        rows.append({"invitation_id": item.pk, "start_at": item.appointment.start_at, "branch_name": item.branch.name,
            "clinician_name": item.primary_clinician.user.full_name,
            "rooms": [reservation.resource.name for reservation in item.appointment.preparation_rooms]})
    return {"day": day, "results": rows, "has_more": False}


@transaction.atomic
def list_assistant_schedule(*, actor, business_id, day):
    business, invitations = _my_assistant_invitations(actor, business_id)
    zone = business_zone(business)
    start = datetime.combine(day, time.min, tzinfo=zone)
    end = datetime.combine(day + timedelta(days=1), time.min, tzinfo=zone)
    rows = []
    for item in _assigned_calendar_items(actor, business, invitations, start, end):
        write_patient_audit(actor=actor, business=business, patient=item.patient, action="read")
        rows.append({
            "invitation_id": item.pk,
            "start_at": item.appointment.start_at, "end_at": item.appointment.end_at,
            "status": item.appointment.status, "branch_name": item.branch.name,
            "clinician_name": item.primary_clinician.user.full_name,
            "rooms": [{"id": reservation.resource_id, "name": reservation.resource.name}
                      for reservation in item.appointment.preparation_rooms],
        })
    return {"day": day, "results": rows}
