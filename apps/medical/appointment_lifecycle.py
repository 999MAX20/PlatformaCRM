from django.db.models import F, Q

from apps.core.domain_errors import InvalidTransition
from apps.businesses.capabilities import is_module_enabled
from apps.businesses.models import Business
from .models import MedicalEncounter


def appointment_visit_statuses(appointments):
    """Project only the operational state of already authorized appointment rows."""
    active = ("created", "confirmed", "rescheduled")
    ids = [row.pk for row in appointments if row.pk and not row.is_archived and row.status in (*active, "completed")]
    if not ids:
        return {}
    states = MedicalEncounter.objects.filter(
        appointment_id__in=ids,
        appointment__business__business_type=Business.BusinessTypes.DENTISTRY,
        appointment__is_archived=False,
        business_id=F("appointment__business_id"),
    ).filter(
        Q(appointment__status__in=active, state=MedicalEncounter.States.DRAFT)
        | Q(appointment__status="completed", state=MedicalEncounter.States.FINALIZED)
    ).values_list("appointment_id", "state")
    return {appointment_id: "in_progress" if state == MedicalEncounter.States.DRAFT else "completed"
            for appointment_id, state in states}


def validate_appointment_transition(*, appointment, actor, target):
    if target != "completed":
        return
    encounter = MedicalEncounter.objects.filter(appointment=appointment).first()
    if encounter is None and is_module_enabled(appointment.business, "medical_records"):
        raise InvalidTransition("Open and complete the clinical encounter first.",
            errors={"medical_encounter": "clinical_encounter_required"})
    if encounter is not None and encounter.state != "finalized":
        raise InvalidTransition("Complete the clinical encounter before completing this appointment.",
            errors={"medical_encounter": "clinical_completion_required"})
