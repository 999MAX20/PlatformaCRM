from dataclasses import dataclass
from datetime import datetime

from django.db.models import F

from .audit import write_patient_audit
from .encounter_content import read_encounter_revision
from .identity_crypto import MedicalDataUnavailable
from .models import MedicalEncounter, MedicalEncounterRevision
from .role_access import assert_medical_branch_permission


@dataclass(frozen=True)
class Form058Visit:
    started_at: datetime
    note: str
    diagnosis: str
    clinician_name: str
    clinician_id: int


def read_finalized_form_058_diary(*, actor, source):
    """Read the history covered by the caller's authorized 058/у source."""
    anchor = source.encounter
    business, patient = anchor.business, anchor.patient
    for resource in ("medical_records", "medical_documents"):
        assert_medical_branch_permission(actor, business, resource, "view", branch=anchor.branch)

    encounters = MedicalEncounter.objects.filter(
        business=business, patient=patient, record_id=anchor.record_id, branch_id=anchor.branch_id,
        state=MedicalEncounter.States.FINALIZED, started_at__lte=anchor.started_at,
        finalized_at__lte=anchor.finalized_at,
    )
    versions = MedicalEncounterRevision.objects.filter(
        encounter__in=encounters, revision=F("encounter__revision"),
        created_at__lte=F("encounter__finalized_at"),
    ).select_related("encounter__finalized_by").order_by("encounter__started_at", "encounter_id")
    rows = []
    for version in versions:
        encounter = version.encounter
        write_patient_audit(actor=actor, business=business, patient=patient, action="read", encounter_version=version)
        clinical = read_encounter_revision(version)["content"]
        doctor = encounter.finalized_by
        rows.append(Form058Visit(encounter.started_at, _diary_note(clinical), clinical.get("diagnosis", ""),
                                doctor.full_name, doctor.pk))
    if len(rows) != encounters.count():
        raise MedicalDataUnavailable()
    return rows


def _diary_note(clinical):
    sections = (
        ("Жалобы", "complaints"), ("Осмотр", "examination"), ("Выполненные работы", "procedures"),
    )
    lines = [f"{label}: {clinical[field]}" for label, field in sections if clinical.get(field)]
    for item in clinical.get("procedure_items", ()):
        teeth = ", ".join(map(str, item["teeth"]))
        lines.append(" · ".join(value for value in (item["service_name"], teeth, item["description"]) if value))
    return "\n".join(lines)
