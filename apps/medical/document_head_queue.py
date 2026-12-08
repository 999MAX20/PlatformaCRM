from django.db import transaction
from django.db.models import F, OuterRef, Subquery
from rest_framework.exceptions import NotFound, PermissionDenied

from apps.branches.access import accessible_branches
from apps.businesses.access import Actions, Resources, assert_can, scope_queryset
from apps.businesses.models import Business
from apps.clients.models import Client

from .audit import write_patient_audit
from .document_artifact_access import document_artifact_access
from .document_head_review import document_head_review_state
from .form_058 import FORM_058_CODE
from .models import MedicalDocumentHeadConfirmation, MedicalDocumentReviewTransition, MedicalDocumentRevision
from .role_access import assert_medical_role_permission


def head_document_scope(*, actor, business_id, action="view"):
    """Require an active transaction for the medical read and its audit."""
    business = Business.objects.select_for_update().filter(pk=business_id).first()
    if business is None:
        raise PermissionDenied()
    documents = assert_medical_role_permission(actor, business, "medical_documents", "view")
    records = assert_medical_role_permission(actor, business, "medical_records", "view")
    if documents.kind != "head":
        raise PermissionDenied()
    access = documents if action == "view" else assert_medical_role_permission(actor, business, "medical_documents", action)
    assert_can(actor, business, Resources.CLIENTS, Actions.VIEW)

    branches = accessible_branches(actor, business, active_only=True)
    if not all(role.all_branches for role in (access, documents, records)):
        branches = branches.filter(medical_assignments__pk=documents.assignment_id)
    clients = scope_queryset(Client.objects.filter(business=business, is_archived=False), actor, business, Resources.CLIENTS)
    return business, branches, clients


@transaction.atomic
def list_head_document_queue(*, actor, business_id):
    business, branches, clients = head_document_scope(actor=actor, business_id=business_id, action="approve")
    submitted = MedicalDocumentReviewTransition.objects.filter(version_id=OuterRef("pk"), state="ready_for_review")
    confirmed = MedicalDocumentHeadConfirmation.objects.order_by().values("submission_id")
    candidates = (MedicalDocumentRevision.objects.filter(document__business=business, document__encounter__business=business,
        document__encounter__branch__in=branches, document__encounter__patient__business=business,
        document__encounter__patient__client_id__in=clients.order_by().values("pk"),
        document__state__in=("ready_for_review", "reviewed"), revision=F("document__revision"))
        .exclude(document__template_code=FORM_058_CODE)
        .annotate(submission_id=Subquery(submitted.order_by("-state_revision").values("pk")[:1]))
        .filter(submission_id__isnull=False).exclude(submission_id__in=confirmed)
        .values("pk", "document__encounter__branch_id", "document__encounter__patient_id")
        .order_by("-submission_id"))

    rows = []
    for index, candidate in enumerate(candidates[:101]):
        if index == 100:
            return {"results": rows, "has_more": True}
        patient_id = candidate["document__encounter__patient_id"]
        branch_id = candidate["document__encounter__branch_id"]
        try:
            context = document_artifact_access(actor=actor, business_id=business_id, patient_id=patient_id,
                version_id=candidate["pk"], head_branch_id=branch_id)
            result, submission = document_head_review_state(context, actor, branch_id)
        except (NotFound, PermissionDenied):
            continue
        if not result["can_confirm"]:
            continue
        if len(rows) == 12:
            return {"results": rows, "has_more": True}
        write_patient_audit(actor=actor, business=business, patient=context.patient, action="read", document_version=context.version)
        rows.append({"version_id": context.version.pk, "patient_id": patient_id, "branch_id": branch_id,
            "branch_name": context.version.document.encounter.branch.name, "revision": context.version.revision,
            "submitted_at": submission.created_at})
    return {"results": rows, "has_more": False}
