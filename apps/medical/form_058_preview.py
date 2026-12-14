from django.db import transaction
from rest_framework.exceptions import PermissionDenied, ValidationError

from apps.businesses.models import Business
from apps.scheduling.models import Appointment
from .audit import write_patient_audit
from .document_artifact_access import document_artifact_access
from .document_artifact_content import read_document_artifact_manifest
from .document_reads import document_workspace_access
from .document_artifact_services import DocumentPDFUnavailable
from .document_pdf import DocumentRenderUnavailable
from .document_rendering import document_source_context
from .document_services import document_read_context
from .form_058 import (FORM_058_RENDERER, build_form_058_data, collect_form_058_tooth_findings,
                       find_form_058_draft, form_058_tooth_findings)
from .form_058_diary import read_finalized_form_058_diary
from .form_058_pdf import render_form_058_draft
from .identity_crypto import MedicalDataUnavailable
from .models import MedicalEncounter, MedicalEncounterRevision
from .participation_access import active_treatment_participations, assert_treatment_medical_basis
from .role_access import assert_medical_branch_permission
from .tooth_reads import read_tooth_snapshot


@transaction.atomic
def read_completed_form_058_scope(*, actor, business_id, appointment_id):
    return read_completed_encounter_scope(actor=actor, business_id=business_id, appointment_id=appointment_id,
                                          require_document_access=True)


@transaction.atomic
def read_completed_encounter_scope(*, actor, business_id, appointment_id, require_document_access=False):
    """Resolve this doctor's completed exam without projecting the CRM contact."""
    business = Business.objects.select_for_update().filter(pk=business_id).first()
    if business is None:
        raise PermissionDenied()
    encounter = MedicalEncounter.objects.select_related("patient", "branch").filter(
        business=business, appointment_id=appointment_id, appointment__status=Appointment.Statuses.COMPLETED,
        appointment__is_archived=False, state=MedicalEncounter.States.FINALIZED, record__state="active",
        primary_clinician__user=actor,
    ).first()
    if encounter is None:
        raise PermissionDenied()
    encounter.clean()
    patient, branch = encounter.patient, encounter.branch
    role = assert_medical_branch_permission(actor, business, "medical_records", "view", branch=branch)
    if require_document_access:
        assert_medical_branch_permission(actor, business, "medical_documents", "view", branch=branch)
    if role.kind not in ("doctor", "head") or role.member_id != encounter.primary_clinician_id:
        raise PermissionDenied()
    participation_id = active_treatment_participations(actor=actor, business=business).filter(
        patient=patient, branch=branch, member_id=role.member_id,
    ).values_list("pk", flat=True).first()
    if participation_id is None:
        raise PermissionDenied()
    source = encounter.clinical_revisions.filter(revision=encounter.revision).first()
    if source is None:
        raise MedicalDataUnavailable()
    write_patient_audit(actor=actor, business=business, patient=patient, action="read", encounter_version=source)
    return {"patient_id": patient.pk, "participation_id": participation_id, "encounter_id": encounter.pk,
            "version_id": source.pk, "started_at": encounter.started_at}


@transaction.atomic
def render_form_058_preview(*, actor, business_id, patient_id, appointment_id, encounter_id,
                            participation_id=None):
    """Render a draft from the current authorized appointment and audit every source read."""
    source, context, findings, created_at = form_058_pdf_source(
        actor=actor, business_id=business_id, patient_id=patient_id, appointment_id=appointment_id,
        encounter_id=encounter_id, participation_id=participation_id)
    return render_form_058_pdf(actor=actor, source=source, context=context, findings=findings, created_at=created_at)


def form_058_pdf_source(*, actor, business_id, patient_id, appointment_id, encounter_id, participation_id):
    source, context, finalized_at = _form_058_source_context(actor=actor, business_id=business_id,
        patient_id=patient_id, appointment_id=appointment_id, encounter_id=encounter_id, participation_id=participation_id)
    missing = build_form_058_data(context=context, tooth_findings=[])["missing_fields"]
    if missing:
        raise ValidationError({"missing_fields": missing})
    scope = dict(actor=actor, business_id=business_id, patient_id=patient_id)
    findings = (collect_form_058_tooth_findings(**scope, participation_id=participation_id, finalized_at=finalized_at)
                if finalized_at is not None else _draft_tooth_findings(dict(scope, appointment_id=appointment_id)))
    return source, context, findings, finalized_at or source.created_at


@transaction.atomic
def read_form_058_readiness(*, actor, business_id, patient_id, appointment_id, encounter_id, participation_id=None):
    source, context, finalized_at = _form_058_source_context(actor=actor, business_id=business_id,
        patient_id=patient_id, appointment_id=appointment_id, encounter_id=encounter_id, participation_id=participation_id)
    missing = build_form_058_data(context=context, tooth_findings=[])["missing_fields"]
    encounter = source.encounter
    item = find_form_058_draft(source) if finalized_at is not None else None
    saved_version = None
    if item is not None:
        document_artifact_access(actor=actor, business_id=business_id, patient_id=patient_id,
            version_id=item.version_id, participation_id=participation_id)
        if read_document_artifact_manifest(item)["renderer"] == FORM_058_RENDERER:
            saved_version = {"version_id": item.version_id, "revision": item.version.revision}
    write_patient_audit(actor=actor, business=encounter.business, patient=encounter.patient, action="read",
        encounter_version=source)
    return {"ready": not missing, "missing_fields": missing, "source_version_id": source.pk,
            "patient_revision": encounter.patient.revision, "saved_version": saved_version}


def _form_058_source_context(*, actor, business_id, patient_id, appointment_id, encounter_id, participation_id):
    scope = dict(actor=actor, business_id=business_id, patient_id=patient_id, appointment_id=appointment_id)
    finalized_at = None
    if participation_id is None:
        access = document_workspace_access(**scope, encounter_id=encounter_id)
        if not access["actions"]["create"]:
            raise PermissionDenied()
        revision = access["encounter_revision"]
    else:
        treatment = dict(actor=actor, business_id=business_id, patient_id=patient_id,
                         participation_id=participation_id)
        business, patient = document_read_context(**treatment)
        encounter = MedicalEncounter.objects.select_for_update().select_related("branch", "record").filter(
            pk=encounter_id, business=business, patient=patient, appointment_id=appointment_id,
            state="finalized", finalized_at__isnull=False,
        ).first()
        if encounter is None:
            raise PermissionDenied()
        encounter.clean()
        role = assert_medical_branch_permission(actor, business, "medical_documents", "create",
                                                branch=encounter.branch)
        basis = assert_treatment_medical_basis(actor=actor, business=business, patient_id=patient_id,
            participation_id=participation_id, resource="medical_documents", action="create")
        if (role.member_id != encounter.primary_clinician_id or basis.branch_id != encounter.branch_id
                or encounter.record.state != "active"):
            raise PermissionDenied()
        revision = encounter.revision
        finalized_at = encounter.finalized_at
    source = MedicalEncounterRevision.objects.select_related(
        "encounter__business", "encounter__branch", "encounter__patient",
        "encounter__record", "encounter__primary_clinician__user",
    ).filter(encounter_id=encounter_id, encounter__appointment_id=appointment_id,
             encounter__business_id=business_id, encounter__patient_id=patient_id,
             revision=revision).first()
    if source is None:
        raise MedicalDataUnavailable()
    encounter = source.encounter
    context = document_source_context(business=encounter.business, encounter=encounter, source=source)
    return source, context, finalized_at


def render_form_058_pdf(*, actor, source, context, findings, created_at):
    encounter = source.encounter
    if encounter.finalized_at is not None:
        diary = read_finalized_form_058_diary(actor=actor, source=source)
    else:
        diary = ()
        write_patient_audit(actor=actor, business=encounter.business, patient=encounter.patient,
                            action="read", encounter_version=source)
    try:
        return render_form_058_draft(context=context, tooth_findings=findings, created_at=created_at, diary=diary)
    except DocumentRenderUnavailable:
        raise DocumentPDFUnavailable() from None


def _draft_tooth_findings(scope):
    rows = []
    cursor = None
    while True:
        page = read_tooth_snapshot(**scope, after_state_id=cursor)
        rows.extend(page["observations"])
        cursor = page["next_after_state_id"]
        if cursor is None:
            return form_058_tooth_findings(rows)
