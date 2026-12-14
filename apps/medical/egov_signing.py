import base64
import hashlib
import json
import secrets
from datetime import timedelta

from django.conf import settings
from django.db import transaction
from django.db.models import Q
from django.utils import timezone
from rest_framework.exceptions import NotFound, PermissionDenied, Throttled, ValidationError

from apps.core.domain_errors import InvalidTransition, ProviderUnavailable
from apps.core.file_scanning import FileQuarantined
from apps.integrations.providers import smsc
from apps.integrations.providers.egov_signing import EgovSigningGateway
from apps.integrations.providers.nca_document_signature import (
    MAX_DOCUMENT_BYTES, NcaTrustConfig, NcaVerificationError, verify_detached_document_cms,
)
from .audit import write_patient_audit
from .document_content import read_document_revision
from .document_signing_prerequisites import assert_document_signing_prerequisites
from .egov_signing_models import MedicalEgovSigningAttempt
from .identity_crypto import decrypt_medical_value, encrypt_medical_value, iin_digest, medical_request_digest
from .models import MedicalDocumentArtifact, MedicalSigningSession
from .signing_services import _context, _material, _signing_transaction
from .patient_sms_signing import _phone, patient_signing_link


State = MedicalEgovSigningAttempt.State
ACTIVE = {State.INVITED, State.STARTING, State.PENDING, State.CANCELLING}
ACCEPTS_RESULT = {State.STARTING, State.PENDING}
BLOCKS_SYNTHETIC = ACTIVE | {State.SIGNED}
PATIENT_SIGNERS = ["patient_or_representative"]
MAX_IDENTITY_FAILURES = 5


def _trust_config():
    return NcaTrustConfig(
        settings.NCA_IDENTITY_JAVA_PATH, settings.NCA_IDENTITY_CLASSPATH,
        settings.NCA_IDENTITY_POLICY_PATH, settings.NCA_IDENTITY_POLICY_SHA256, False,
    )


def _enabled(business_id):
    return (
        business_id > 0 and settings.ENVIRONMENT in {"development", "local", "test"}
        and settings.MEDICAL_EGOV_PILOT_BUSINESS_ID == business_id
        and bool(settings.MEDICAL_EGOV_PILOT_GATEWAY_URL and settings.MEDICAL_EGOV_PILOT_GATEWAY_TOKEN
                 and settings.NCA_IDENTITY_JAVA_PATH and settings.NCA_IDENTITY_CLASSPATH
                 and settings.NCA_IDENTITY_POLICY_PATH and settings.NCA_IDENTITY_POLICY_SHA256)
    )


def blocks_synthetic_signing(submission_id):
    if not submission_id:
        return False
    return MedicalEgovSigningAttempt.objects.filter(submission_id=submission_id).filter(
        Q(state=State.SIGNED) | Q(state__in=ACTIVE, expires_at__gt=timezone.now()),
    ).exists()


def _basis(scope):
    return {key: scope[key] for key in ("appointment_id", "participation_id", "correction_access_id", "head_branch_id")
            if scope.get(key) is not None}


def _authorized(scope):
    if not _enabled(scope["business_id"]):
        raise PermissionDenied()
    context, role = _context(
        scope["actor"], scope["business_id"], scope["patient_id"], scope["version_id"],
        _basis(scope),
    )
    if role.member_id != context.version.document.encounter.primary_clinician_id:
        raise PermissionDenied()
    prerequisites = assert_document_signing_prerequisites(context.version)
    if prerequisites["signers"] != PATIENT_SIGNERS or not (context.patient.iin_encrypted and context.patient.iin_digest):
        raise InvalidTransition("The local eGov pilot requires a single verified patient signer.")
    return context, prerequisites["submission_id"]


def _attempts(context, submission_id):
    return MedicalEgovSigningAttempt.objects.filter(
        submission_id=submission_id, artifact__version=context.version,
    )


def _effective_state(item):
    return State.EXPIRED if item.state in ACTIVE and item.expires_at <= timezone.now() else item.state


def invitation_locked(item):
    # A blocked link cannot start a new request. An already pending remote result can still arrive.
    return _effective_state(item) == State.INVITED and item.identity_failures >= MAX_IDENTITY_FAILURES


def _data(context, item, gateway, *, patient=False):
    state = _effective_state(item)
    url = None
    if patient and state == State.PENDING:
        saved = decrypt_medical_value(item.launch_encrypted, business_id=context.business.pk,
                                     subject_id=item.pk.int, purpose="egov_launch")
        try:
            url = gateway.launch_url(saved)
        except ValueError:
            pass
    return {"id": str(item.pk), "artifact_id": item.artifact_id, "state": state,
            "expires_at": item.expires_at,
            "remaining_ms": max(0, int((item.expires_at - timezone.now()).total_seconds() * 1000)),
            "signed_at": item.ended_at if state == State.SIGNED else None} | (
                {"launch_url": url} if patient else {"sms_sent": item.sms_sent_at is not None, "locked": invitation_locked(item)}
            )


def _basis_matches(context, item):
    return (
        item.document_state_revision == context.version.document.state_revision
        and item.patient_revision == context.patient.revision
        and item.document_sha256 == item.artifact.sha256
    )


@transaction.atomic
def egov_signing_status(*, artifact, **scope):
    if not _enabled(scope["business_id"]):
        return None
    try:
        context, submission_id = _authorized(scope)
        gateway = EgovSigningGateway()
    except (PermissionDenied, InvalidTransition, ProviderUnavailable):
        return None
    if MedicalSigningSession.objects.filter(submission_id=submission_id, state__in=["pending", "completed"]).exists():
        return None
    item = _attempts(context, submission_id).select_related("artifact").order_by("-started_at", "-pk").first()
    if item is not None and (item.created_by_id != scope["actor"].pk or not _basis_matches(context, item)):
        return None
    state = _effective_state(item) if item is not None else None
    if state in {State.INVITED, State.STARTING}:
        artifact = item.artifact
    too_large = artifact is not None and artifact.attachment.size > MAX_DOCUMENT_BYTES
    locked = item is not None and invitation_locked(item)
    return {
        "current": _data(context, item, gateway) if item is not None else None,
        "can_start": not too_large and not locked and (state == State.INVITED or state not in BLOCKS_SYNTHETIC),
        "too_large": too_large,
        "can_send_sms": not locked and bool(settings.MEDICAL_SMSC_API_KEY),
    }


def _audit(context, actor, item):
    write_patient_audit(actor=actor, business=context.business, patient=context.patient,
                        action="document_signing_changed", document_version=context.version, egov_attempt=item)


def _finish(context, actor, item, state, proof=""):
    item.state = state
    item.ended_at = timezone.now()
    item.launch_encrypted = ""
    item.evidence_encrypted = proof
    item.invite_encrypted = ""
    item.next_check_at = None
    item.save(update_fields=("state", "ended_at", "launch_encrypted", "evidence_encrypted", "invite_encrypted", "next_check_at"))
    _audit(context, actor, item)



@_signing_transaction
def invite_egov_signing(*, artifact_id, idempotency_key, **scope):
    context, submission_id = _authorized(scope)
    if not isinstance(idempotency_key, str) or not idempotency_key.strip() or len(idempotency_key) > 128:
        raise ValidationError({"idempotency_key": "Provide an idempotency key of at most 128 characters."})
    artifact = MedicalDocumentArtifact.objects.select_related("attachment").filter(
        pk=artifact_id, version=context.version, rendition="signing", format="pdf",
    ).first()
    if artifact is None:
        raise NotFound()
    if artifact.attachment.size > MAX_DOCUMENT_BYTES:
        raise ValidationError({"artifact_id": "This PDF exceeds the local eGov limit of 96 KiB."})
    attempts = _attempts(context, submission_id).select_for_update()
    digest = medical_request_digest({"operation": "egov_invite", "actor": scope["actor"].pk, "key": idempotency_key},
                                    business_id=context.business.pk)
    current = attempts.filter(state__in=BLOCKS_SYNTHETIC).first()
    if current is not None and _effective_state(current) == State.EXPIRED:
        _finish(context, current.created_by, current, State.EXPIRED)
        current = None
    item = attempts.filter(command_digest=digest).first() or current
    if item is not None:
        if item.created_by_id != scope["actor"].pk:
            raise PermissionDenied()
        if (item.artifact_id != artifact.pk or not _basis_matches(context, item)
                or not item.invite_encrypted or invitation_locked(item)):
            raise InvalidTransition("Reload to create a new signing link.")
        return {"id": str(item.pk), "link": _invite_link(context, item)}
    if MedicalSigningSession.objects.filter(submission_id=submission_id, state__in=["pending", "completed"]).exists():
        raise InvalidTransition("This review already has a signing session.")
    if len(_material(artifact)) > MAX_DOCUMENT_BYTES:
        raise ValidationError({"artifact_id": "This PDF exceeds the local eGov limit of 96 KiB."})
    token = secrets.token_urlsafe(32)
    now = timezone.now()
    item = MedicalEgovSigningAttempt(
        artifact=artifact, submission_id=submission_id, created_by=scope["actor"], command_digest=digest,
        state=State.INVITED, token_hash=hashlib.sha256(token.encode("ascii")).hexdigest(),
        access_basis=_basis(scope), document_sha256=artifact.sha256,
        document_state_revision=context.version.document.state_revision, patient_revision=context.patient.revision,
        started_at=now, expires_at=now + timedelta(minutes=20),
    )
    item.invite_encrypted = encrypt_medical_value(token, business_id=context.business.pk, subject_id=item.pk.int,
                                                 purpose="egov_invite")
    link = patient_signing_link(f"egov.{token}")
    item.save()
    _audit(context, scope["actor"], item)
    return {"id": str(item.pk), "link": link}


def _invite_link(context, item):
    token = decrypt_medical_value(item.invite_encrypted, business_id=context.business.pk,
                                  subject_id=item.pk.int, purpose="egov_invite")
    return patient_signing_link(f"egov.{token}")


def _locked(scope, session_id):
    context, submission_id = _authorized(scope)
    item = _attempts(context, submission_id).select_for_update().select_related("artifact__attachment").filter(
        pk=session_id,
    ).first()
    if item is None:
        raise NotFound()
    if item.created_by_id != scope["actor"].pk:
        raise PermissionDenied()
    if not _basis_matches(context, item):
        raise InvalidTransition("The document or patient identity changed.")
    if _effective_state(item) == State.EXPIRED and item.state in ACTIVE:
        _finish(context, scope["actor"], item, State.EXPIRED)
    return context, item


@_signing_transaction
def _read_current(scope, session_id, *, cancelling=False, verification=False):
    context, item = _locked(scope, session_id)
    if cancelling and item.state == State.INVITED:
        _finish(context, scope["actor"], item, State.CANCELLED)
    elif cancelling and item.state in ACCEPTS_RESULT:
        item.state = State.CANCELLING
        item.launch_encrypted = ""
        item.save(update_fields=("state", "launch_encrypted"))
        _audit(context, scope["actor"], item)
    if verification and item.state in ACCEPTS_RESULT:
        iin = decrypt_medical_value(context.patient.iin_encrypted, business_id=context.business.pk,
                                    subject_id=context.patient.client_id, purpose="iin")
        return context, item, (_material(item.artifact), iin)
    return context, item, None


@_signing_transaction
def _save_remote(scope, session_id, gateway, state, *, url="", evidence=None):
    context, item = _locked(scope, session_id)
    acceptable = item.state in ACCEPTS_RESULT or state == State.CANCELLED and item.state == State.CANCELLING
    if not acceptable:
        return _data(context, item, gateway)
    if state == State.PENDING and item.state == State.STARTING:
        item.state = State.PENDING
        item.launch_encrypted = encrypt_medical_value(
            gateway.launch_url(url), business_id=context.business.pk, subject_id=item.pk.int, purpose="egov_launch",
        )
        item.next_check_at = timezone.now()
        item.save(update_fields=("state", "launch_encrypted", "next_check_at"))
        _audit(context, scope["actor"], item)
    elif state != State.PENDING:
        proof = encrypt_medical_value(
            json.dumps(evidence, sort_keys=True), business_id=context.business.pk, subject_id=item.pk.int, purpose="egov_cms",
        ) if state == State.SIGNED else ""
        _finish(context, scope["actor"], item, state, proof)
    return _data(context, item, gateway)


def _receive(scope, item, gateway, result):
    if result.state != "signed":
        return _save_remote(scope, item.pk, gateway, result.state, url=result.launch_url)
    context, item, material = _read_current(scope, item.pk, verification=True)
    if material is None:
        return _data(context, item, gateway)
    pdf, iin = material
    received_at = timezone.now()
    try:
        verified = verify_detached_document_cms(
            _trust_config(), original=pdf, cms=result.cms, expected_sha256=item.document_sha256,
            expected_iin=iin, started_at=item.started_at, received_at=received_at,
        )
    except NcaVerificationError as error:
        if error.code in {"VERIFIER_UNAVAILABLE", "TRUST_INDETERMINATE"}:
            raise ProviderUnavailable() from None
        return _save_remote(scope, item.pk, gateway, State.REJECTED)
    evidence = {
        "profile": verified.trust_profile, "document_sha256": verified.original_sha256,
        "cms_sha256": verified.cms_sha256, "certificate_sha256": verified.certificate_sha256,
        "policy_sha256": settings.NCA_IDENTITY_POLICY_SHA256, "timestamp_at": verified.timestamp_at.isoformat(),
        "received_at": received_at.isoformat(), "cms": base64.b64encode(result.cms).decode("ascii"),
        "submission_id": item.submission_id, "artifact_id": item.artifact_id, "patient_revision": item.patient_revision,
    }
    return _save_remote(scope, item.pk, gateway, State.SIGNED, evidence=evidence)



def _scope(item):
    encounter = item.artifact.version.document.encounter
    return dict(actor=item.created_by, business_id=encounter.business_id, patient_id=encounter.patient_id,
                version_id=item.artifact.version_id, **item.access_basis)


def _lookup(**filters):
    return MedicalEgovSigningAttempt.objects.select_related(
        "created_by", "artifact__version__document__encounter",
    ).filter(**filters).first()


def _private_item(context, item, iin):
    if item.identity_failures >= MAX_IDENTITY_FAILURES:
        raise Throttled()
    if not secrets.compare_digest(context.patient.iin_digest, iin_digest(iin, business_id=context.business.pk)):
        item.identity_failures += 1
        item.save(update_fields=["identity_failures"])
        return False
    return True


@_signing_transaction
def _patient_command(token, iin, action):
    candidate = _lookup(token_hash=hashlib.sha256(token.encode("ascii")).hexdigest())
    if candidate is None or not candidate.access_basis:
        raise PermissionDenied()
    scope = _scope(candidate)
    try:
        context, item = _locked(scope, candidate.pk)
    except (NotFound, InvalidTransition, ValidationError):
        raise PermissionDenied() from None
    if item.expires_at <= timezone.now() or item.state not in ACCEPTS_RESULT | {State.INVITED, State.SIGNED}:
        return False
    if not _private_item(context, item, iin):
        return None
    if action == "preview":
        if item.state not in ACCEPTS_RESULT | {State.INVITED, State.SIGNED} or item.expires_at <= timezone.now():
            raise PermissionDenied()
        pdf = _material(item.artifact)
        if not item.previewed:
            item.previewed = True
            item.save(update_fields=["previewed"])
            write_patient_audit(actor=scope["actor"], business=context.business, patient=context.patient,
                                action="read", document_version=context.version)
        return pdf
    if action == "start":
        if item.state == State.INVITED:
            if not item.previewed:
                raise InvalidTransition("Read the document before signing.")
            now = timezone.now()
            item.state = State.STARTING
            item.started_at = now
            item.expires_at = min(item.expires_at, now + timedelta(minutes=10))
            item.save(update_fields=["state", "started_at", "expires_at"])
            _audit(context, scope["actor"], item)
        if item.state == State.STARTING:
            return scope, item, _material(item.artifact)
    return scope, item, None


@_signing_transaction
def _patient_status(scope, session_id, gateway):
    context, item = _locked(scope, session_id)
    if item.expires_at <= timezone.now() or item.state not in ACCEPTS_RESULT | {State.INVITED, State.SIGNED}:
        raise PermissionDenied()
    data = _data(context, item, gateway, patient=True)
    return {"state": data["state"], "launch_url": data["launch_url"], "expires_at": item.expires_at,
            "server_time": timezone.now(),
            "signed_at": data["signed_at"], "reviewed": item.previewed, "revision": context.version.revision,
            "title": read_document_revision(context.version)["template"]["title"], "clinic": context.business.name}


def patient_egov_signing(token, iin, action):
    result = _patient_command(token, iin, action)
    if result is False:
        raise PermissionDenied()
    if result is None or action == "preview":
        return result
    scope, item, pdf = result
    gateway = EgovSigningGateway()
    if pdf is not None:
        _receive(scope, item, gateway, gateway.start(item.pk, item.document_sha256, pdf, item.expires_at))
    elif action == "status" and item.state == State.PENDING:
        refresh_egov_result(item.pk)
    try:
        return _patient_status(scope, item.pk, gateway)
    except (NotFound, InvalidTransition, ValidationError):
        raise PermissionDenied() from None


@_signing_transaction
def _claim_result(scope, session_id):
    _, item = _locked(scope, session_id)
    now = timezone.now()
    if item.state != State.PENDING or (item.next_check_at is not None and item.next_check_at > now):
        return None
    item.next_check_at = now + timedelta(seconds=60)
    item.save(update_fields=["next_check_at"])
    return item


def _retry_result(item, seconds):
    # Release only this poll's claim. Concurrent revocation and completed verification take priority.
    MedicalEgovSigningAttempt.objects.filter(
        pk=item.pk, state=State.PENDING, next_check_at=item.next_check_at,
    ).update(next_check_at=timezone.now() + timedelta(seconds=seconds))


def refresh_egov_invite(*, session_id, **scope):
    """Allow the initiating clinician to check a pending result even without a local worker."""
    _, item, _ = _read_current(scope, session_id)
    if item.state == State.PENDING:
        refresh_egov_result(item.pk, notify_unavailable=True)


def refresh_egov_result(session_id, *, notify_unavailable=False):
    candidate = _lookup(pk=session_id, state=State.PENDING, token_hash__isnull=False)
    if candidate is None:
        return False
    scope = _scope(candidate)
    try:
        item = _claim_result(scope, session_id)
        if item is None:
            return False
        try:
            gateway = EgovSigningGateway()
            result = gateway.read(item.pk, item.document_sha256)
            _receive(scope, item, gateway, result)
        except ProviderUnavailable:
            _retry_result(item, seconds=10)
            if notify_unavailable:
                raise
            return False
        if result.state == "pending":
            _retry_result(item, seconds=5)
        return True
    except (NotFound, InvalidTransition, PermissionDenied, ValidationError, FileQuarantined):
        return False


def revoke_egov_invite(*, session_id, **scope):
    gateway = EgovSigningGateway()
    context, item, _ = _read_current(scope, session_id, cancelling=True)
    if item.state == State.CANCELLING:
        gateway.cancel(item.pk, item.document_sha256)
        return _save_remote(scope, item.pk, gateway, State.CANCELLED)
    return _data(context, item, gateway)


@_signing_transaction
def _reserve_sms(scope, session_id):
    context, item = _locked(scope, session_id)
    if not settings.MEDICAL_SMSC_API_KEY or item.state != State.INVITED or invitation_locked(item):
        raise PermissionDenied()
    if item.sms_sent_at:
        return None
    now = timezone.now()
    if item.sms_attempted_at and item.sms_attempted_at + timedelta(seconds=60) > now:
        raise Throttled(wait=(item.sms_attempted_at + timedelta(seconds=60) - now).total_seconds())
    item.sms_attempted_at = now
    item.save(update_fields=["sms_attempted_at"])
    return item.pk, _phone(context), _invite_link(context, item)


def send_egov_invite(*, session_id, personally_verified, **scope):
    if not personally_verified:
        raise ValidationError({"personally_verified": "Confirm the patient's current phone before sending."})
    reservation = _reserve_sms(scope, session_id)
    if reservation is not None:
        identifier, phone, link = reservation
        smsc.send_document_link(phone, link)
        MedicalEgovSigningAttempt.objects.filter(pk=identifier).update(sms_sent_at=timezone.now())
