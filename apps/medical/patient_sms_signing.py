import hashlib
import re
import secrets
from datetime import timedelta
from urllib.parse import urlsplit

from django.conf import settings
from django.utils import timezone
from rest_framework.exceptions import NotFound, PermissionDenied, Throttled, ValidationError

from apps.core.domain_errors import InvalidTransition
from apps.integrations.providers import smsc
from .audit import write_patient_audit
from .document_content import read_document_revision
from .document_signing_prerequisites import assert_document_signing_prerequisites
from .identity_crypto import iin_digest, medical_request_digest
from .models import MedicalDocumentFinalization, MedicalPatientSigningInvite, MedicalSigningSession
from .signing_services import (
    _context, _event, _material, _signing_transaction, _synthetic_enabled,
    assert_signing_evidence, patient_sms_pilot_enabled,
)


CODE_LIFETIME = timedelta(minutes=5)
RESEND_INTERVAL = timedelta(seconds=60)
MAX_SENDS = 3
MAX_FAILURES = 5


def sms_preparation(context):
    """Report missing prerequisites without disclosing a phone number or IIN."""
    if not context.patient.iin_digest:
        return "iin"
    try:
        _phone(context)
    except ValidationError:
        return "phone"
    return "ready" if settings.MEDICAL_SMSC_API_KEY else "unavailable"


def _phone(context):
    phone = context.patient.client.normalized_phone
    if not re.fullmatch(r"7[67][0-9]{9}", phone or ""):
        raise ValidationError({"phone": "Check the patient's Kazakhstan mobile number."})
    return phone


def sms_phone_digest(business_id, phone):
    return medical_request_digest({"patient_sms_phone": phone}, business_id=business_id)


def patient_signing_link(token):
    origin = settings.FRONTEND_URL.rstrip("/")
    try:
        url = urlsplit(origin)
        valid_scheme = url.scheme == "https" or (
            url.scheme == "http" and url.hostname in {"localhost", "127.0.0.1", "::1"}
        )
        if (valid_scheme and url.hostname and not (url.username or url.password or url.path or url.query or url.fragment)
                and re.fullmatch(r"https?://[A-Za-z0-9.\-:\[\]]+", origin)):
            link = f"{origin}/medical-signing#{token}"
            if len(smsc.document_link_message(link)) <= 160:
                return link
    except ValueError:
        pass
    raise smsc.SmsUnavailable()


def _position(context, session):
    assert_signing_evidence(session)
    prerequisites = assert_document_signing_prerequisites(context.version)
    signed = session.events.filter(action="signed").count()
    signers = prerequisites["signers"]
    if (session.state != "pending" or session.submission_id != prerequisites["submission_id"]
            or signed >= len(signers) or signers[signed] != "patient_or_representative"):
        raise PermissionDenied()
    return signed + 1, len(signers)


@_signing_transaction
def invite_patient(*, actor, business_id, patient_id, version_id, session_id,
                   expected_revision, personally_verified, appointment_id=None, participation_id=None):
    if not patient_sms_pilot_enabled():
        raise PermissionDenied()
    _synthetic_enabled(business_id)
    if not personally_verified:
        raise ValidationError({"personally_verified": "Confirm the patient and their current phone in person."})
    basis = {"appointment_id": appointment_id, "participation_id": participation_id}
    context, role = _context(actor, business_id, patient_id, version_id, basis)
    encounter = context.version.document.encounter
    if role.member_id != encounter.primary_clinician_id or (
        appointment_id is not None and encounter.appointment_id != appointment_id
    ):
        raise PermissionDenied()
    session = MedicalSigningSession.objects.select_for_update().filter(
        pk=session_id, artifact__version=context.version, adapter="synthetic",
    ).first()
    if session is None or session.revision != expected_revision:
        raise InvalidTransition("The signing session changed; reload before continuing.")
    _position(context, session)
    _material(session.artifact)
    if MedicalPatientSigningInvite.objects.filter(session=session).exists():
        raise InvalidTransition("A patient link already exists. Cancel the session to replace it.")
    if not context.patient.iin_digest:
        raise ValidationError({"iin": "Record and verify the patient's IIN before sending a link."})
    token = secrets.token_urlsafe(32)
    link = patient_signing_link(token)
    MedicalPatientSigningInvite.objects.create(
        session=session, created_by=actor, participation_id=participation_id,
        token_hash=hashlib.sha256(token.encode()).hexdigest(),
        phone_hash=sms_phone_digest(context.business.pk, _phone(context)), patient_revision=context.patient.revision,
        state_revision=context.version.document.state_revision, expires_at=timezone.now() + timedelta(minutes=20),
    )
    write_patient_audit(actor=actor, business=context.business, patient=context.patient,
        action="read", document_version=context.version)
    return {"token": token, "message": smsc.document_link_message(link)}


def _active(token, *, signed_allowed=False):
    if not patient_sms_pilot_enabled():
        raise PermissionDenied()
    invite = MedicalPatientSigningInvite.objects.select_related(
        "created_by", "session__artifact__version__document__encounter",
    ).filter(token_hash=hashlib.sha256(token.encode()).hexdigest()).first()
    if invite is None or invite.expires_at <= timezone.now():
        raise PermissionDenied()
    version = invite.session.artifact.version
    _synthetic_enabled(version.document.business_id)
    encounter = version.document.encounter
    basis = ({"participation_id": invite.participation_id} if invite.participation_id is not None
             else {"appointment_id": encounter.appointment_id})
    try:
        context, role = _context(invite.created_by, encounter.business_id, encounter.patient_id,
            version.pk, basis)
        session = MedicalSigningSession.objects.select_for_update().get(pk=invite.session_id)
        invite = MedicalPatientSigningInvite.objects.select_for_update().get(pk=invite.pk)
        phone = _phone(context)
        if (role.member_id != encounter.primary_clinician_id
                or invite.expires_at <= timezone.now() or context.patient.revision != invite.patient_revision
                or not secrets.compare_digest(invite.phone_hash, sms_phone_digest(context.business.pk, phone))):
            raise PermissionDenied()
        document = context.version.document
        if invite.accepted_at:
            if not signed_allowed or session.state == "cancelled":
                raise PermissionDenied()
            if document.state_revision != invite.state_revision and (
                document.state != "finalized" or not MedicalDocumentFinalization.objects.filter(
                    version=context.version, signing_session=session,
                ).exists()
            ):
                raise PermissionDenied()
            assert_signing_evidence(session)
        elif document.state_revision != invite.state_revision:
            raise PermissionDenied()
        else:
            _position(context, session)
    except (InvalidTransition, NotFound, ValidationError):
        raise PermissionDenied() from None
    return context, session, invite, phone


@_signing_transaction
def _reserve_link(actor, version_id, token):
    context, session, invite, phone = _active(token)
    if invite.created_by_id != actor.pk or context.version.pk != version_id or invite.failures >= MAX_FAILURES:
        raise PermissionDenied()
    if invite.link_provider_accepted_at:
        return None
    _material(session.artifact)
    now = timezone.now()
    if invite.link_attempted_at and (remaining := (invite.link_attempted_at + timedelta(seconds=60) - now).total_seconds()) > 0:
        raise Throttled(wait=remaining)
    link = patient_signing_link(token)
    invite.link_attempted_at = now
    invite.save(update_fields=["link_attempted_at"])
    write_patient_audit(actor=actor, business=context.business, patient=context.patient,
        action="read", document_version=context.version)
    return invite.pk, phone, link


def send_patient_link(*, actor, version_id, token):
    reserved = _reserve_link(actor, version_id, token)
    if reserved is not None:
        invite_id, phone, link = reserved
        smsc.send_document_link(phone, link)
        MedicalPatientSigningInvite.objects.filter(pk=invite_id).update(link_provider_accepted_at=timezone.now())


def _check_iin(context, invite, iin):
    if invite.failures >= MAX_FAILURES:
        raise Throttled()
    digest = iin_digest(iin, business_id=context.business.pk)
    if context.patient.iin_digest and secrets.compare_digest(context.patient.iin_digest, digest):
        return True
    invite.failures += 1
    invite.save(update_fields=["failures"])
    return False


def _patient_status(context, invite, iin):
    now = timezone.now()
    deadline = min(invite.sent_at + CODE_LIFETIME, invite.expires_at) if invite.sent_at and invite.code_hash else None
    retry = invite.sent_at + RESEND_INTERVAL if invite.sent_at else None
    remaining = 0 if invite.accepted_at else max(0, MAX_SENDS - invite.sends)
    return {
        "clinic": context.business.name,
        "server_time": now,
        "code_expires_at": deadline if deadline and deadline > now else None,
        "retry_at": retry if retry and retry > now and remaining else None,
        "sends_left": remaining,
        "requested": bool(invite.sends),
        "title": read_document_revision(context.version)["template"]["title"],
        "revision": context.version.revision,
        "iin_masked": f"{iin[:3]}*******{iin[-2:]}",
        "reviewed": invite.previewed,
        "signed_at": invite.accepted_at,
        "expires_at": invite.expires_at,
    }


@_signing_transaction
def read_patient_invite(token, iin, *, action):
    context, session, invite, _ = _active(token, signed_allowed=True)
    if not _check_iin(context, invite, iin):
        return None
    if action == "status":
        return _patient_status(context, invite, iin)
    content = _material(session.artifact)
    if action == "preview" and not invite.previewed:
        invite.previewed = True
        invite.save(update_fields=["previewed"])
    return content


def _code_hash(invite, business_id, code):
    return medical_request_digest(
        {"patient_sms_code": code, "invite": invite.pk, "send": invite.sends}, business_id=business_id,
    )


@_signing_transaction
def _reserve_sms(token, iin):
    context, session, invite, phone = _active(token)
    if not _check_iin(context, invite, iin):
        return None
    _material(session.artifact)
    now = timezone.now()
    if invite.sends >= MAX_SENDS:
        raise Throttled()
    if invite.sent_at and (remaining := (invite.sent_at + RESEND_INTERVAL - now).total_seconds()) > 0:
        raise Throttled(wait=remaining)
    code = f"{secrets.randbelow(1_000_000):06d}"
    invite.sends += 1
    invite.sent_at = now
    # Revoke the previous code before delivery. A failed or late send must not activate a code.
    invite.code_hash = ""
    invite.save(update_fields=["sends", "sent_at", "code_hash"])
    return phone, code, invite.pk, invite.sends, _code_hash(invite, context.business.pk, code)


def request_patient_sms(token, iin):
    reserved = _reserve_sms(token, iin)
    if reserved is None:
        return False
    phone, code, invite_id, send_number, digest = reserved
    smsc.send_consent_code(phone, code)
    now = timezone.now()
    activated = MedicalPatientSigningInvite.objects.filter(
        pk=invite_id, sends=send_number, code_hash="", accepted_at__isnull=True, failures__lt=MAX_FAILURES,
        sent_at__gt=now - CODE_LIFETIME, expires_at__gt=now, session__state="pending",
    ).update(code_hash=digest)
    if not activated:
        raise InvalidTransition("This code request is no longer current.")
    return True


@_signing_transaction
def confirm_patient_code(token, iin, code):
    context, session, invite, _ = _active(token)
    if not _check_iin(context, invite, iin):
        return None
    if not invite.previewed:
        raise InvalidTransition("Review the exact PDF before confirming.")
    now = timezone.now()
    if not invite.code_hash or not invite.sent_at or invite.sent_at + CODE_LIFETIME <= now:
        return False
    if not secrets.compare_digest(invite.code_hash, _code_hash(invite, context.business.pk, code)):
        invite.failures += 1
        invite.save(update_fields=["failures"])
        return False
    _material(session.artifact)
    position, total = _position(context, session)
    invite.accepted_at = now
    invite.expires_at = now + timedelta(hours=72)
    invite.code_hash = ""
    invite.save(update_fields=["accepted_at", "expires_at", "code_hash"])
    session.revision += 1
    if position == total:
        session.state, session.ended_at = "completed", now
    session.save(update_fields=["revision", "state", "ended_at"])
    _event(context, session, None, "signed", {
        "adapter": session.adapter, "sha256": session.artifact.sha256, "patient_sms_invite": invite.pk,
        "phone_hash": invite.phone_hash, "patient_id": context.patient.pk,
    }, signer="patient_or_representative", position=position)
    return _patient_status(context, invite, iin)
