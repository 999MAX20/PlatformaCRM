"""Patient signature status for document versions already authorized by the caller."""

import secrets

from django.db.models import F, Q
from django.utils import timezone

from .egov_signing import _effective_state, _enabled, invitation_locked
from .egov_signing_models import MedicalEgovSigningAttempt
from .models import MedicalPatientSigningInvite
from .patient_sms_signing import MAX_FAILURES, sms_phone_digest
from .signing_services import sms_enabled


def signing_pilot_enabled(business_id):
    return _enabled(business_id) or sms_enabled(business_id)


def _sms_state(invite, business_id, now):
    if invite.session.state == "cancelled":
        return "cancelled"
    if invite.accepted_at:
        return "signed"
    if invite.expires_at <= now:
        return "expired"
    if invite.failures >= MAX_FAILURES:
        return "locked"
    if (invite.patient_revision != invite.current_revision
            or not secrets.compare_digest(invite.phone_hash, sms_phone_digest(business_id, invite.current_phone))):
        return "invalidated"
    return "pending" if invite.link_provider_accepted_at or invite.previewed else "invited"


def patient_signatures(business_id, version_ids):
    """Latest patient attempt per exact version. Never serialize a token, code or identity."""
    if not version_ids:
        return {}
    now = timezone.now()
    result = {}

    def record(version_id, started, method, state, signed_at):
        previous = result.get(version_id)
        if previous is None or started > previous[0]:
            result[version_id] = (started, {
                "method": method, "state": state, "signed_at": signed_at if state == "signed" else None,
            })

    if _enabled(business_id):
        attempts = MedicalEgovSigningAttempt.objects.filter(
            artifact__version_id__in=version_ids, artifact__version__document__business_id=business_id,
            document_state_revision=F("artifact__version__document__state_revision"),
            document_sha256=F("artifact__sha256"),
        ).filter(Q(state="signed") | Q(patient_revision=F("artifact__version__document__encounter__patient__revision")))
        for item in attempts.annotate(version_id=F("artifact__version_id")).only(
                "state", "started_at", "ended_at", "expires_at", "identity_failures"):
            state = "locked" if invitation_locked(item) else _effective_state(item)
            record(item.version_id, item.started_at, "egov", state, item.ended_at)
    if sms_enabled(business_id):
        invites = MedicalPatientSigningInvite.objects.filter(
            session__artifact__version_id__in=version_ids, session__adapter="synthetic",
            session__artifact__version__document__business_id=business_id,
        ).filter(
            Q(state_revision=F("session__artifact__version__document__state_revision"))
            | Q(accepted_at__isnull=False,
                session_id=F("session__artifact__version__finalization__signing_session_id"))
        ).annotate(
            current_revision=F("session__artifact__version__document__encounter__patient__revision"),
            current_phone=F("session__artifact__version__document__encounter__patient__client__normalized_phone"),
            version_id=F("session__artifact__version_id"),
        ).select_related("session").only(
            "session__state", "session__created_at", "accepted_at", "expires_at", "link_provider_accepted_at",
            "failures", "previewed", "patient_revision", "phone_hash",
        )
        for invite in invites:
            record(invite.version_id, invite.session.created_at, "sms", _sms_state(invite, business_id, now),
                   invite.accepted_at)
    return {key: status for key, (_, status) in result.items()}
