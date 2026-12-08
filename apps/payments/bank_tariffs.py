"""Manual draft terms. A draft can estimate, but never posts a fee."""
from decimal import Decimal, ROUND_HALF_EVEN, ROUND_HALF_UP

from django.conf import settings
from django.db import transaction
from django.db.models import OuterRef, Q, Subquery
from django.shortcuts import get_object_or_404
from rest_framework.exceptions import PermissionDenied, ValidationError

from apps.analytics.manual_finance import manual_finance_allowed
from apps.branches.access import accessible_branches, assert_all_branch_access
from apps.businesses.access import Actions, Resources, can, can_view_sensitive_field
from apps.businesses.models import RolePermission
from apps.core.audit import write_actor_audit_log
from apps.core.domain_errors import InvalidTransition
from apps.core.idempotency import CRMCommandResult, canonical_request_hash
from apps.core.models import AuditLog

from .bank_tariff_models import BankTariff, BankTariffDraft
from .selectors import payment_business


ROUNDING = {
    BankTariffDraft.Rounding.HALF_UP: ROUND_HALF_UP,
    BankTariffDraft.Rounding.HALF_EVEN: ROUND_HALF_EVEN,
}


def tariff_business(actor, business_id, *, manage=False):
    business = payment_business(actor, business_id, Actions.MANAGE if manage else Actions.VIEW)
    permission = can(actor, business, Resources.PAYMENTS, Actions.MANAGE)
    if (business.currency != "KZT" or not manual_finance_allowed(business, actor)
            or not can_view_sensitive_field(actor, business, Resources.PAYMENTS, "amount")
            or (manage and permission.scope != RolePermission.Scopes.BUSINESS)):
        raise PermissionDenied("Network finance access is required.")
    assert_all_branch_access(actor, business)
    return business


def select_branch(actor, business, branch_id):
    if branch_id is None:
        return None
    branch = accessible_branches(actor, business, active_only=True).filter(pk=branch_id).first()
    if branch is None:
        raise ValidationError({"branch": "Select an available branch."})
    return branch


def tariff_rows(business):
    return BankTariffDraft.objects.filter(tariff__business=business).filter(
        Q(tariff__branch__isnull=True) | Q(tariff__branch__business=business),
    ).select_related("tariff__branch")


def draft_data(draft):
    tariff = draft.tariff
    return {
        "id": tariff.pk, "revision": draft.revision, "state": "draft",
        "bank": tariff.bank, "agreement": tariff.agreement, "product": tariff.product,
        "method": tariff.method, "installment_months": tariff.installment_months, "branch": tariff.branch_id,
        "branch_name": tariff.branch.name if tariff.branch_id else None,
        "effective_from": draft.effective_from, "effective_to": draft.effective_to,
        "percent": format(draft.percent, ".4f"), "fixed_fee": format(draft.fixed_fee, ".2f"),
        "minimum_fee": None if draft.minimum_fee is None else format(draft.minimum_fee, ".2f"),
        "maximum_fee": None if draft.maximum_fee is None else format(draft.maximum_fee, ".2f"),
        "rounding": draft.rounding, "evidence": draft.evidence, "created_at": draft.created_at,
    }


def append_draft(actor, business, tariff, revision, terms):
    draft = BankTariffDraft.objects.create(tariff=tariff, revision=revision, created_by=actor, **terms)
    write_actor_audit_log(actor=actor, business=business, instance=draft, action=AuditLog.Actions.CREATE,
                          metadata={"kind": "bank_tariff_draft", "tariff": tariff.pk, "revision": revision})
    return CRMCommandResult(data=draft_data(draft), status_code=201, resource=draft)


@transaction.atomic
def create_tariff(actor, business, *, identity, terms):
    identity = dict(identity)
    identity["branch"] = select_branch(actor, business, identity.get("branch"))
    tariff = BankTariff.objects.create(business=business, **identity)
    return append_draft(actor, business, tariff, 1, terms)


@transaction.atomic
def revise_tariff(actor, business, *, tariff_id, expected_revision, terms):
    tariff = get_object_or_404(BankTariff.objects.select_for_update(), business=business, pk=tariff_id)
    select_branch(actor, business, tariff.branch_id)
    latest = tariff.drafts.values_list("revision", flat=True).first()
    if latest != expected_revision:
        raise InvalidTransition("Review the latest tariff draft before creating a new version.")
    return append_draft(actor, business, tariff, expected_revision + 1, terms)


def latest_tariffs(business, *, branch=None, method=None, bank=None, agreement=None, installment_months=None, before=None):
    latest = BankTariffDraft.objects.filter(tariff_id=OuterRef("tariff_id")).values("pk")[:1]
    rows = tariff_rows(business).filter(pk=Subquery(latest))
    if branch is not None:
        rows = rows.filter(tariff__branch_id=branch)
    if method:
        rows = rows.filter(tariff__method=method)
    if bank:
        rows = rows.filter(tariff__bank__icontains=bank)
    if agreement:
        rows = rows.filter(tariff__agreement__iexact=agreement)
    if installment_months is not None:
        rows = rows.filter(tariff__installment_months=installment_months)
    if before is not None:
        rows = rows.filter(tariff_id__lt=before)
    return rows.order_by("-tariff_id")


def export_snapshot(business, *, branch=None, method=None, **filters):
    limit = settings.EXPORT_SYNC_MAX_ROWS
    selected = list(latest_tariffs(business, branch=branch, method=method, **filters)[:limit + 1])
    if len(selected) > limit:
        return {"state": "too_many", "limit": limit}, []
    rows = [draft_data(row) for row in selected]
    scope = [business.pk, branch, method]
    if filters:
        scope.append(filters)
    revision = canonical_request_hash([*scope, rows])
    return {"state": "ready", "revision": revision}, rows


def estimate_fee(draft, gross):
    fee = gross * draft.percent / Decimal("100") + draft.fixed_fee
    if draft.minimum_fee is not None:
        fee = max(fee, draft.minimum_fee)
    if draft.maximum_fee is not None:
        fee = min(fee, draft.maximum_fee)
    fee = fee.quantize(Decimal("0.01"), rounding=ROUNDING[draft.rounding])
    return {"state": "estimate", "currency": "KZT", "revision": draft.revision,
            "gross": format(gross, ".2f"), "fee": format(fee, ".2f"), "net": format(gross - fee, ".2f")}
