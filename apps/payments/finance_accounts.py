"""Read and configure account metadata without asserting an opening balance."""
from django.conf import settings
from django.db import IntegrityError, transaction
from django.db.models import Q
from rest_framework.exceptions import APIException, PermissionDenied, ValidationError

from apps.analytics.manual_finance import manual_finance_allowed
from apps.branches.access import accessible_branches, assert_all_branch_access
from apps.businesses.access import Actions, Resources, can, can_view_sensitive_field
from apps.businesses.models import RolePermission
from apps.core.audit import write_actor_audit_log
from apps.core.idempotency import CRMCommandResult, canonical_request_hash
from apps.core.models import AuditLog

from .cash_models import CashRegister
from .finance_account_models import FinanceAccount
from .selectors import payment_business


def account_business(actor, business_id, *, write=False):
    business = payment_business(actor, business_id, Actions.MANAGE if write else Actions.VIEW)
    grant = can(actor, business, Resources.PAYMENTS, Actions.MANAGE)
    if (business.currency != "KZT" or not manual_finance_allowed(business, actor)
            or not can_view_sensitive_field(actor, business, Resources.PAYMENTS, "amount")
            or (write and grant.scope != RolePermission.Scopes.BUSINESS)):
        raise PermissionDenied("Network finance access is required.")
    assert_all_branch_access(actor, business)
    return business


def visible_branches(actor, business):
    return accessible_branches(actor, business, active_only=True)


def account_branch(actor, business, branch_id):
    if branch_id is None:
        return None
    branch = visible_branches(actor, business).filter(pk=branch_id).first()
    if branch is None:
        raise ValidationError({"branch": "Select an available branch."})
    return branch


def account_item(account, kind):
    return {"id": account.pk, "name": account.name, "kind": kind, "branch": account.branch_id,
            "branch_name": account.branch.name if account.branch else None, "currency": "KZT",
            "balance": None, "balance_state": "opening_unverified"}


def active_account_sources(business, branches):
    return (
        CashRegister.objects.filter(branch__in=branches),
        FinanceAccount.objects.filter(business=business, currency=business.currency)
        .filter(Q(branch__isnull=True) | Q(branch__in=branches)),
    )


class AccountDirectoryChanged(APIException):
    status_code = 409
    default_detail = "Refresh the account directory before downloading."


def _directory_sources(actor, business, kind, branch):
    branches = visible_branches(actor, business).order_by("name", "id")
    current = account_branch(actor, business, branch)
    registers, configured = active_account_sources(business, branches)
    if current:
        configured = configured.filter(branch=current)
        registers = registers.filter(branch=current)
    if kind == "cash":
        configured = configured.none()
    elif kind:
        registers = registers.none()
        configured = configured.filter(kind=kind)
    return branches, registers, configured


def _items(registers, configured, limit):
    rows = [account_item(row, "cash") for row in registers.select_related("branch").order_by("pk")[:limit]]
    if len(rows) < limit:
        rows.extend(account_item(row, row.kind)
                    for row in configured.select_related("branch").order_by("pk")[:limit - len(rows)])
    return rows


def _export_snapshot(business, kind, branch, registers, configured):
    limit = settings.EXPORT_SYNC_MAX_ROWS
    items = _items(registers, configured, limit + 1)
    if len(items) > limit:
        return {"state": "too_many", "limit": limit}, []
    revision = canonical_request_hash([business.pk, kind, branch, items])
    return {"state": "ready", "revision": revision}, items


def export_rows(actor, business, *, kind=None, branch=None, revision):
    _, registers, configured = _directory_sources(actor, business, kind, branch)
    snapshot, rows = _export_snapshot(business, kind, branch, registers, configured)
    if snapshot["state"] != "ready" or snapshot["revision"] != revision:
        raise AccountDirectoryChanged()
    return rows


def _page_items(registers, configured, cursor):
    if cursor:
        key, record_id = cursor
        configured = configured.filter(pk__gt=record_id) if key == "account" else configured
        registers = registers.filter(pk__gt=record_id) if key == "cash" else registers.none()
    return _items(registers, configured, 51)


def directory(actor, business, *, kind=None, branch=None, cursor=None, include_export=False):
    branches, registers, configured = _directory_sources(actor, business, kind, branch)
    metadata = {}
    if include_export:
        snapshot, rows = _export_snapshot(business, kind, branch, registers, configured)
        metadata["export"] = snapshot
        if snapshot["state"] == "ready" and cursor:
            key, record_id = cursor
            rows = [row for row in rows if (row["kind"] != "cash", row["id"]) > (key == "account", record_id)]
    if not include_export or metadata["export"]["state"] == "too_many":
        rows = _page_items(registers, configured, cursor)
    last = rows[49] if len(rows) > 50 else None
    return metadata | {"items": rows[:50], "next": None if last is None else {
        "type": "cash" if last["kind"] == "cash" else "account", "after": last["id"],
    }, "branches": list(branches.values("id", "name")),
        "can_manage": can(actor, business, Resources.PAYMENTS, Actions.MANAGE).scope == RolePermission.Scopes.BUSINESS}


@transaction.atomic
def create_account(actor, business, *, kind, name, branch=None):
    location = account_branch(actor, business, branch)
    name_key = name.casefold()
    try:
        with transaction.atomic():
            account = FinanceAccount.objects.create(business=business, branch=location, name=name, name_key=name_key,
                                                    kind=kind, currency=business.currency, created_by=actor)
    except IntegrityError:
        if FinanceAccount.objects.filter(business=business, branch=location, name_key=name_key, kind=kind).exists():
            raise ValidationError({"name": "An account with this name already exists for this type and branch."}) from None
        raise
    write_actor_audit_log(actor=actor, business=business, instance=account, action=AuditLog.Actions.CREATE,
                          metadata={"kind": "finance_account", "account_type": kind})
    return CRMCommandResult(data=account_item(account, account.kind), status_code=201, resource=account)
