"""Printing a completed PDF does not open the clinician's workspace."""
from django.db import transaction
from django.db.models import F
from rest_framework.exceptions import PermissionDenied

from apps.branches.models import Branch
from apps.businesses.access import Actions, Resources, assert_can
from apps.businesses.models import Business
from .audit import write_patient_audit
from .document_content import read_document_revision
from .document_finalization_services import finalization_evidence
from .models import MedicalDocumentRevision, PatientProfile
from .role_access import assert_medical_branch_permission


def _ready_versions(*, actor, business, patient, branch, appointment_id):
    assert_medical_branch_permission(actor, business, "medical_documents", "print_ready", branch=branch)
    assert_can(actor, business, Resources.CLIENTS, Actions.VIEW, obj=patient.client)
    versions = MedicalDocumentRevision.objects.filter(
        document__business=business, document__state="finalized", revision=F("document__revision"),
        document__encounter__business=business, document__encounter__branch=branch,
        document__encounter__patient=patient, document__encounter__record__business=business,
        document__encounter__record__patient=patient, source_version__encounter_id=F("document__encounter_id"),
        document__encounter__appointment__business=business, document__encounter__appointment__branch=branch,
        document__encounter__appointment__client_id=patient.client_id,
        finalization__artifact__format="pdf", finalization__artifact__rendition__in=("signing", "signed"),
        finalization__artifact__version_id=F("pk"),
    )
    if appointment_id is not None:
        versions = versions.filter(document__encounter__appointment_id=appointment_id)
    return versions


def assert_ready_print(*, actor, business, patient, version, appointment_id):
    if not appointment_id or not _ready_versions(actor=actor, business=business, patient=patient,
            branch=version.document.encounter.branch, appointment_id=appointment_id).filter(pk=version.pk).exists():
        raise PermissionDenied()


@transaction.atomic
def list_ready_documents(*, actor, business_id, client_id, branch_id, appointment_id=None, before_id=None):
    business = Business.objects.select_for_update().filter(pk=business_id).first()
    if business is None:
        raise PermissionDenied()
    branch = Branch.objects.filter(business=business, pk=branch_id).first()
    assert_medical_branch_permission(actor, business, "medical_documents", "print_ready", branch=branch)
    patient = PatientProfile.objects.select_related("client").filter(
        business=business, client_id=client_id, client__business=business).first()
    if patient is None:
        return {"results": [], "next_before_id": None}
    versions = _ready_versions(actor=actor, business=business, patient=patient, branch=branch,
                               appointment_id=appointment_id)
    if before_id:
        versions = versions.filter(pk__lt=before_id)
    rows = list(versions.select_related("finalization__artifact", "document__encounter").order_by("-pk")[:26])
    result = []
    for version in rows[:25]:
        finalization_evidence(version.finalization)
        snapshot = read_document_revision(version)
        write_patient_audit(actor=actor, business=business, patient=patient, action="read", document_version=version)
        result.append({"version_id": version.pk, "title": snapshot["template"]["title"],
                       "created_at": version.created_at, "patient_id": patient.pk,
                       "appointment_id": version.document.encounter.appointment_id})
    return {"results": result, "next_before_id": rows[24].pk if len(rows) > 25 else None}
