from django.db import transaction
from rest_framework.exceptions import NotFound, PermissionDenied, ValidationError

from apps.businesses.access import Actions, Resources, assert_can, can
from apps.businesses.models import Business
from apps.core.domain_errors import DomainAPIException, InvalidTransition
from apps.scheduling.models import Appointment
from .appointment_access import appointment_service_scope, assert_assigned_medical_appointment
from .audit import write_patient_audit
from .clinical_identity import assert_verified_clinical_identity
from .record_numbering import numbering_available, pending_number
from .identity_crypto import MedicalDataUnavailable
from .models import DentalMedicalRecord, MedicalEncounter, MedicalEncounterRevision, PatientProfile
from .owner_reads import can_read_medical_as_owner, owner_medical_appointment
from .patient_selectors import patient_administration_access
from .role_access import assert_medical_branch_permission


class AppointmentPatientProfileRequired(DomainAPIException):
    status_code = 404
    error_code = "appointment_patient_profile_required"
    default_detail = "Patient data must be prepared before the encounter can start."


def identity_is_verified(patient):
    try:
        assert_verified_clinical_identity(patient)
    except InvalidTransition:
        return False
    return True


def read_appointment_patient_preparation(*, actor, business_id, appointment_id):
    appointment = Appointment.objects.select_related("business", "client").filter(
        appointment_service_scope(business_id),
        pk=appointment_id, business_id=business_id, client__business_id=business_id,
        branch__business_id=business_id,
        is_archived=False, client__is_archived=False,
        status__in=(Appointment.Statuses.CREATED, Appointment.Statuses.CONFIRMED, Appointment.Statuses.RESCHEDULED),
    ).first()
    if appointment is None:
        raise PermissionDenied()
    business = appointment.business
    assert_can(actor, business, Resources.APPOINTMENTS, Actions.VIEW, obj=appointment)
    assert_can(actor, business, Resources.CLIENTS, Actions.VIEW, obj=appointment.client)
    access = patient_administration_access(actor=actor, business_id=business.pk, branch_id=appointment.branch_id)
    patient = PatientProfile.objects.filter(business=business, client=appointment.client).first()
    if patient is None:
        return {"state": "profile_required", "can_prepare": access["actions"]["create"]}
    if not identity_is_verified(patient):
        return {"state": "identity_required", "can_prepare": access["actions"]["update"] or access["actions"]["approve"]}
    return {"state": "identity_ready", "can_prepare": False}


@transaction.atomic
def read_appointment_clinical_context(*, actor, business_id, appointment_id):
    if any(type(value) is not int or value <= 0 for value in (business_id, appointment_id)):
        raise ValidationError({"appointment": "Provide valid business and appointment identifiers."})
    business = Business.objects.select_for_update().filter(pk=business_id).first()
    if business is None:
        raise NotFound()
    owner_read = can_read_medical_as_owner(actor, business)
    context = None
    if owner_read:
        appointment = owner_medical_appointment(business, appointment_id)
        # The director may work as the assigned clinician. Other doctors' notes
        # retain their author; completed records follow the correction workflow.
        try:
            appointment, context = assert_assigned_medical_appointment(
                actor=actor, business=business, appointment_id=appointment_id)
        except PermissionDenied:
            context = None
    else:
        appointment, context = assert_assigned_medical_appointment(actor=actor, business=business, appointment_id=appointment_id)
    patient = PatientProfile.objects.select_for_update().filter(business=business, client_id=appointment.client_id).first()
    if patient is None:
        raise AppointmentPatientProfileRequired()
    record = DentalMedicalRecord.objects.filter(business=business, patient=patient, state="active").first()
    encounter = MedicalEncounter.objects.filter(business=business, patient=patient, appointment=appointment,
        branch=appointment.branch, record__business=business, record__patient=patient,
        primary_clinician__business=business).first()
    write_patient_audit(actor=actor, business=business, patient=patient, action="read", record=record)
    version = None
    if encounter:
        version = MedicalEncounterRevision.objects.filter(encounter=encounter, revision=encounter.revision).first()
        if version is None:
            raise MedicalDataUnavailable()
        write_patient_audit(actor=actor, business=business, patient=patient, action="read", encounter_version=version)
    verified = identity_is_verified(patient)

    def allowed(action):
        if context is None:
            return False
        try:
            assert_medical_branch_permission(actor, business, "medical_records", action, branch=appointment.branch)
        except PermissionDenied:
            return False
        return verified

    can_create, can_update = allowed("create"), allowed("update")

    def can_view_section(resource):
        if owner_read:
            return True
        try:
            assert_medical_branch_permission(actor, business, resource, "view", branch=appointment.branch)
        except PermissionDenied:
            return False
        return True

    if not verified:
        readiness = "identity_required"
    elif record is None:
        readiness = "record_required"
    elif encounter is None:
        readiness = "ready"
    else:
        readiness = "in_progress" if encounter.state == MedicalEncounter.States.DRAFT else "completed"
    save_draft = bool(can_update and context and record and encounter and encounter.state == "draft" and
                      encounter.primary_clinician_id == context.member_id and encounter.record_id == record.pk)
    return {"business_id": business.pk,
        "readiness": readiness,
        "patient": {"id": patient.pk, "client_id": patient.client_id, "full_name": appointment.client.full_name,
            "revision": patient.revision, "identity_status": patient.identity_status},
        "appointment": {"id": appointment.pk, "updated_at": appointment.updated_at, "branch_id": appointment.branch_id,
            "start_at": appointment.start_at, "end_at": appointment.end_at},
        "active_record": {"id": record.pk, "number": record.number, "opened_at": record.opened_at} if record else None,
        **({"reserved_number": pending_number(patient=patient)}
           if can_create and record is None and numbering_available() else {}),
        **({"director": True, "owner_read_only": context is None} if owner_read else {}),
        "encounter": {"id": encounter.pk, "revision": encounter.revision, "state": encounter.state,
            "version_id": version.pk, "started_at": encounter.started_at} if encounter else None,
        "sections": {"orders": bool(encounter and can_view_section("medical_prescriptions")),
                     "files": bool(encounter and record and can_view_section("medical_files"))},
        "actions": {"create_record": can_create and record is None,
            "open_encounter": can_create and record is not None and encounter is None,
            "save_draft": save_draft,
            "complete": save_draft and can(actor, business, Resources.APPOINTMENTS, Actions.UPDATE, obj=appointment).allowed}}
