import base64
import hashlib

from django.db import transaction
from django.db.models import Count, F, Q
from django.utils import timezone
from rest_framework.exceptions import PermissionDenied

from apps.businesses.models import Business
from apps.core.audit import write_actor_audit_log
from apps.core.domain_errors import InvalidTransition
from apps.core.models import AuditLog
from .document_artifact_services import DocumentPDFUnavailable
from .document_pdf import DocumentRenderUnavailable
from .form_057 import _report_scope, calculate_057_snapshot
from .form_057_models import Form057Draft
from .form_057_pdf import render_form_057_pdf
from .identity_crypto import MedicalDataUnavailable, decrypt_medical_value, encrypt_medical_value
from .models import MedicalRoleAssignment


PDF_PURPOSE = "form_057_draft_pdf"
PAGE_SIZE = 20


def _lock_business(actor, business_id):
    _report_scope(actor, business_id)
    if Business.objects.select_for_update().filter(pk=business_id).first() is None:
        raise PermissionDenied()


def _summary(draft):
    return {"id": draft.pk, "doctor_name": draft.doctor_name, "branch_names": draft.branch_names,
            "date_from": draft.date_from, "date_to": draft.date_to, "created_at": draft.created_at}


@transaction.atomic
def save_form_057_draft(*, actor, business_id, date_from, date_to, snapshot, branch_id=None, doctor_id=None):
    _lock_business(actor, business_id)
    business, doctor, branches, report = calculate_057_snapshot(actor=actor, business_id=business_id,
        date_from=date_from, date_to=date_to, branch_id=branch_id, doctor_id=doctor_id)
    if not report["can_save"]:
        raise PermissionDenied()
    if report["snapshot"] != snapshot:
        raise InvalidTransition("The report changed; calculate it again before saving.")
    draft = Form057Draft.objects.filter(business=business, snapshot=snapshot).defer("pdf_encrypted").first()
    if draft is not None:
        return _summary(draft), True

    branch_names = [branch["name"] for branch in branches]
    created_at = timezone.now()
    try:
        body = render_form_057_pdf(business=business, doctor_name=doctor.user.full_name, branch_names=branch_names,
            date_from=date_from, date_to=date_to, report=report, created_at=created_at)
    except DocumentRenderUnavailable:
        raise DocumentPDFUnavailable() from None
    draft = Form057Draft.objects.create(business=business, doctor=doctor, date_from=date_from, date_to=date_to,
        doctor_name=doctor.user.full_name, branch_names=branch_names, branch_count=len(branches), snapshot=snapshot,
        sha256=hashlib.sha256(body).hexdigest(), created_at=created_at)
    draft.branches.set([branch["id"] for branch in branches])
    draft.pdf_encrypted = encrypt_medical_value(base64.b64encode(body).decode("ascii"),
        business_id=business.pk, subject_id=draft.pk, purpose=PDF_PURPOSE)
    draft.save(update_fields=["pdf_encrypted"])
    write_actor_audit_log(actor=actor, action=AuditLog.Actions.CREATE, instance=draft)
    return _summary(draft), False


def _allowed_drafts(actor, business_id):
    business, context, branches = _report_scope(actor, business_id)
    accessible = branches.values("pk")
    # An inaccessible or removed branch makes the entire immutable draft inaccessible.
    drafts = Form057Draft.objects.filter(business=business, doctor__business=business).alias(
        accessible_count=Count("branches", filter=Q(branches__in=accessible), distinct=True),
        actual_count=Count("branches", distinct=True),
    ).filter(accessible_count=F("branch_count"), actual_count=F("branch_count"))
    if context.kind != MedicalRoleAssignment.Kinds.HEAD or context.scope != "business":
        drafts = drafts.filter(doctor_id=context.member_id)
    return drafts


def list_form_057_drafts(*, actor, business_id, before=None):
    drafts = _allowed_drafts(actor, business_id).defer("pdf_encrypted").order_by("-pk")
    if before is not None:
        drafts = drafts.filter(pk__lt=before)
    page = list(drafts[:PAGE_SIZE + 1])
    return {"results": [_summary(draft) for draft in page[:PAGE_SIZE]],
            "next_before": page[PAGE_SIZE - 1].pk if len(page) > PAGE_SIZE else None}


@transaction.atomic
def read_form_057_draft_pdf(*, actor, business_id, draft_id):
    _lock_business(actor, business_id)
    draft = _allowed_drafts(actor, business_id).filter(pk=draft_id).first()
    if draft is None:
        raise PermissionDenied()
    plaintext = decrypt_medical_value(draft.pdf_encrypted, business_id=business_id,
        subject_id=draft.pk, purpose=PDF_PURPOSE)
    try:
        body = base64.b64decode(plaintext, validate=True)
    except ValueError:
        raise MedicalDataUnavailable() from None
    if not body.startswith(b"%PDF-") or hashlib.sha256(body).hexdigest() != draft.sha256:
        raise MedicalDataUnavailable()
    write_actor_audit_log(actor=actor, action=AuditLog.Actions.DOWNLOAD, instance=draft, metadata={"purpose": "preview"})
    return body
