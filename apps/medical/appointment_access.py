from dataclasses import dataclass

from django.db.models import F, Q
from rest_framework.exceptions import PermissionDenied

from apps.scheduling.models import Appointment, Resource
from .models import MedicalRoleAssignment, PatientProfile
from .role_access import assert_medical_branch_permission, assert_medical_role_permission


@dataclass(frozen=True)
class AppointmentMedicalBasis:
    appointment_id: int
    patient_id: int
    branch_id: int
    member_id: int


def appointment_service_scope(business_id, prefix=""):
    return (Q(**{prefix + "service__business_id": business_id}) |
            (Q(**{prefix + "service__isnull": True}) & ~Q(**{prefix + "booking_reason": ""})))


def _assigned_appointments(*, business, user_id, with_completed=False):
    states = (Appointment.Statuses.CREATED, Appointment.Statuses.CONFIRMED, Appointment.Statuses.RESCHEDULED)
    if with_completed:
        states += (Appointment.Statuses.COMPLETED,)
    return Appointment.objects.select_related("branch", "client").filter(
        appointment_service_scope(business.pk),
        business_id=business.pk,
        client__business_id=business.pk,
        branch__business_id=business.pk, resource__business_id=business.pk,
        resource__resource_type=Resource.ResourceTypes.STAFF,
        resource__linked_user_id=user_id, is_archived=False,
        status__in=states, end_at__gt=F("start_at"),
    )


def assigned_client_ids(*, actor, business):
    """The CRM doctor can read the patient of their own, visible appointment only.

    This filters an existing clients.view grant. It confers neither clinical
    access to a chart nor any right to edit, including on completed visits.
    """
    from apps.branches.access import accessible_branches
    from apps.businesses.access import can
    from apps.businesses.capabilities import resource_is_enabled
    from apps.core.domain_errors import ModuleDisabled

    if not resource_is_enabled(business, "appointments") or not can(actor, business, "appointments", "view").allowed:
        return []
    try:
        context = assert_medical_role_permission(actor, business, "medical_patients", "view")
    except (PermissionDenied, ModuleDisabled):
        return []
    if context.kind not in ("doctor", "head"):
        return []
    branches = accessible_branches(actor, business, active_only=True)
    if context.branch_ids is not None:
        branches = branches.filter(pk__in=context.branch_ids)
    visits = _assigned_appointments(business=business, user_id=actor.pk, with_completed=True)
    return visits.filter(branch__in=branches).order_by().values("client_id")


def assert_assigned_medical_appointment(*, actor, business, appointment_id,
                                        resource="medical_records", action="view"):
    """Validate the assigned clinician before resolving a medical patient from a booking."""
    context = assert_medical_role_permission(actor, business, resource, action)
    if context.kind not in (MedicalRoleAssignment.Kinds.DOCTOR, MedicalRoleAssignment.Kinds.HEAD):
        raise PermissionDenied()
    if type(appointment_id) is not int:
        raise PermissionDenied()
    appointment = _assigned_appointments(business=business, user_id=context.user_id).filter(pk=appointment_id).first()
    if appointment is None:
        raise PermissionDenied()
    current = assert_medical_branch_permission(actor, business, resource, action, branch=appointment.branch)
    if current.kind not in (MedicalRoleAssignment.Kinds.DOCTOR, MedicalRoleAssignment.Kinds.HEAD):
        raise PermissionDenied()
    return appointment, current


def assert_appointment_medical_basis(*, actor, business, patient_id, appointment_id,
                                     resource="medical_records", action="view"):
    """One access prerequisite, not a clinical read, write permission or audit boundary."""
    if type(patient_id) is not int:
        raise PermissionDenied()
    appointment, context = assert_assigned_medical_appointment(actor=actor, business=business,
        appointment_id=appointment_id, resource=resource, action=action)
    if not PatientProfile.objects.filter(pk=patient_id, business_id=business.pk,
            client_id=appointment.client_id, client__business_id=business.pk).exists():
        raise PermissionDenied()
    return AppointmentMedicalBasis(appointment.pk, patient_id, appointment.branch_id, context.member_id)
