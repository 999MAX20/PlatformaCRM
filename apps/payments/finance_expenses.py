"""Prepare manual expenses from configured CRM accounts without posting money."""
from zoneinfo import ZoneInfo

from django.db import IntegrityError, transaction
from django.db.models import F, Q
from django.utils import timezone
from rest_framework.exceptions import ValidationError

from apps.core.audit import write_actor_audit_log
from apps.core.idempotency import CRMCommandResult
from apps.core.models import AuditLog

from .cash_models import CashRegister
from .finance_account_models import FinanceAccount
from .finance_accounts import account_branch, visible_branches
from .finance_expense_models import ExpenseCategory, FinanceExpenseDraft


def draft_item(draft):
    source = draft.cash_register if draft.cash_register_id else draft.account
    return {"id": draft.pk, "title": draft.title, "category": draft.category.name, "branch": draft.branch.name,
            "account": source.name, "account_kind": "cash" if draft.cash_register_id else source.kind,
            "source_date": draft.source_date, "amount": format(draft.amount, ".2f"), "currency": draft.currency,
            "state": "draft", "evidence": draft.evidence}


def draft_list(actor, business, *, branch=None, before=None):
    location = account_branch(actor, business, branch)
    allowed = visible_branches(actor, business)
    drafts = FinanceExpenseDraft.objects.filter(business=business, branch__in=allowed, category__business=business).filter(
        Q(cash_register__branch=F("branch"))
        | (Q(account__business=business) & (Q(account__branch__isnull=True) | Q(account__branch=F("branch")))),
    ).select_related("branch", "category", "cash_register", "account")
    if location is not None:
        drafts = drafts.filter(branch=location)
    if before is not None:
        drafts = drafts.filter(pk__lt=before)
    rows = list(drafts.order_by("-pk")[:51])
    return {"items": [draft_item(row) for row in rows[:50]], "next": rows[49].pk if len(rows) > 50 else None}


def choices(actor, business, branch):
    location = account_branch(actor, business, branch)
    cash = CashRegister.objects.filter(branch=location).order_by("name", "id").values("id", "name")
    accounts = FinanceAccount.objects.filter(business=business).filter(Q(branch=location) | Q(branch__isnull=True))
    categories = ExpenseCategory.objects.filter(business=business).order_by("name", "id").values("id", "name")
    return {"cash": list(cash), "accounts": list(accounts.order_by("name", "id").values("id", "name", "kind")),
            "categories": list(categories)}


@transaction.atomic
def create_category(actor, business, *, name):
    key = name.casefold()
    try:
        with transaction.atomic():
            category = ExpenseCategory.objects.create(business=business, name=name, name_key=key)
    except IntegrityError:
        if ExpenseCategory.objects.filter(business=business, name_key=key).exists():
            raise ValidationError({"name": "An expense category with this name already exists."}) from None
        raise
    write_actor_audit_log(actor=actor, business=business, instance=category, action=AuditLog.Actions.CREATE,
                          metadata={"kind": "expense_category"})
    return CRMCommandResult(data={"id": category.pk, "name": category.name}, status_code=201, resource=category)


@transaction.atomic
def create_draft(actor, business, *, branch, category, title, source_date, amount, evidence, cash=None, account=None):
    branch = account_branch(actor, business, branch)
    if (cash is None) == (account is None):
        raise ValidationError({"account": "Select one account or one cash register."})
    category = ExpenseCategory.objects.filter(business=business, pk=category).first()
    if category is None:
        raise ValidationError({"category": "Select an available expense category."})
    if source_date > timezone.localdate(timezone=ZoneInfo(business.timezone)):
        raise ValidationError({"source_date": "Select a date through today in the business timezone."})
    if cash is not None:
        register = CashRegister.objects.filter(branch=branch, pk=cash).first()
        if register is None:
            raise ValidationError({"cash": "Select a register in the expense branch."})
        fields = {"cash_register": register}
    else:
        source = FinanceAccount.objects.filter(Q(branch=branch) | Q(branch__isnull=True), business=business, pk=account).first()
        if source is None:
            raise ValidationError({"account": "Select an account available in the expense branch."})
        fields = {"account": source}
    draft = FinanceExpenseDraft.objects.create(business=business, branch=branch, category=category, title=title,
        source_date=source_date, amount=amount, currency=business.currency, evidence=evidence, created_by=actor, **fields)
    write_actor_audit_log(actor=actor, business=business, instance=draft, action=AuditLog.Actions.CREATE,
                          metadata={"kind": "manual_expense_draft"})
    return CRMCommandResult(data=draft_item(draft), status_code=201, resource=draft)
