from datetime import datetime, time, timedelta
from zoneinfo import ZoneInfo

from django.db import transaction
from django.db.models import Exists, F, OuterRef, Q
from rest_framework.exceptions import NotFound, PermissionDenied

from apps.branches.access import accessible_branches
from apps.businesses.access import Resources, scope_queryset
from apps.businesses.models import Business
from apps.clients.models import Client
from apps.core.crm_filters import dates
from apps.core.domain_errors import InvalidTransition
from .appointment_access import _assigned_appointments
from .document_artifact_access import document_artifact_access
from .document_artifact_services import assert_editable_docx
from .document_services import document_version_payload
from .form_058 import FORM_058_CODE
from .models import MedicalDocumentRevision, MedicalRoleAssignment
from .owner_reads import can_read_medical_as_owner, owner_medical_appointments
from .participation_access import active_treatment_participations
from .patient_signature_status import patient_signatures, signing_pilot_enabled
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


def _registry_access(actor, business_id):
    business = Business.objects.select_for_update().filter(pk=business_id).first()
    if business is None:
        raise PermissionDenied()
    if can_read_medical_as_owner(actor, business):
        return business, None
    role = assert_medical_role_permission(actor, business, "medical_documents", "view")
    assert_medical_role_permission(actor, business, "medical_records", "view")
    if role.kind not in {MedicalRoleAssignment.Kinds.DOCTOR, MedicalRoleAssignment.Kinds.HEAD}:
        raise PermissionDenied()
    return business, role


def _version_queryset(business):
    return MedicalDocumentRevision.objects.select_related(
        "document__encounter__patient__client", "document__encounter__branch", "document__encounter__appointment",
    ).filter(
        document__business=business, document__encounter__business=business,
        document__encounter__patient__business=business, document__encounter__patient__client__is_archived=False,
        document__encounter__patient__client__business=business,
    )


def _registry_document_row(*, actor, business, role, version, include_text=False, include_exports=False):
    document = version.document
    encounter = document.encounter
    kind = "form_058" if document.template_code == FORM_058_CODE else "other"
    basis = {"appointment_id": encounter.appointment_id} if role is None else _source_basis(
        actor=actor, business=business, role=role, encounter=encounter)
    if basis is None:
        return None
    scope = {"business_id": business.pk, "patient_id": encounter.patient_id, **basis}
    try:
        context = document_artifact_access(actor=actor, version_id=version.pk, **scope)
    except (NotFound, PermissionDenied):
        return None
    detail = document_version_payload(actor=actor, business=context.business, patient=context.patient, version=context.version)
    snapshot = detail["snapshot"]
    result = {"document_id": document.pk, "version_id": version.pk, "revision": version.revision,
        "appointment_id": encounter.appointment_id, "kind": kind, "created_at": version.created_at,
        "state": detail["state"], "title": snapshot["template"]["title"],
        "author": snapshot["prepared_by"]["name"], "scope": scope}
    if include_text and kind == "other":
        result["text"] = snapshot.get("document_text", snapshot["template"]["text"])
        result["rules"] = snapshot.get("document_rules")
    if include_exports:
        can_pdf = can_docx = False
        if kind != "form_058":
            try:
                export_context = document_artifact_access(actor=actor, version_id=version.pk, action="export", **scope)
            except (NotFound, PermissionDenied):
                pass
            else:
                can_pdf = True
                if (snapshot.get("document_rules") or {}).get("docx_allowed"):
                    try:
                        assert_editable_docx(export_context)
                    except (InvalidTransition, PermissionDenied):
                        pass
                    else:
                        can_docx = True
        result["exports"] = {"pdf": can_pdf, "docx": can_docx}
    return result


@transaction.atomic
def list_registry_documents(*, actor, business_id, query="", state=None, kind=None,
                            date_from=None, date_to=None, before_id=None, limit=20,
                            client_id=None, exclude_appointment_id=None):
    business, role = _registry_access(actor, business_id)
    versions = _version_queryset(business).filter(revision=F("document__revision"))
    if client_id is not None:
        versions = versions.filter(document__encounter__patient__client_id=client_id)
        if exclude_appointment_id is not None:
            versions = versions.exclude(document__encounter__appointment_id=exclude_appointment_id)
    if role is None:
        versions = versions.filter(document__encounter__appointment_id__in=owner_medical_appointments(business).values("pk"))
    else:
        encounter = "document__encounter__"
        branches = accessible_branches(actor, business, active_only=True)
        if not role.all_branches:
            branches = branches.filter(pk__in=role.branch_ids)
        versions = versions.filter(**{f"{encounter}branch__in": branches})
        clients = scope_queryset(Client.objects.filter(business=business), actor, business, Resources.CLIENTS)
        client_scope = Q(**{f"{encounter}patient__client_id__in": clients.values("pk")})
        if role.kind != MedicalRoleAssignment.Kinds.HEAD:
            participations = active_treatment_participations(actor=actor, business=business).filter(
                patient_id=OuterRef(f"{encounter}patient_id"), branch_id=OuterRef(f"{encounter}branch_id"))
            versions = versions.filter(Q(**{f"{encounter}appointment_id__in": _assigned_appointments(
                business=business, user_id=actor.pk).values("pk")}) | Exists(participations))
            client_scope |= Q(document__template_code=FORM_058_CODE, document__encounter__state="finalized",
                              document__encounter__primary_clinician_id=role.member_id) & Exists(participations)
        versions = versions.filter(client_scope)
    if query:
        match = Q(document__encounter__patient__client__full_name__icontains=query) | Q(document__encounter__record__number__icontains=query)
        if query.isascii() and query.isdecimal() and len(query) <= 16:
            match |= Q(document_id=int(query))
        versions = versions.filter(match)
    if state:
        versions = versions.filter(document__state=state)
    if kind == "form_058":
        versions = versions.filter(document__template_code=FORM_058_CODE)
    elif kind == "other":
        versions = versions.exclude(document__template_code=FORM_058_CODE)
    start, end = dates({
        "created_from": date_from.isoformat() if date_from else None,
        "created_to": date_to.isoformat() if date_to else None,
    }, "created")
    zone = ZoneInfo(business.timezone or "UTC")
    if start:
        versions = versions.filter(created_at__gte=datetime.combine(start, time.min, zone))
    if end:
        versions = versions.filter(created_at__lt=datetime.combine(end + timedelta(days=1), time.min, zone))
    if before_id is not None:
        versions = versions.filter(pk__lt=before_id)
    rows = []
    # Authorization is checked again for each exact version before returning any metadata.
    for version in versions.order_by("-pk").iterator(chunk_size=limit + 1):
        row = _registry_document_row(actor=actor, business=business, role=role, version=version, include_exports=True)
        if row is not None:
            encounter = version.document.encounter
            row.update(patient_name=encounter.patient.client.full_name, branch_name=encounter.branch.name,
                       appointment_at=encounter.appointment.start_at)
            rows.append(row)
            if len(rows) > limit:
                break
    signatures = patient_signatures(business.pk, [row["version_id"] for row in rows[:limit]])
    for row in rows[:limit]:
        row["patient_signature"] = signatures.get(row["version_id"])
    return {"results": rows[:limit], "signature_enabled": signing_pilot_enabled(business.pk),
            "next_before_id": rows[limit - 1]["version_id"] if len(rows) > limit else None}


@transaction.atomic
def find_registry_document(*, actor, business_id, document_id, kind=None, version_id=None):
    """Resolve an exact CRM identifier without disclosing an unscoped document list."""
    business, role = _registry_access(actor, business_id)
    candidates = _version_queryset(business).filter(document_id=document_id)
    version = candidates.filter(pk=version_id).first() if version_id is not None else candidates.filter(
        revision=F("document__revision")).first()
    if version is None:
        return {"result": None}
    actual_kind = "form_058" if version.document.template_code == FORM_058_CODE else "other"
    if kind is not None and kind != actual_kind:
        return {"result": None}
    row = _registry_document_row(actor=actor, business=business, role=role,
        version=version, include_text=version_id is not None)
    if row is not None:
        row["patient_signature"] = patient_signatures(business.pk, [version.pk]).get(version.pk)
    return {"result": row}
