import re

from django.db import transaction
from django.db.models import Q
from django.utils import timezone
from rest_framework.exceptions import PermissionDenied

from apps.businesses.access import Actions, Resources, assert_can
from apps.businesses.capabilities import assert_resource_enabled
from apps.businesses.models import Business
from apps.scheduling.models import Appointment
from apps.scheduling.plan_selectors import readable_plan_steps, readable_plans
from .appointment_access import assert_assigned_medical_appointment
from .appointment_context import AppointmentPatientProfileRequired
from .audit import write_patient_audit
from .clinical_plan_links import patient_visit_steps
from .encounter_content import read_encounter_revision
from .identity_crypto import MedicalDataUnavailable
from .models import MedicalEncounter, MedicalEncounterRevision, PatientProfile


HISTORY_LIMIT = 12
SECTION_LIMIT = 3
PLAN_STEP_LIMIT = 8
BOOKING_MARKER = re.compile(r"(?:Created from inbox conversation|Customer selected option in Inbox message|Создан из диалога) #\d+", re.I)
OPEN_APPOINTMENTS = (Appointment.Statuses.CREATED, Appointment.Statuses.CONFIRMED, Appointment.Statuses.RESCHEDULED)


def _excerpt(value):
    text = value.strip()
    return text if len(text) <= 600 else text[:599].rstrip() + "…"


def _current_content(encounter, actor, business, patient):
    version = MedicalEncounterRevision.objects.filter(encounter=encounter, revision=encounter.revision).first()
    if version is None:
        raise MedicalDataUnavailable()
    write_patient_audit(actor=actor, business=business, patient=patient, action="read", encounter_version=version)
    return read_encounter_revision(version)["content"], version.pk


def _history_entry(encounter, version_id, text):
    return {"text": text, "date": encounter.ended_at,
            "appointment_id": encounter.appointment_id, "version_id": version_id}


def _performed(content):
    items = content.get("procedure_items", [])
    if not items:
        return _excerpt(content.get("procedures", ""))
    labels = [item["service_name"] + (f" ({', '.join(map(str, item['teeth']))})" if item["teeth"] else "")
              for item in items[:4]]
    if len(items) > len(labels):
        labels.append("…")
    return _excerpt("\n".join(labels))


def _active_plan_steps(actor, business, patient):
    allowed = readable_plan_steps(business=business, actor=actor)
    plans = readable_plans(business=business, actor=actor).filter(client_id=patient.client_id)
    steps = patient_visit_steps(business_id=business.pk, client_id=patient.client_id).filter(
        pk__in=allowed.values("pk"), plan_id__in=plans.values("pk"),
        plan__is_archived=False, plan__terminated_at__isnull=True, removed_at__isnull=True,
    ).filter(Q(appointment__isnull=True) | Q(appointment__status__in=OPEN_APPOINTMENTS,
                                             appointment__is_archived=False, appointment__service__business=business))
    rows = list(steps.select_related("service", "appointment__service").order_by("-plan_id", "position", "pk")[:PLAN_STEP_LIMIT + 1])
    return [{"plan_id": step.plan_id, "step_id": step.pk,
             "text": (step.appointment.service if step.appointment_id else step.service).name,
             "date": step.appointment.start_at if step.appointment_id else None}
            for step in rows[:PLAN_STEP_LIMIT]], len(rows) > PLAN_STEP_LIMIT


@transaction.atomic
def read_previsit_summary(*, actor, business_id, appointment_id):
    business = Business.objects.select_for_update().filter(pk=business_id).first()
    if business is None:
        raise PermissionDenied()
    assert_resource_enabled(business, Resources.AI_ASSISTANT)
    assert_can(actor, business, Resources.AI_ASSISTANT, Actions.SUGGEST)
    appointment, _ = assert_assigned_medical_appointment(actor=actor, business=business, appointment_id=appointment_id)
    assert_can(actor, business, Resources.APPOINTMENTS, Actions.VIEW, obj=appointment)
    if appointment.client.is_archived:
        raise PermissionDenied()
    patient = PatientProfile.objects.select_for_update().filter(business=business, client=appointment.client).first()
    if patient is None:
        raise AppointmentPatientProfileRequired()
    write_patient_audit(actor=actor, business=business, patient=patient, action="read")

    draft = MedicalEncounter.objects.filter(business=business, patient=patient, appointment=appointment,
                                             state=MedicalEncounter.States.DRAFT).first()
    complaints = ""
    if draft:
        content, _ = _current_content(draft, actor, business, patient)
        complaints = _excerpt(content.get("complaints", ""))
    notes = appointment.notes.strip()
    reason = {"text": complaints, "kind": "complaints"} if complaints else (
        {"text": _excerpt(notes), "kind": "booking"} if notes and not BOOKING_MARKER.fullmatch(notes) else None)

    prior = MedicalEncounter.objects.filter(business=business, patient=patient, state=MedicalEncounter.States.FINALIZED,
        ended_at__lte=min(appointment.start_at, timezone.now())).exclude(appointment=appointment).order_by("-ended_at", "-pk")
    encounters = list(prior[:HISTORY_LIMIT + 1])
    procedures, allergies, noted_allergies = [], [], set()
    for encounter in encounters[:HISTORY_LIMIT]:
        content, version_id = _current_content(encounter, actor, business, patient)
        performed = _performed(content)
        if performed:
            procedures.append(_history_entry(encounter, version_id, performed))
        allergy = content.get("allergies", "").strip()
        if allergy and allergy.casefold() not in noted_allergies:
            noted_allergies.add(allergy.casefold())
            allergies.append(_history_entry(encounter, version_id, _excerpt(allergy)))
    section_more = len(procedures) > SECTION_LIMIT or len(allergies) > SECTION_LIMIT
    plan_steps, plans_more = _active_plan_steps(actor, business, patient)
    return {"appointment_id": appointment.pk, "appointment_date": appointment.start_at, "reason": reason,
            "procedures": procedures[:SECTION_LIMIT], "allergies": allergies[:SECTION_LIMIT],
            "history_more": section_more or len(encounters) > HISTORY_LIMIT,
            "plan_steps": plan_steps, "plans_more": plans_more}
