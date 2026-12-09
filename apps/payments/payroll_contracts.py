"""Store employee documents as private proposals for separate review."""
import hashlib
import logging
from zipfile import BadZipFile, ZipFile

from django.conf import settings
from django.db import connection, transaction
from django.db.models import CharField, F
from django.db.models.functions import Cast
from django.shortcuts import get_object_or_404
from rest_framework.exceptions import PermissionDenied, ValidationError

from apps.billing.storage import assert_storage_quota_allows
from apps.businesses.access import user_is_business_owner
from apps.businesses.models import Business
from apps.core.audit import write_actor_audit_log
from apps.core.domain_errors import DomainAPIException, InvalidTransition
from apps.core.file_validation import normalize_extension, validate_file_upload
from apps.core.idempotency import CRMCommandResult, run_idempotent_crm_command
from apps.core.models import AuditLog, FileAttachment, safe_original_filename

from .payroll_contract_models import PayrollContractDraft
from .payroll_terms import employee_terms_member


FILE_TYPES = {"pdf": "application/pdf", "docx": "application/vnd.openxmlformats-officedocument.wordprocessingml.document",
              "jpg": "image/jpeg", "jpeg": "image/jpeg", "png": "image/png"}
FILE_ENTITY = "payroll_contract_draft"
logger = logging.getLogger(__name__)


class ContractStorageUnavailable(DomainAPIException):
    status_code = 503
    error_code = "payroll_contract_storage_unavailable"
    default_detail = "Payroll contract storage is unavailable."
    category = "temporary"


def contracts_available():
    return PayrollContractDraft._meta.db_table in connection.introspection.table_names()


def _checked_file(file):
    extension = normalize_extension(file.name)
    content_type = FILE_TYPES.get(extension)
    if content_type is None or file.content_type != content_type:
        raise ValidationError({"file": "Choose a supported file with a matching content type."})
    validate_file_upload(file, allowed_extensions=FILE_TYPES, allowed_content_types={content_type})
    if extension == "docx":
        try:
            with ZipFile(file) as package:
                paths = {item.casefold() for item in package.namelist()}
        except BadZipFile:
            paths = set()
        if not {"[content_types].xml", "word/document.xml"} <= paths or "word/vbaproject.bin" in paths:
            raise ValidationError({"file": "Choose a Word document without macros."})
    file.seek(0)
    digest, size = hashlib.sha256(), 0
    for chunk in file.chunks(64 * 1024):
        size += len(chunk)
        if size > settings.MAX_UPLOAD_SIZE_MB * 1024 * 1024:
            raise ValidationError({"file": "File exceeds the configured upload size."})
        digest.update(chunk)
    if size == 0 or size != file.size:
        raise ValidationError({"file": "File size could not be verified."})
    file.seek(0)
    return extension, content_type, digest.hexdigest(), size


def payroll_contract_selection(business, member):
    return PayrollContractDraft.objects.select_related("attachment").filter(
        business=business, member_number=member.pk, attachment__business=business,
        attachment__entity_type=FILE_ENTITY, attachment__entity_id=Cast(F("pk"), CharField()),
    )


def draft_data(draft):
    blob = draft.attachment
    return {
        "id": draft.pk, "revision": draft.revision, "kind": draft.kind, "number": draft.number,
        "signed_on": draft.signed_on.isoformat() if draft.signed_on is not None else None,
        "ends_on": draft.ends_on.isoformat() if draft.ends_on is not None else None,
        "filename": draft.filename, "size": blob.size, "scan_status": blob.scan_status,
        "can_download": blob.scan_status == FileAttachment.ScanStatuses.CLEAN and bool(blob.scan_sha256),
        "created_by": draft.created_by_id, "created_at": draft.created_at.isoformat(),
    }


def upload_contract(actor, business, *, member_number, file, key, terms):
    extension, content_type, digest, size = _checked_file(file)
    filename = safe_original_filename(file.name)
    stored = []
    try:
        with transaction.atomic(durable=True):
            business = Business.objects.select_for_update().get(pk=business.pk)
            if not user_is_business_owner(actor, business):
                raise PermissionDenied("Payroll document access is required.")
            member = employee_terms_member(business, member_number, for_update=True)
            if not member.is_active:
                raise InvalidTransition("The team membership is no longer active.")
            drafts = payroll_contract_selection(business, member)

            def operation():
                existing = drafts.filter(digest=digest).first()
                if existing is not None:
                    return CRMCommandResult(data={}, status_code=200, resource=existing)
                assert_storage_quota_allows(business, size)
                revision = (drafts.values_list("revision", flat=True).first() or 0) + 1
                opaque_name = f"document.{extension}"
                blob = FileAttachment(business=business, uploaded_by=actor, original_name=opaque_name,
                                      content_type=content_type, size=size, entity_type=FILE_ENTITY, entity_id="pending")
                try:
                    blob.file.save(opaque_name, file, save=False)
                except Exception:
                    raise ContractStorageUnavailable() from None
                stored.append((blob.file.storage, blob.file.name))
                blob.save(force_insert=True)
                draft = PayrollContractDraft.objects.create(business=business, member=member, member_number=member_number,
                    attachment=blob, digest=digest, filename=filename, revision=revision, created_by=actor, **terms)
                blob.entity_id = str(draft.pk)
                blob.save(update_fields=["entity_id"])
                write_actor_audit_log(actor=actor, business=business, instance=draft, action=AuditLog.Actions.CREATE,
                    metadata={"kind": "payroll_contract_draft", "member": member_number, "revision": revision})
                return CRMCommandResult(data={}, status_code=201, resource=draft)

            result = run_idempotent_crm_command(actor=actor, business=business, action="payroll.contract.upload",
                idempotency_key=key, payload={"member": member_number, "digest": digest, "filename": filename, "terms": terms},
                operation=operation)
            draft = get_object_or_404(drafts, pk=result.resource_id if result.replayed else result.resource.pk)
        return draft, result.status_code
    except Exception:
        for storage, filename in stored:
            try:
                storage.delete(filename)
            except Exception:
                logger.error("payroll_contract_storage_rollback_unavailable")
        raise
