"""Versioned policy proposals. Drafts never generate accruals."""
from django.conf import settings
from django.db import transaction
from django.db.models import OuterRef, Q, Subquery
from django.shortcuts import get_object_or_404
from rest_framework.exceptions import ValidationError

from apps.branches.access import accessible_branches
from apps.businesses.models import BusinessMember
from apps.core.audit import write_actor_audit_log
from apps.core.domain_errors import InvalidTransition
from apps.core.idempotency import CRMCommandResult, canonical_request_hash
from apps.core.models import AuditLog
from .kpi_rule_models import KPIRewardRule, KPIRewardRuleDraft


def _scope(actor, business, *, branch, performer):
    location = person = None
    if branch is not None:
        location = accessible_branches(actor, business, active_only=True).filter(pk=branch).first()
        if location is None:
            raise ValidationError({"branch": "Select an available branch."})
    if performer is not None:
        person = BusinessMember.objects.filter(business=business, is_active=True, pk=performer).select_related("user").first()
        if person is None or (location and not accessible_branches(person.user, business, active_only=True).filter(pk=location.pk).exists()):
            raise ValidationError({"performer": "Select an active performer eligible at the branch."})
    return location, person


def draft_data(draft):
    return {
        "rule": draft.rule_id, "name": draft.rule.name, "version": draft.version, "status": "draft",
        "basis": draft.basis, "rate": format(draft.rate, ".2f"), "starts_on": draft.starts_on,
        "ends_on": draft.ends_on, "branch": draft.branch_id, "branch_name": draft.branch_name,
        "performer": draft.performer_id, "performer_name": draft.performer_name,
        "reason": draft.reason, "created_at": draft.created_at,
    }


def _append(actor, rule, version, *, branch, performer, **data):
    draft = KPIRewardRuleDraft.objects.create(
        rule=rule, version=version, branch=branch, branch_name=branch.name if branch else "",
        performer=performer, performer_name=(performer.user.full_name or performer.user.username)[:255] if performer else "",
        created_by=actor, **data,
    )
    write_actor_audit_log(actor=actor, business=rule.business, instance=draft, action=AuditLog.Actions.CREATE,
                          metadata={"kind": "kpi_rule_draft", "rule": rule.pk, "version": version})
    return CRMCommandResult(data=draft_data(draft), status_code=201, resource=draft)


@transaction.atomic
def create_rule(actor, business, *, name, branch=None, performer=None, **data):
    location, person = _scope(actor, business, branch=branch, performer=performer)
    rule = KPIRewardRule.objects.create(business=business, name=name)
    return _append(actor, rule, 1, branch=location, performer=person, **data)


@transaction.atomic
def revise_rule(actor, business, *, rule_id, expected_version, branch=None, performer=None, **data):
    rule = get_object_or_404(KPIRewardRule.objects.select_for_update(), business=business, pk=rule_id)
    latest = rule.drafts.order_by("-version").values_list("version", flat=True).first()
    if latest != expected_version:
        raise InvalidTransition("Review the latest rule draft before creating a new version.")
    location, person = _scope(actor, business, branch=branch, performer=performer)
    return _append(actor, rule, latest + 1, branch=location, performer=person, **data)


def _latest_drafts(business):
    latest = KPIRewardRuleDraft.objects.filter(rule_id=OuterRef("rule_id")).order_by("-version").values("pk")[:1]
    return KPIRewardRuleDraft.objects.filter(rule__business=business, pk=Subquery(latest)).select_related("rule")


def draft_selection(business, *, basis=None, effective_on=None, branch=None, performer=None):
    queryset = _latest_drafts(business)
    if basis is not None:
        queryset = queryset.filter(basis=basis)
    if effective_on is not None:
        queryset = queryset.filter(starts_on__lte=effective_on).filter(Q(ends_on__isnull=True) | Q(ends_on__gte=effective_on))
    if branch is not None:
        queryset = queryset.filter(Q(branch_id=branch) | Q(branch__isnull=True, branch_name=""))
    if performer is not None:
        queryset = queryset.filter(Q(performer_id=performer) | Q(performer__isnull=True, performer_name=""))
    return queryset.order_by("-rule_id")


def list_latest_drafts(business, before=None, include_export=False, **filters):
    metadata = {}
    if include_export:
        export, drafts = draft_export_snapshot(business, **filters)
        metadata["export"] = export
        if export["state"] == "ready":
            rows = [draft for draft in drafts if before is None or draft["rule"] < before][:101]
            return metadata | draft_page(rows)
    queryset = draft_selection(business, **filters)
    if before is not None:
        queryset = queryset.filter(rule_id__lt=before)
    return metadata | draft_page([draft_data(row) for row in queryset[:101]])


def draft_page(rows):
    return {"items": rows[:100], "next": rows[99]["rule"] if len(rows) > 100 else None}


def draft_export_snapshot(business, **filters):
    limit = settings.EXPORT_SYNC_MAX_ROWS
    rows = list(draft_selection(business, **filters)[:limit + 1])
    if len(rows) > limit:
        return {"state": "too_many", "limit": limit}, []
    drafts = [draft_data(row) for row in rows]
    revision = canonical_request_hash([business.pk, filters, drafts])
    return {"state": "ready", "revision": revision}, drafts


def draft_overlaps(business, rule_id, version):
    selected = get_object_or_404(KPIRewardRuleDraft, rule__business=business, rule_id=rule_id, version=version)
    rule_scope = {
        "branch": (selected.branch_id, selected.branch_name),
        "performer": (selected.performer_id, selected.performer_name),
    }
    result = {"state": "ready", "items": [], "truncated": False}
    if any(identifier is None and name for identifier, name in rule_scope.values()):
        return result | {"state": "unavailable_scope"}

    matches = _latest_drafts(business).exclude(rule_id=rule_id).filter(basis=selected.basis).filter(
        Q(ends_on__isnull=True) | Q(ends_on__gte=selected.starts_on),
    )
    if selected.ends_on is not None:
        matches = matches.filter(starts_on__lte=selected.ends_on)
    for field, (identifier, _) in rule_scope.items():
        unrestricted = Q(**{f"{field}__isnull": True, f"{field}_name": ""})
        scope = Q(**{f"{field}_id": identifier}) if identifier is not None else Q(**{f"{field}__business": business})
        matches = matches.filter(unrestricted | scope)
    rows = list(matches.order_by("starts_on", "rule_id")[:51])
    return result | {"items": [draft_data(row) for row in rows[:50]], "truncated": len(rows) > 50}
