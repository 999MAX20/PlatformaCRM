from django.db import transaction
from django.db.models import F
from rest_framework.exceptions import NotFound, PermissionDenied

from apps.branches.access import accessible_branches
from apps.businesses.models import Business
from .appointment_access import _assigned_appointments
from .document_artifact_access import document_artifact_access
from .document_services import document_version_payload
from .form_058 import FORM_058_CODE
from .models import MedicalDocumentRevision, MedicalRoleAssignment
from .owner_reads import can_read_medical_as_owner
from .participation_access import active_treatment_participations
from .role_access import assert_medical_role_permission


def _source_basis(*, actor, business, role, encounter):
    if not accessible_branches(actor, business, active_only=True).filter(pk=encounter.branch_id).exists():
        return None
    if role.kind == MedicalRoleAssignment.Kinds.HEAD:
        return {"head_branch_id": encounter.branch_id}
    participation_id = active_treatment_participations(actor=actor, business=business).filter(
        patient_id=encounter.patient_id, branch_id=encounter.branch_id,
    ).order_by("-pk").values_list("pk", flat=True).first()
    if participation_id is not None:
        return {"participation_id": participation_id}
    if _assigned_appointments(business=business, user_id=actor.pk).filter(pk=encounter.appointment_id).exists():
        return {"appointment_id": encounter.appointment_id}
    return None


@transaction.atomic
def find_registry_document(*, actor, business_id, document_id, kind=None, version_id=None):
    """Resolve an exact CRM identifier without disclosing an unscoped document list."""
    business = Business.objects.select_for_update().filter(pk=business_id).first()
    if business is None:
        raise PermissionDenied()
    owner_read = can_read_medical_as_owner(actor, business)
    if not owner_read:
        role = assert_medical_role_permission(actor, business, "medical_documents", "view")
        assert_medical_role_permission(actor, business, "medical_records", "view")
        if role.kind not in {MedicalRoleAssignment.Kinds.DOCTOR, MedicalRoleAssignment.Kinds.HEAD}:
            raise PermissionDenied()

    candidates = MedicalDocumentRevision.objects.select_related("document__encounter").filter(
        document_id=document_id, document__business=business, document__encounter__business=business,
        document__encounter__patient__business=business, document__encounter__patient__client__is_archived=False,
        document__encounter__patient__client__business=business)
    version = candidates.filter(pk=version_id).first() if version_id is not None else candidates.filter(
        revision=F("document__revision")).first()
    if version is None:
        return {"result": None}
    document = version.document
    encounter = document.encounter
    actual_kind = "form_058" if document.template_code == FORM_058_CODE else "other"
    if kind is not None and kind != actual_kind:
        return {"result": None}
    basis = {"appointment_id": encounter.appointment_id} if owner_read else _source_basis(
        actor=actor, business=business, role=role, encounter=encounter)
    if basis is None:
        return {"result": None}
    scope = {"business_id": business.pk, "patient_id": encounter.patient_id, **basis}
    try:
        context = document_artifact_access(actor=actor, version_id=version.pk, **scope)
    except (NotFound, PermissionDenied):
        return {"result": None}

    detail = document_version_payload(actor=actor, business=context.business, patient=context.patient, version=context.version)
    snapshot = detail["snapshot"]
    result = {"document_id": document.pk, "version_id": version.pk, "revision": version.revision,
        "appointment_id": encounter.appointment_id, "kind": actual_kind, "created_at": version.created_at,
        "state": detail["state"], "title": snapshot["template"]["title"],
        "author": snapshot["prepared_by"]["name"], "scope": scope}
    if version_id is not None and actual_kind == "other":
        result["text"] = snapshot.get("document_text", snapshot["template"]["text"])
        result["rules"] = snapshot.get("document_rules")
    return {"result": result}
