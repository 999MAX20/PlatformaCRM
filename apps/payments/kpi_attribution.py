"""Version the human verification of performer shares for a confirmed fact."""
from decimal import Decimal

from django.db import transaction
from django.shortcuts import get_object_or_404
from rest_framework.exceptions import ValidationError

from apps.core.audit import write_actor_audit_log
from apps.core.domain_errors import InvalidTransition
from apps.core.idempotency import CRMCommandResult
from apps.core.models import AuditLog

from .kpi_attribution_models import KPIAttributionRevision, KPIAttributionShare
from .kpi_preview import BASES, eligible_events, performers
from .models import FinancialEvent


def event_row(business, basis, event_id):
    return get_object_or_404(FinancialEvent, business=business, currency="KZT", branch__business=business,
                             kind__in=BASES[basis], pk=event_id)


def revision_data(revision):
    return {"revision": revision.revision, "basis": revision.basis, "state": revision.state,
            "evidence": revision.evidence, "recorded_at": revision.recorded_at,
            "shares": [{"member": share.member_id, "percent": format(share.percent, ".2f")}
                       for share in revision.shares.all()]}


def attribution_history(business, *, basis, event_id, before=None):
    event = event_row(business, basis, event_id)
    versions = event.kpi_attributions.prefetch_related("shares")
    if before is not None:
        versions = versions.filter(revision__lt=before)
    rows = list(versions[:51])
    return {"event": event.pk, "eligible": eligible_events(business, basis).filter(pk=event.pk).exists(),
            "items": [revision_data(row) for row in rows[:50]], "next": rows[49].revision if len(rows) > 50 else None}


@transaction.atomic
def record_attribution(actor, business, *, basis, event_id, expected_revision, shares, verified, evidence):
    event = get_object_or_404(FinancialEvent.objects.select_for_update(of=("self",)), business=business,
                             currency="KZT", branch__business=business, kind__in=BASES[basis], pk=event_id)
    if not eligible_events(business, basis).filter(pk=event.pk).exists():
        raise InvalidTransition("The financial fact is no longer eligible for KPI.")
    latest = event.kpi_attributions.values_list("revision", flat=True).first() or 0
    if latest != expected_revision:
        raise InvalidTransition("Review the latest attribution before recording another revision.")
    people = {share["member"] for share in shares}
    if len(people) != len(shares) or people - {member.pk for member in performers(business, event, people)}:
        raise ValidationError({"shares": "Select distinct active performers allowed in the event branch."})
    total = sum((share["percent"] for share in shares), Decimal(0))
    if total > 100 or (verified and total != 100):
        raise ValidationError({"shares": "Confirmed shares must total 100%."})
    status = KPIAttributionRevision.States.CONFIRMED if verified else KPIAttributionRevision.States.REVIEW
    revision = KPIAttributionRevision.objects.create(event=event, basis=basis, revision=latest + 1,
                                                      state=status, evidence=evidence, recorded_by=actor)
    KPIAttributionShare.objects.bulk_create([
        KPIAttributionShare(attribution=revision, member_id=row["member"], percent=row["percent"]) for row in shares
    ])
    write_actor_audit_log(actor=actor, business=business, instance=revision, action=AuditLog.Actions.CREATE,
                          metadata={"kind": "kpi_attribution", "event": event.pk, "revision": revision.revision,
                                    "state": revision.state})
    return CRMCommandResult(data=revision_data(revision), status_code=201, resource=revision)
