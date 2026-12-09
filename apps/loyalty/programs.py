from decimal import Decimal

from django.conf import settings
from django.db import transaction
from django.db.models import OuterRef, Q, Subquery
from django.shortcuts import get_object_or_404

from apps.core.audit import write_actor_audit_log
from apps.core.domain_errors import InvalidTransition
from apps.core.idempotency import CRMCommandResult, canonical_request_hash
from apps.core.models import AuditLog

from .models import LoyaltyProgram, LoyaltyProgramDraft


def draft_data(draft):
    return {"id": draft.program_id, "revision": draft.revision, "audience": draft.program.audience,
            "name": draft.name, "method": draft.method, "value": format(draft.value, ".2f"), "starts_on": draft.starts_on,
            "ends_on": draft.ends_on,
            "budget_points": None if draft.budget_points is None else format(draft.budget_points, ".2f"),
            "evidence": draft.evidence, "state": "draft"}


def owned_drafts(business):
    return LoyaltyProgramDraft.objects.select_related("program").filter(program__issuer=business)


def latest_drafts(business, *, audience=None, start=None, end=None, before=None):
    latest = LoyaltyProgramDraft.objects.filter(program_id=OuterRef("program_id")).values("pk")[:1]
    rows = owned_drafts(business).filter(pk=Subquery(latest)).order_by("-program_id")
    if audience:
        rows = rows.filter(program__audience=audience)
    if start is not None or end is not None:
        rows = rows.exclude(starts_on__isnull=True, ends_on__isnull=True)
    if start is not None:
        rows = rows.filter(Q(ends_on__isnull=True) | Q(ends_on__gte=start))
    if end is not None:
        rows = rows.filter(Q(starts_on__isnull=True) | Q(starts_on__lte=end))
    if before is not None:
        rows = rows.filter(program_id__lt=before)
    return rows


def export_snapshot(business, **filters):
    limit = settings.EXPORT_SYNC_MAX_ROWS
    selected = list(latest_drafts(business, **filters)[:limit + 1])
    if len(selected) > limit:
        return {"state": "too_many", "limit": limit}, []
    rows = [draft_data(row) for row in selected]
    revision = canonical_request_hash([business.pk, filters, rows])
    return {"state": "ready", "revision": revision}, rows


def append_draft(actor, program, revision, terms):
    draft = LoyaltyProgramDraft.objects.create(program=program, revision=revision, created_by=actor, **terms)
    write_actor_audit_log(actor=actor, business=program.issuer, instance=draft, action=AuditLog.Actions.CREATE,
                          metadata={"kind": "loyalty_program_draft", "program": program.pk, "revision": revision})
    return CRMCommandResult(data=draft_data(draft), status_code=201, resource=draft)


@transaction.atomic
def create_program(actor, business, *, audience, terms):
    program = LoyaltyProgram.objects.create(issuer=business, audience=audience)
    return append_draft(actor, program, 1, terms)


@transaction.atomic
def revise_program(actor, business, *, program_id, expected_revision, terms):
    program = get_object_or_404(LoyaltyProgram.objects.select_for_update(), issuer=business, pk=program_id)
    latest = program.drafts.values_list("revision", flat=True).first()
    if latest != expected_revision:
        raise InvalidTransition("Review the latest program draft before creating a new version.")
    return append_draft(actor, program, expected_revision + 1, terms)


def estimate(draft, *, amount, day):
    if (draft.starts_on and day < draft.starts_on) or (draft.ends_on and day > draft.ends_on):
        return {"state": "outside_period", "revision": draft.revision, "points": None, "budget": "not_applicable"}
    points = draft.value
    if draft.method == LoyaltyProgramDraft.Methods.PERCENT:
        points = amount * draft.value / Decimal("100")
    budget = "unknown"
    if draft.budget_points is not None:
        budget = "exceeded" if points > draft.budget_points else "within"
    return {"state": "estimate", "revision": draft.revision,
            "points": format(points.quantize(Decimal("0.000001")).normalize(), "f"), "budget": budget}
