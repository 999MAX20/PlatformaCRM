from django.db import transaction
from rest_framework.exceptions import PermissionDenied

from apps.core.domain_errors import InvalidTransition
from .audit import write_patient_audit
from .document_artifact_access import document_artifact_access
from .document_artifact_content import read_document_artifact_manifest
from .document_artifact_services import (
    DocumentPDFUnavailable, clean_up_document_artifacts, store_document_artifact,
)
from .document_content import append_document_revision, read_document_revision
from .document_logo import DocumentLogoUnavailable, capture_document_logo
from .form_058 import FORM_058_CODE, FORM_058_RENDERER, find_form_058_draft
from .form_058_preview import form_058_pdf_source, render_form_058_pdf
from .models import MedicalDocument


def save_form_058_version(*, actor, business_id, patient_id, appointment_id, encounter_id,
                          participation_id, expected_source_version_id, expected_patient_revision):
    if participation_id is None:
        raise PermissionDenied()
    stored = []
    try:
        with transaction.atomic(durable=True):
            source, context, findings, created_at = form_058_pdf_source(
                actor=actor, business_id=business_id, patient_id=patient_id, appointment_id=appointment_id,
                encounter_id=encounter_id, participation_id=participation_id)
            if source.pk != expected_source_version_id or source.encounter.patient.revision != expected_patient_revision:
                raise InvalidTransition("The clinical source changed; reload before saving.")
            encounter = source.encounter
            item = find_form_058_draft(source)
            replayed = False
            if item is not None:
                document_artifact_access(actor=actor, business_id=business_id, patient_id=patient_id,
                    version_id=item.version_id, participation_id=participation_id)
                replayed = read_document_artifact_manifest(item)["renderer"] == FORM_058_RENDERER
            if not replayed:
                body = render_form_058_pdf(actor=actor, source=source, context=context,
                    findings=findings, created_at=created_at)
                document, _ = MedicalDocument.objects.get_or_create(
                    business=encounter.business, encounter=encounter, template_code=FORM_058_CODE)
                version = append_document_revision(document=document, source_version=source, author=actor,
                    template={"code": FORM_058_CODE, "version": 2, "title": "058/у", "text": ""})
                document_artifact_access(actor=actor, business_id=business_id, patient_id=patient_id,
                    version_id=version.pk, participation_id=participation_id)
                try:
                    logo = capture_document_logo(read_document_revision(version)["business"]["brand_logo_url"])
                except DocumentLogoUnavailable:
                    raise DocumentPDFUnavailable() from None
                item = store_document_artifact(version, actor=actor, body=body, format="pdf", language="ru",
                    renderer=FORM_058_RENDERER, logo=logo, stored=stored)
                write_patient_audit(actor=actor, business=encounter.business, patient=encounter.patient,
                    action="document_draft_created" if version.revision == 1 else "document_draft_saved",
                    document_version=version)
            return {"version_id": item.version_id, "revision": item.version.revision, "replayed": replayed}
    except Exception:
        clean_up_document_artifacts(stored)
        raise
