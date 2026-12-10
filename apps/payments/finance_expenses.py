"""Prepare manual expenses from configured CRM accounts without posting money."""
from zoneinfo import ZoneInfo

from django.db import IntegrityError, transaction
from django.db.models import F, Q
from django.shortcuts import get_object_or_404
from django.utils import timezone
from rest_framework.exceptions import PermissionDenied, ValidationError

from apps.branches.access import assert_branch_access
from apps.businesses.access import Actions
from apps.businesses.models import Business
from apps.core.audit import write_actor_audit_log
from apps.core.domain_errors import InvalidTransition
from apps.core.idempotency import CRMCommandResult
from apps.core.models import AuditLog

from .cash_models import CashRegister, CashShift
from .cash_shifts import cash_business, shifts_for
from .financial_events import record_cash_expense_event
from .finance_account_models import FinanceAccount
from .finance_accounts import account_branch, visible_branches
from .finance_expense_models import ExpenseCategory, FinanceExpenseDraft


def draft_item(draft):
    source = draft.cash_register if draft.cash_register_id else draft.account
    return {"id": draft.pk, "title": draft.title, "category": draft.category.name, "branch": draft.branch.name,
            "account": source.name, "account_kind": "cash" if draft.cash_register_id else source.kind,
            "source_date": draft.source_date, "amount": format(draft.amount, ".2f"), "currency": draft.currency,
            "state": "posted" if draft.posted_shift_id else "draft", "evidence": draft.evidence}


def expense_shift(actor, business_id, shift):
    business = cash_business(actor, business_id, Actions.POST_EXPENSE)
    if business.financial_source_mode != "manual":
        raise PermissionDenied("Manual cash shifts are required.")
    location = get_object_or_404(shifts_for(actor, business), pk=shift)
    assert_branch_access(actor, business, location.register.branch, active=True)
    return business, location


def cash_options(business, shift):
    today = timezone.localdate(timezone=ZoneInfo(business.timezone))
    categories = ExpenseCategory.objects.filter(business=business).order_by("name", "id").values("id", "name")
    drafts = FinanceExpenseDraft.objects.filter(business=business, posted_shift__isnull=True, source_date=today,
        cash_register=shift.register, branch=shift.register.branch, category__business=business).order_by("-id")
    return {"categories": list(categories), "drafts": list(drafts.values("id", "title", "amount")[:50])}


@transaction.atomic
def post_cash_expense(actor, business, *, shift, revision, draft=None, **fields):
    Business.objects.select_for_update().get(pk=business.pk)
    _, location = expense_shift(actor, business.pk, shift)
    location = CashShift.objects.select_for_update().get(pk=location.pk)
    if location.revision != revision or location.state != CashShift.States.OPEN:
        raise InvalidTransition("The cash shift has changed. Reload it before recording an expense.")
    now = timezone.now()
    today = timezone.localdate(now, ZoneInfo(business.timezone))
    register = location.register
    if draft is None:
        category = get_object_or_404(ExpenseCategory, pk=fields.pop("category"), business=business)
        expense = FinanceExpenseDraft.objects.create(business=business, branch_id=register.branch_id,
            cash_register=register, category=category, currency="KZT", source_date=today, created_by=actor, **fields)
    else:
        expense = get_object_or_404(FinanceExpenseDraft.objects.select_for_update(), pk=draft, business=business,
            branch_id=register.branch_id, cash_register=register, category__business=business)
        if expense.posted_shift_id or expense.source_date != today:
            raise InvalidTransition("Select an unpaid cash expense of the current business day.")
    expense.posted_shift = location
    expense.save(update_fields=["posted_shift"])
    fact = record_cash_expense_event(expense, actor=actor, occurred_at=now)
    location.revision += 1
    location.save(update_fields=["revision"])
    write_actor_audit_log(actor=actor, business=business, instance=expense, action=AuditLog.Actions.UPDATE,
                          metadata={"kind": "manual_cash_expense_posted", "fact": fact.pk, "shift": location.pk})
    return CRMCommandResult(data=draft_item(expense) | {"fact": fact.pk}, status_code=201, resource=expense)


def draft_list(actor, business, *, branch=None, before=None, expense=None):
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
    if expense is not None:
        drafts = drafts.filter(pk=expense)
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
