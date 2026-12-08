"""Read and configure account metadata without asserting an opening balance."""
from django.db import IntegrityError, transaction
from django.db.models import Q
from rest_framework.exceptions import PermissionDenied, ValidationError

from apps.analytics.manual_finance import manual_finance_allowed
from apps.branches.access import accessible_branches, assert_all_branch_access
from apps.businesses.access import Actions, Resources, can, can_view_sensitive_field
from apps.businesses.models import RolePermission
from apps.core.audit import write_actor_audit_log
from apps.core.idempotency import CRMCommandResult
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


def directory(actor, business, *, kind=None, branch=None, cursor=None):
    branches = visible_branches(actor, business).order_by("name", "id")
    current = account_branch(actor, business, branch)
    registers, configured = active_account_sources(business, branches)
    if current:
        configured = configured.filter(branch=current)
        registers = registers.filter(branch=current)
    if kind and kind != "cash":
        configured = configured.filter(kind=kind)
    if cursor:
        key, record_id = cursor
        configured = configured.filter(pk__gt=record_id) if key == "account" else configured
        registers = registers.filter(pk__gt=record_id) if key == "cash" else registers.none()

    rows = []
    if not kind or kind == "cash":
        rows = [account_item(row, "cash") for row in registers.select_related("branch").order_by("pk")[:51]]
    if kind != "cash" and len(rows) < 51:
        rows.extend(account_item(row, row.kind)
                    for row in configured.select_related("branch").order_by("pk")[:51 - len(rows)])
    last = rows[49] if len(rows) > 50 else None
    return {"items": rows[:50], "next": None if last is None else {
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
