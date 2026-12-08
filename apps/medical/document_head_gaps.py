from django.db import transaction
from django.db.models import F

from apps.businesses.access import Actions, Resources, assert_can, scope_queryset
from apps.scheduling.models import Appointment

from .audit import write_patient_audit
from .document_head_queue import head_document_scope
from .document_head_review import document_review_submission
from .document_requirements import snapshot_required_fields
from .encounter_completion_requirements import COMPLETION_MOMENTS, iter_encounter_document_requirements
from .identity_crypto import MedicalDataUnavailable
from .models import MedicalEncounter, MedicalEncounterRevision, MedicalSigningSession
from .signing_services import assert_signing_evidence

VISIT_LIMIT = 100
RESULT_LIMIT = 12


def _gap(version, rule):
    if version is None:
        return "missing"
    state = version.document.state
    if state == "finalized":
        # A finalized version with absent or unusable proof has unknown status.
        raise MedicalDataUnavailable()
    if state == "reviewed" and rule["signers"]:
        submission = document_review_submission(version)
        if submission is None:
            raise MedicalDataUnavailable()
        session = MedicalSigningSession.objects.filter(
            submission=submission, artifact__version=version, artifact__rendition="signing", state="completed",
        ).select_related("artifact__version__document", "artifact__attachment").order_by("-created_at", "-pk").first()
        if session is None:
            return "unsigned"
        attachment = session.artifact.attachment
        if attachment.scan_status != "clean" or attachment.scan_sha256 != session.artifact.sha256:
            raise MedicalDataUnavailable()
        assert_signing_evidence(session)
    return "unfinished"


@transaction.atomic
def list_head_document_gaps(*, actor, business_id):
    business, branches, clients = head_document_scope(actor=actor, business_id=business_id)
    assert_can(actor, business, Resources.APPOINTMENTS, Actions.VIEW)
    appointments = scope_queryset(Appointment.objects.filter(
        business=business, branch__in=branches, is_archived=False, service__business=business,
    ).exclude(status__in=[Appointment.Statuses.CANCELLED, Appointment.Statuses.NO_SHOW]),
        actor, business, Resources.APPOINTMENTS)
    encounters = list(MedicalEncounter.objects.filter(
        business=business, branch__in=branches, patient__business=business, record__business=business,
        record__patient_id=F("patient_id"), patient__client_id__in=clients.order_by().values("pk"),
        appointment_id__in=appointments.order_by().values("pk"),
        appointment__branch_id=F("branch_id"), appointment__client_id=F("patient__client_id"),
    ).select_related("appointment", "branch", "patient").order_by("-started_at", "-pk")[:VISIT_LIMIT + 1])

    rows = []
    for encounter in encounters[:VISIT_LIMIT]:
        audited_missing = False
        for requirement, version, snapshot in iter_encounter_document_requirements(
                encounter, required_moments=COMPLETION_MOMENTS | {"before_issue"}):
            if requirement["ready"]:
                continue
            if len(rows) == RESULT_LIMIT:
                return {"results": rows, "has_more": True}
            status = _gap(version, snapshot["document_rules"]["rule"] if snapshot is not None else None)
            missing_fields = [] if snapshot is None else [
                item["field"] for item in snapshot_required_fields(snapshot) if not item["present"]
            ]
            if version is not None:
                write_patient_audit(actor=actor, business=business, patient=encounter.patient,
                    action="read", document_version=version)
            elif not audited_missing:
                source = MedicalEncounterRevision.objects.filter(encounter=encounter, revision=encounter.revision).first()
                if source is None:
                    raise MedicalDataUnavailable()
                write_patient_audit(actor=actor, business=business, patient=encounter.patient,
                    action="read", encounter_version=source)
                audited_missing = True
            rows.append({
                "kind_id": requirement["kind_id"], "name": requirement["name"], "status": status,
                "appointment_id": encounter.appointment_id, "started_at": encounter.started_at,
                "branch_id": encounter.branch_id, "branch_name": encounter.branch.name,
                "patient_id": encounter.patient_id if version is not None else None,
                "version_id": version.pk if version is not None else None,
                "revision": version.revision if version is not None else None,
                "missing_fields": missing_fields,
            })
    return {"results": rows, "has_more": len(encounters) > VISIT_LIMIT}
