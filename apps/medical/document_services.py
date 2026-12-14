import hmac
import re

from django.db import transaction
from rest_framework.exceptions import NotFound, PermissionDenied, ValidationError

from apps.businesses.models import Business
from apps.branches.models import Branch
from apps.businesses.access import Actions, Resources, assert_can
from apps.core.domain_errors import InvalidTransition
from apps.core.idempotency import CRMCommandResult, run_idempotent_crm_command
from .appointment_access import assert_appointment_medical_basis
from .assistant_access import assert_assistant_appointment_basis
from .audit import write_patient_audit
from .clinical_identity import assert_verified_clinical_identity
from .common_template_services import read_approved_template_version
from .document_content import append_document_revision, read_document_revision, validate_document_template
from .document_rendering import document_snapshot_context, document_source_context, document_source_digest
from .form_058 import FORM_058_CODE
from .identity_crypto import MedicalDataUnavailable, medical_request_digest
from .models import MedicalDocument, MedicalDocumentRevision, MedicalEncounter, MedicalEncounterRevision, MedicalTemplateReview, PatientProfile
from .owner_reads import can_read_medical_as_owner, owner_medical_appointment
from .participation_access import assert_treatment_medical_basis
from .role_access import assert_medical_branch_permission, assert_medical_role_permission


@transaction.atomic
def save_primary_document_draft(*, actor, business_id, patient_id, encounter_id,
                                expected_encounter_revision, expected_patient_revision,
                                idempotency_key, template=None, document_id=None,
                                expected_document_revision=None, participation_id=None, reason="",
                                template_version_id=None, document_text=None, expected_source_digest=None,
                                assistant_invitation_id=None, preparation_token=None):
    """Save a clinician's draft or an explicitly assigned assistant's preparation."""
    identifiers = [business_id, patient_id, encounter_id, expected_encounter_revision, expected_patient_revision]
    if document_id is not None:
        identifiers += [document_id, expected_document_revision]
    elif expected_document_revision is not None:
        raise ValidationError({"document": "A new document has no expected document revision."})
    if participation_id is not None:
        identifiers.append(participation_id)
    if assistant_invitation_id is not None:
        identifiers.append(assistant_invitation_id)
        if participation_id is not None:
            raise ValidationError({"basis": "Select one appointment access basis."})
    if preparation_token and (document_id is not None or template_version_id is None):
        raise ValidationError({"preparation_token": "Use this preparation for a new approved-template draft."})
    if any(type(value) is not int or value <= 0 for value in identifiers):
        raise ValidationError({"document": "Provide valid identifiers and revisions."})
    if not isinstance(idempotency_key, str) or not idempotency_key.strip() or len(idempotency_key) > 128:
        raise ValidationError({"idempotency_key": "Provide an idempotency key of at most 128 characters."})
    if not isinstance(reason, str) or len(reason) > 2000:
        raise ValidationError({"reason": "Provide a reason of at most 2000 characters."})
    if expected_source_digest is not None and (template_version_id is None or
            not isinstance(expected_source_digest, str) or not re.fullmatch(r"[a-f0-9]{64}", expected_source_digest)):
        raise ValidationError({"expected_source_digest": "Provide a valid approved-template source digest."})
    if template_version_id is None:
        if document_text is not None:
            raise ValidationError({"document_text": "Select an approved template source."})
        template = validate_document_template(template, template.get("code") if isinstance(template, dict) else None)
    elif type(template_version_id) is not int or template_version_id <= 0 or template is not None:
        raise ValidationError({"template": "Select one approved template version without a raw template."})
    elif not isinstance(document_text, str) or len(document_text) > 131072:
        raise ValidationError({"document_text": "Provide document text of at most 131072 characters."})
    business = Business.objects.select_for_update().filter(pk=business_id).first()
    if business is None:
        raise NotFound()
    action = "update" if document_id is not None else "create"
    context = assert_medical_role_permission(actor, business, "medical_documents", action)
    if (context.kind == "assistant") != (assistant_invitation_id is not None):
        raise PermissionDenied()
    patient = PatientProfile.objects.select_for_update().filter(pk=patient_id,
        business=business, client__business_id=business_id).first()
    if patient is None:
        raise NotFound()
    encounters = MedicalEncounter.objects.select_for_update().filter(pk=encounter_id, business=business, patient=patient)
    if assistant_invitation_id is None:
        encounters = encounters.filter(primary_clinician_id=context.member_id)
    encounter = encounters.first()
    if encounter is None:
        raise PermissionDenied()
    encounter.clean()
    assert_medical_branch_permission(actor, business, "medical_documents", action, branch=encounter.branch)
    if assistant_invitation_id is not None:
        basis = assert_assistant_appointment_basis(actor=actor, business=business, patient_id=patient_id,
            appointment_id=encounter.appointment_id, invitation_id=assistant_invitation_id,
            resource="medical_documents", action=action)
        if encounter.primary_clinician_id != basis.primary_clinician_id or encounter.branch_id != basis.branch_id:
            raise PermissionDenied()
    elif participation_id is None:
        assert_appointment_medical_basis(actor=actor, business=business, patient_id=patient_id,
            appointment_id=encounter.appointment_id, resource="medical_documents", action=action)
    else:
        basis = assert_treatment_medical_basis(actor=actor, business=business, patient_id=patient_id,
            participation_id=participation_id, resource="medical_documents", action=action)
        if basis.branch_id != encounter.branch_id:
            raise PermissionDenied()
    assert_verified_clinical_identity(patient)
    template_source = None
    structure = {}
    if template_version_id is not None:
        if assistant_invitation_id is not None:
            from .assistant_templates import read_assistant_template_source
            approved = read_assistant_template_source(actor=actor, business=business, version_id=template_version_id)
        else:
            approved = read_approved_template_version(actor=actor, business_id=business_id, version_id=template_version_id)
        template = approved["template"]
        if "layout" in approved:
            structure = {"template_layout": approved["layout"],
                         "template_language": approved.get("metadata", {}).get("language", "")}
        review = MedicalTemplateReview.objects.get(version_id=template_version_id, state="approved")
        template_source = {"template_id": approved["template_id"], "version_id": template_version_id,
            "revision": approved["revision"], "review_id": review.pk,
            "approved_by": review.decided_by_id, "approved_at": review.decided_at.isoformat()}
    if template["code"] == FORM_058_CODE:
        raise ValidationError({"template": "Use the 058/u form from the finalized encounter."})
    document = None
    if document_id is not None:
        document = MedicalDocument.objects.select_for_update().filter(pk=document_id,
            business=business, encounter=encounter).first()
        if document is None:
            raise PermissionDenied()

    def operation():
        if (encounter.revision != expected_encounter_revision or patient.revision != expected_patient_revision
                or encounter.state != "draft" or encounter.record.state != "active"):
            raise InvalidTransition("The patient or encounter changed; reload its current revision.")
        if document is not None and (document.revision != expected_document_revision or
                document.state != "draft" or document.template_code != template["code"]):
            raise InvalidTransition("The document changed; reload its current revision.")
        if document is not None:
            from .document_corrections import correction_source
            current = MedicalDocumentRevision.objects.get(document=document, revision=document.revision)
            if correction_source(current) is not None:
                raise InvalidTransition("Use the corrective version editor to preserve the finalized source.")
        source = MedicalEncounterRevision.objects.filter(encounter=encounter, revision=encounter.revision).first()
        if source is None:
            raise MedicalDataUnavailable()
        if preparation_token:
            from apps.scheduling.booking_preparation import Kind, consume_booking_preparation

            consume_booking_preparation(actor=actor, appointment=encounter.appointment, token=preparation_token,
                                        kind=Kind.TEMPLATE, template_version=template_version_id)
        if expected_source_digest is not None:
            current_source = document_source_context(business=business, encounter=encounter, source=source,
                                                     actor=actor, template_text=template["text"])
            actual_digest = document_source_digest(context=current_source, business_id=business_id,
                encounter_id=encounter_id, template_version_id=template_version_id, actor_id=actor.pk)
            if not hmac.compare_digest(actual_digest, expected_source_digest):
                raise InvalidTransition("The document source changed; reload before saving.")
        draft = document or MedicalDocument.objects.create(business=business, encounter=encounter,
                                                            template_code=template["code"])
        version = append_document_revision(document=draft, source_version=source, author=actor,
                                           template=template, reason=reason,
                                           template_source=template_source, document_text=document_text, **structure)
        if expected_source_digest is not None:
            retained = document_snapshot_context(read_document_revision(version))
            retained_digest = document_source_digest(context=retained, business_id=business_id,
                encounter_id=encounter_id, template_version_id=template_version_id, actor_id=actor.pk)
            if not hmac.compare_digest(retained_digest, expected_source_digest):
                raise InvalidTransition("The document source changed during saving; reload before saving.")
        write_patient_audit(actor=actor, business=business, patient=patient,
            action="document_draft_saved" if document is not None else "document_draft_created",
            document_version=version)
        return CRMCommandResult(data={}, status_code=200 if document is not None else 201, resource=version)

    content = {"template": template, "reason": reason}
    if template_source is not None:
        content.update(template_source=template_source, document_text=document_text, **structure)
    if expected_source_digest is not None:
        content["expected_source_digest"] = expected_source_digest
    if preparation_token:
        content["preparation_token"] = str(preparation_token)
    result = run_idempotent_crm_command(business=business, actor=actor, action="medical.document." + action,
        idempotency_key=medical_request_digest({"key": idempotency_key}, business_id=business_id),
        payload={"patient": patient_id, "encounter": encounter_id, "document": document_id,
            "patient_revision": expected_patient_revision, "encounter_revision": expected_encounter_revision,
            "document_revision": expected_document_revision, "participation": participation_id,
            **({"assistant_invitation": assistant_invitation_id} if assistant_invitation_id is not None else {}),
            "content_digest": medical_request_digest(content, business_id=business_id)},
        operation=operation)
    version = MedicalDocumentRevision.objects.get(document__business=business, document__encounter=encounter,
        pk=result.resource_id if result.replayed else result.resource.pk)
    return version, result.replayed


@transaction.atomic
def read_document_for_treating_clinician(*, actor, business_id, patient_id, version_id,
                                       appointment_id=None, participation_id=None, head_branch_id=None):
    if type(version_id) is not int or version_id <= 0:
        raise ValidationError({"document": "Provide valid identifiers."})
    business, patient = document_read_context(actor=actor, business_id=business_id, patient_id=patient_id,
        appointment_id=appointment_id, participation_id=participation_id, head_branch_id=head_branch_id)
    versions = MedicalDocumentRevision.objects.select_related("document").filter(pk=version_id,
        document__business=business, document__encounter__business=business,
        document__encounter__patient=patient)
    if not can_read_medical_as_owner(actor, business):
        versions = versions.exclude(document__template_code=FORM_058_CODE)
    version = versions.first()
    if version is None or (head_branch_id is not None and version.document.encounter.branch_id != head_branch_id):
        raise PermissionDenied()
    from .patient_signature_status import patient_signatures
    payload = document_version_payload(actor=actor, business=business, patient=patient, version=version)
    payload["patient_signature"] = patient_signatures(business.pk, [version.pk]).get(version.pk)
    return payload


def document_read_context(*, actor, business_id, patient_id, appointment_id=None, participation_id=None, head_branch_id=None):
    """Internal access check; callers hold an atomic read/audit transaction."""
    bases = (appointment_id, participation_id, head_branch_id)
    if sum(value is not None for value in bases) != 1:
        raise ValidationError({"basis": "Select one current treatment access basis."})
    ids = [business_id, patient_id, *(value for value in bases if value is not None)]
    if any(type(value) is not int or value <= 0 for value in ids):
        raise ValidationError({"document": "Provide valid identifiers."})
    business = Business.objects.select_for_update().filter(pk=business_id).first()
    if business is None:
        raise NotFound()
    owner_read = appointment_id is not None and can_read_medical_as_owner(actor, business)
    role = None if owner_read else assert_medical_role_permission(actor, business, "medical_documents", "view")
    patient = PatientProfile.objects.select_for_update().filter(pk=patient_id,
        business=business, client__business_id=business_id).first()
    if patient is None:
        raise NotFound()
    if owner_read:
        owner_medical_appointment(business, appointment_id, patient=patient)
    elif appointment_id is not None:
        assert_appointment_medical_basis(actor=actor, business=business, patient_id=patient_id,
            appointment_id=appointment_id, resource="medical_documents")
    elif participation_id is not None:
        assert_treatment_medical_basis(actor=actor, business=business, patient_id=patient_id,
            participation_id=participation_id, resource="medical_documents")
    else:
        if role.kind != "head":
            raise PermissionDenied()
        branch = Branch.objects.filter(pk=head_branch_id, business=business).first()
        if branch is None:
            raise PermissionDenied()
        assert_can(actor, business, Resources.CLIENTS, Actions.VIEW, obj=patient.client)
        assert_medical_branch_permission(actor, business, "medical_documents", "view", branch=branch)
        assert_medical_branch_permission(actor, business, "medical_records", "view", branch=branch)
        write_patient_audit(actor=actor, business=business, patient=patient, action="read")
    return business, patient


def document_version_payload(*, actor, business, patient, version):
    """Internal audited read; callers authorize the version's patient and business."""
    write_patient_audit(actor=actor, business=business, patient=patient, action="read", document_version=version)
    snapshot = read_document_revision(version)
    from .document_corrections import correction_source, document_version_state
    source = correction_source(version)
    return {"version_id": version.pk, "document_id": version.document_id, "revision": version.revision,
        "state": document_version_state(version),
        "corrects_version_id": source.version_id if source else None, "created_at": version.created_at, "snapshot": snapshot}
