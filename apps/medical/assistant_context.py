from django.contrib.auth import get_user_model
from rest_framework.exceptions import NotFound, PermissionDenied, ValidationError

from apps.businesses.models import Business, BusinessMember
from apps.scheduling.models import Appointment, Resource
from .models import MedicalEncounter, PatientProfile
from .appointment_access import appointment_service_scope
from .role_access import assert_medical_branch_permission


def assistant_management_context(*, actor, business_id, patient_id, appointment_id):
    """Caller holds an atomic transaction for the shared scheduling Business lock."""
    identifiers = (business_id, appointment_id) if patient_id is None else (business_id, appointment_id, patient_id)
    if any(type(value) is not int or value <= 0 for value in identifiers):
        raise ValidationError({"invitation": "Provide valid identifiers."})
    if not actor or not actor.is_authenticated:
        raise PermissionDenied()
    actor = get_user_model().objects.filter(pk=actor.pk, is_active=True).first()
    business = Business.objects.select_for_update().filter(pk=business_id).first()
    if actor is None or business is None:
        raise PermissionDenied()
    # An appointment may carry a reason without a service. PostgreSQL cannot
    # lock the nullable side of the service join.
    appointment = Appointment.objects.select_for_update(of=("self", "branch", "resource")).select_related(
        "branch", "resource").filter(
        appointment_service_scope(business.pk), pk=appointment_id, business=business, branch__business=business,
        client__business=business, resource__business=business, resource__resource_type=Resource.ResourceTypes.STAFF,
        is_archived=False, status__in=["created", "confirmed", "rescheduled"]).first()
    if appointment is None or appointment.end_at <= appointment.start_at:
        raise PermissionDenied()
    permission = assert_medical_branch_permission(actor, business, "medical_participation", "create", branch=appointment.branch)
    if permission.kind != "head" and not (permission.kind == "doctor" and appointment.resource.linked_user_id == actor.pk):
        raise PermissionDenied()
    if MedicalEncounter.objects.filter(appointment=appointment).exclude(state="draft", ended_at__isnull=True).exists():
        raise PermissionDenied()
    primary = BusinessMember.objects.select_related("user").filter(business=business,
        user_id=appointment.resource.linked_user_id, is_active=True).first()
    if primary is None:
        raise PermissionDenied()
    clinician_role = assert_medical_branch_permission(primary.user, business, "medical_records", "view", branch=appointment.branch)
    if clinician_role.kind not in ("doctor", "head"):
        raise PermissionDenied()
    patients = PatientProfile.objects.filter(business=business, client_id=appointment.client_id)
    patient = (patients if patient_id is None else patients.filter(pk=patient_id)).first()
    if patient is None:
        if patient_id is None:
            raise NotFound()
        raise PermissionDenied()
    return actor, business, patient, appointment, primary
