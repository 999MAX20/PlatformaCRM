"""Read projections for data explicitly shared by a specific clinic doctor."""

from django.db import transaction
from django.db.models import F
from rest_framework.exceptions import NotFound, PermissionDenied

from apps.branches.access import accessible_branches
from apps.businesses.capabilities import resource_is_enabled
from apps.businesses.colleague_access import COLLEAGUE_SECTIONS, active_colleague_doctors
from apps.businesses.models import Business, BusinessMember
from apps.core.domain_errors import ModuleDisabled
from apps.payments.models import Payment
from apps.scheduling.models import Resource
from .audit import write_patient_audit
from .encounter_content import CLINICAL_FIELDS, read_encounter_revision
from .identity_crypto import MedicalDataUnavailable
from .models import MedicalEncounter, MedicalEncounterRevision
from .owner_reads import owner_medical_appointments
from .role_access import assert_medical_role_permission


def medical_reader(actor, business):
    try:
        context = assert_medical_role_permission(actor, business, "medical_records", "view")
    except (PermissionDenied, ModuleDisabled):
        return None
    return context if context.kind in {"doctor", "head"} else None


def colleague_visibility(actor, business, member):
    if (business.business_type != "dentistry" or not actor.is_active or actor.is_platform_user
            or not member or not member.colleague_access):
        return False
    allowed = _effective_grants(actor, business, member)
    return bool(allowed)


def _effective_grants(actor, business, member):
    rows = member.colleague_access
    sections = {section for section in COLLEAGUE_SECTIONS if any(row.get(section) for row in rows)}
    enabled = {section for section in sections if resource_is_enabled(business, section)}
    if "medical_records" in enabled and medical_reader(actor, business) is None:
        enabled.remove("medical_records")
    candidates = active_colleague_doctors(business).filter(
        pk__in=[row["member_id"] for row in rows],
    ).exclude(pk=member.pk).select_related("user")
    doctors = {doctor.pk: doctor for doctor in candidates}
    grants = {}
    for row in rows:
        permissions = [section for section in COLLEAGUE_SECTIONS if section in enabled and row.get(section)]
        if permissions and (doctor := doctors.get(row["member_id"])):
            grants[doctor.pk] = (doctor, permissions)
    return grants


def _appointments(business, doctor, branches):
    return owner_medical_appointments(business).filter(
        branch__in=branches, resource__resource_type=Resource.ResourceTypes.STAFF,
        resource__linked_user_id=doctor.user_id, is_archived=False, client__is_archived=False,
    )


def _payment_rows(business, appointments):
    return Payment.objects.filter(
        business=business, appointment__in=appointments, client__business=business,
        client_id=F("appointment__client_id"),
    ).order_by("-occurred_at", "-pk").values(
        "id", "appointment_id", "occurred_at", "amount", "currency", "kind", "method",
        patient=F("client__full_name"), branch=F("appointment__branch__name"),
    )


def _records(business, doctor, appointments):
    return MedicalEncounter.objects.filter(
        business=business, appointment__in=appointments, state=MedicalEncounter.States.FINALIZED,
        primary_clinician=doctor, branch_id=F("appointment__branch_id"),
        patient__business=business, patient__client_id=F("appointment__client_id"),
        record__business=business, record__patient_id=F("patient_id"),
    ).select_related("patient__client", "record")


@transaction.atomic
def read_colleague_data(actor, *, business_id, member_id=None, section=None, encounter_id=None, offset=0):
    business = Business.objects.select_for_update().filter(pk=business_id, business_type="dentistry").first()
    if business is None or not actor.is_active or actor.is_platform_user:
        raise PermissionDenied()
    member = BusinessMember.objects.filter(business=business, user=actor, is_active=True).first()
    if member is None or not member.colleague_access:
        raise PermissionDenied()
    grants = _effective_grants(actor, business, member)
    if not grants:
        raise PermissionDenied()
    if member_id is None:
        return {"doctors": [{"id": doctor.pk, "name": doctor.user.full_name or doctor.user.email, "sections": sections}
                            for doctor, sections in grants.values()]}

    choice = grants.get(member_id)
    if not choice or section not in choice[1]:
        raise PermissionDenied()
    doctor = choice[0]
    branches = accessible_branches(actor, business, active_only=True)
    if section == "medical_records":
        context = medical_reader(actor, business)
        if context is None:
            raise PermissionDenied()
        if not context.all_branches:
            branches = branches.filter(medical_assignments__pk=context.assignment_id)
    appointments = _appointments(business, doctor, branches)

    if section == "appointments":
        rows = appointments.order_by("-start_at", "-pk").values(
            "id", "start_at", "end_at", "status", patient=F("client__full_name"),
            branch_label=F("branch__name"), service_name=F("service__name"),
        )
        return _page(rows, offset)
    if section == "payments":
        page = _page(_payment_rows(business, appointments), offset)
        for row in page["results"]:
            row["amount"] = str(row["amount"])
        return page

    records = _records(business, doctor, appointments)
    if encounter_id is None:
        page = _page(records.order_by("-started_at", "-pk"), offset)
        result = []
        for exam in page["results"]:
            write_patient_audit(actor=actor, business=business, patient=exam.patient, action="read", record=exam.record)
            result.append({"id": exam.pk, "appointment_id": exam.appointment_id, "started_at": exam.started_at,
                           "patient": exam.patient.client.full_name, "record_number": exam.record.number})
        return {**page, "results": result}

    exam = records.filter(pk=encounter_id).first()
    if exam is None:
        raise NotFound()
    version = MedicalEncounterRevision.objects.filter(encounter=exam, revision=exam.revision).first()
    if version is None:
        raise MedicalDataUnavailable()
    write_patient_audit(actor=actor, business=business, patient=exam.patient, action="read", encounter_version=version)
    content = read_encounter_revision(version)["content"]
    return {"id": exam.pk, "patient": exam.patient.client.full_name, "record_number": exam.record.number,
            "revision": version.revision, "content": {key: content[key] for key in CLINICAL_FIELDS if key in content}}


def _page(queryset, offset):
    size = 25
    rows = list(queryset[offset:offset + size + 1])
    return {"results": rows[:size], "next_offset": offset + size if len(rows) > size else None}
