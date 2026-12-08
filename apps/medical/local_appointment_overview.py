from django.conf import settings
from django.db import transaction
from django.db.models import Q
from rest_framework.exceptions import NotFound

from apps.branches.access import accessible_branches
from apps.businesses.access import Actions, Resources, assert_can, get_membership
from apps.businesses.capabilities import assert_resource_enabled
from apps.businesses.models import Business
from apps.scheduling.models import Appointment

from .audit import write_patient_audit
from .models import AppointmentAssistant, MedicalDocument, PatientProfile


def can_read_local_appointment_overview(actor, business):
    member_id = settings.DEV_APPOINTMENT_OVERVIEW_MEMBER_ID
    database = settings.DATABASES["default"]
    if not (member_id > 0 and settings.DEBUG and settings.ENVIRONMENT == "local"
            and (database["ENGINE"] == "django.db.backends.sqlite3"
                 or (database["ENGINE"] == "django.db.backends.postgresql"
                     and database["HOST"] in {"127.0.0.1", "::1", "localhost"}))
            and business and actor and actor.is_authenticated and actor.is_active
            and not actor.is_platform_user and business.owner_id == actor.pk):
        return False
    member = get_membership(actor, business)
    return member is not None and member.pk == member_id


@transaction.atomic
def read_local_appointment_overview(*, actor, business_id, appointment_id):
    """Read the calendar tabs for the configured local owner without creating a medical role."""
    business = Business.objects.select_for_update().filter(pk=business_id).first()
    if not can_read_local_appointment_overview(actor, business):
        raise NotFound()
    assert_resource_enabled(business, "medical_records")
    appointment = Appointment.objects.select_related("client").filter(
        pk=appointment_id, business=business, is_archived=False,
        branch__in=accessible_branches(actor, business, active_only=True),
        client__business=business, service__business=business,
    ).filter(Q(resource__isnull=True) | Q(resource__business=business)).first()
    if appointment is None:
        raise NotFound()
    assert_can(actor, business, Resources.APPOINTMENTS, Actions.VIEW, obj=appointment)
    assert_can(actor, business, Resources.CLIENTS, Actions.VIEW, obj=appointment.client)
    patient = PatientProfile.objects.filter(business=business, client=appointment.client).first()
    if patient is None:
        return {"assistants": [], "documents": []}

    assistants = AppointmentAssistant.objects.filter(business=business, appointment=appointment,
        branch_id=appointment.branch_id, patient=patient, assignment__member__business=business,
        primary_clinician__business=business).order_by("pk").values("id", "state", "assignment__member__user__full_name")
    documents = MedicalDocument.objects.filter(business=business, encounter__business=business,
        encounter__appointment=appointment, encounter__patient=patient, encounter__branch_id=appointment.branch_id,
        encounter__record__business=business, encounter__record__patient=patient).order_by("pk")
    write_patient_audit(actor=actor, business=business, patient=patient, action="read")
    return {"assistants": [{"id": row["id"], "state": row["state"], "name": row["assignment__member__user__full_name"]}
                           for row in assistants],
            "documents": list(documents.values("id", "template_code", "state"))}
