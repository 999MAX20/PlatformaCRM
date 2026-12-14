"""Reconcile existing confirmed cash payments into one physical drawer shift."""
from datetime import date, datetime, time, timedelta
from decimal import Decimal
from zoneinfo import ZoneInfo

from django.conf import settings
from django.db import transaction
from django.db.models import Exists, F, OuterRef, Q, Subquery, Sum
from django.db.models.functions import Coalesce
from django.shortcuts import get_object_or_404
from django.utils import timezone
from rest_framework.exceptions import APIException, NotFound, PermissionDenied, ValidationError

from apps.branches.access import accessible_branches, assert_branch_access
from apps.branches.models import Branch
from apps.businesses.access import Actions, Resources, can, can_view_sensitive_field, employee_scope
from apps.businesses.capabilities import assert_resource_enabled
from apps.businesses.models import Business, BusinessMember, RolePermission
from apps.businesses.dental_access import position_for
from apps.core.audit import write_actor_audit_log
from apps.core.domain_errors import InvalidTransition
from apps.core.idempotency import CRMCommandResult, canonical_request_hash
from apps.core.models import AuditLog

from .cash_models import CashRegister, CashShift, CashShiftPayment
from .cashflow_report import EXPENSE, MAX_MOVEMENTS, posted_cash_movements
from .finance_expense_models import FinanceExpenseDraft
from .models import Payment
from .selectors import payment_at_branch, payment_business, payment_queryset


ZERO = Decimal("0.00")
SHIFT_REPORT_AMOUNTS = ("opening_amount", "receipts", "refunds", "expenses", "expected_amount", "counted_amount", "difference")
SHIFT_REPORT_TOTALS = ("opening_amount", "expenses", "expected_amount", "counted_amount", "difference")


def cash_business(actor, business_id, action=Actions.VIEW):
    business = payment_business(actor, business_id, action)
    if (not settings.DENTAL_FINANCIAL_EVENTS_ENABLED or business.business_type != Business.BusinessTypes.DENTISTRY or business.currency != "KZT"
            or any(can(actor, business, resource, permission).scope != RolePermission.Scopes.BUSINESS
                   for resource, permission in ((Resources.PAYMENTS, action),
                                                (Resources.PAYMENTS, Actions.VIEW), (Resources.CLIENTS, Actions.VIEW)))
            or not can_view_sensitive_field(actor, business, Resources.PAYMENTS, "amount")):
        raise PermissionDenied("Business financial access is required.")
    return business


def cash_accounting_business(actor, business_id):
    member = BusinessMember.objects.select_related("business", "user").filter(
        user=actor, business_id=business_id, is_active=True, user__is_active=True,
        business__business_type=Business.BusinessTypes.DENTISTRY, business__currency="KZT",
    ).first()
    if (not settings.DENTAL_FINANCIAL_EVENTS_ENABLED or member is None or member.user.is_platform_user
            or (member.business.owner_id != actor.pk and (position_for(member) != "accountant"
                or employee_scope(member, Resources.CASH_ACCOUNTING_REPORTS, Actions.VIEW) != RolePermission.Scopes.BUSINESS))):
        raise PermissionDenied("Accounting report access is required.")
    assert_resource_enabled(member.business, Resources.PAYMENTS)
    return member.business


def registers_for(actor, business):
    return CashRegister.objects.filter(branch__in=accessible_branches(actor, business)).select_related("branch")


def shifts_for(actor, business):
    return CashShift.objects.filter(register__in=registers_for(actor, business)).select_related("register__branch")


def history_openers(actor, business):
    return shifts_for(actor, business).order_by("opened_by__full_name", "opened_by_id").values_list(
        "opened_by_id", "opened_by__full_name",
    ).distinct()


def registers_with_availability(actor, business):
    unclosed = CashShift.objects.filter(register_id=OuterRef("pk"), closed_at__isnull=True)
    return registers_for(actor, business).annotate(occupied=Exists(unclosed)).order_by("branch__name", "name", "pk")


def _audit(actor, business, instance, action):
    write_actor_audit_log(actor=actor, business=business, action=AuditLog.Actions.UPDATE, instance=instance,
                          metadata={"kind": action})


def register_data(register):
    return {"id": register.pk, "name": register.name, "branch": register.branch_id,
            "branch_name": register.branch.name}


def _movement_amounts(shift):
    sums = shift.payment_links.aggregate(
        receipts=Sum("payment__amount", filter=Q(payment__kind=Payment.Kinds.RECEIPT), default=ZERO),
        refunds=Sum("payment__amount", filter=Q(payment__kind=Payment.Kinds.REFUND), default=ZERO),
    )
    return sums["receipts"], sums["refunds"]


def shift_data(shift):
    if hasattr(shift, "receipts"):
        receipts, refunds = shift.receipts, shift.refunds
    else:
        receipts, refunds = _movement_amounts(shift)
    expenses = shift.expenses if hasattr(shift, "expenses") else _expense_amount(shift)
    expected = shift.expected_amount if shift.expected_amount is not None else shift.opening_amount + receipts - refunds - expenses
    return {
        "id": shift.pk, "state": shift.state, "revision": shift.revision, "register": register_data(shift.register),
        "opened_at": shift.opened_at, "closed_at": shift.closed_at,
        "opening_amount": str(shift.opening_amount), "receipts": str(receipts), "refunds": str(refunds),
        "expected_amount": str(expected), "counted_amount": None if shift.counted_amount is None else str(shift.counted_amount),
        "difference": None if shift.counted_amount is None else str(shift.counted_amount - expected),
        "reason": shift.discrepancy_reason, "currency": "KZT",
        "expenses": format(expenses, ".2f"),
    }


def _expense_amount(shift):
    return shift.posted_expenses.aggregate(total=Sum("amount", default=ZERO))["total"]


class ShiftHistoryChanged(APIException):
    status_code = 409
    default_detail = "Refresh cash shift history before downloading."


def _shift_filters(business, *, branch_id=None, register_id=None, state=None, opened_from=None,
                   opened_to=None, opened_by_id=None):
    filters = {}
    if branch_id is not None:
        filters["register__branch_id"] = branch_id
    if register_id is not None:
        filters["register_id"] = register_id
    if state is not None:
        filters["state"] = state
    if opened_by_id is not None:
        filters["opened_by_id"] = opened_by_id
    zone = ZoneInfo(business.timezone)
    if opened_from is not None:
        filters["opened_at__gte"] = datetime.combine(opened_from, time.min, tzinfo=zone)
    if opened_to is not None:
        filters["opened_at__lt"] = datetime.combine(opened_to + timedelta(days=1), time.min, tzinfo=zone)
    return filters


def history_queryset(actor, business, **scope):
    filters = _shift_filters(business, **scope)
    expenses = FinanceExpenseDraft.objects.filter(posted_shift=OuterRef("pk"), business=business).order_by().values(
        "posted_shift").annotate(amount=Sum("amount")).values("amount")
    return shifts_for(actor, business).filter(**filters).annotate(
        receipts=Sum("payment_links__payment__amount", default=ZERO,
                     filter=Q(payment_links__payment__kind=Payment.Kinds.RECEIPT)),
        refunds=Sum("payment_links__payment__amount", default=ZERO,
                    filter=Q(payment_links__payment__kind=Payment.Kinds.REFUND)),
        expenses=Coalesce(Subquery(expenses), ZERO),
    ).order_by(F("closed_at").desc(nulls_first=True), "-opened_at", "-pk")


def cash_accounting_snapshot(business, filters):
    """Return one version of posted facts attached to shifts in the selected clinic."""
    scope = dict(filters)
    shift_id = scope.pop("shift_id", None)
    branch_id, register_id = scope.get("branch_id"), scope.get("register_id")
    branches = list(Branch.objects.filter(business=business).order_by("name", "pk").values("id", "name"))
    registers = [register_data(register) for register in CashRegister.objects.filter(branch__business=business)
                 .select_related("branch").order_by("branch__name", "name", "pk")]
    if branch_id is not None and not any(branch["id"] == branch_id for branch in branches):
        raise ValidationError({"branch_id": "Select a branch of this clinic."})
    if register_id is not None and not any(register["id"] == register_id and
            (branch_id is None or register["branch"] == branch_id) for register in registers):
        raise ValidationError({"register_id": "Select a register available in this selection."})
    shifts = CashShift.objects.filter(register__branch__business=business, **_shift_filters(business, **scope))
    if shift_id is not None:
        shifts = shifts.filter(pk=shift_id)
    selected = list(shifts.select_related("register__branch").order_by("-opened_at", "-pk")[:MAX_MOVEMENTS + 1])
    if shift_id is not None and not selected:
        raise NotFound("Cash shift not found in this selection.")
    if len(selected) > MAX_MOVEMENTS:
        return {"state": "too_many", "limit": MAX_MOVEMENTS}

    by_id = {shift.pk: shift for shift in selected}
    today = timezone.localdate(timezone=ZoneInfo(business.timezone))
    facts = posted_cash_movements(business, start=date.min, end=today, branch=branch_id,
                                  method=Payment.Methods.CASH).filter(
        Q(kind=EXPENSE, expense__posted_shift_id__in=by_id,
          expense__posted_shift__register_id=F("expense__cash_register_id"),
          expense__posted_shift__register__branch_id=F("branch_id"))
        | Q(kind__in=(Payment.Kinds.RECEIPT, Payment.Kinds.REFUND), payment__cash_shift_link__shift_id__in=by_id,
            payment__cash_shift_link__shift__register__branch_id=F("branch_id"))
    ).order_by("posting_day", "pk").values_list(
        "pk", "kind", "amount", "effective_date", "posting_day", "payment_id", "expense_id",
        "payment__original_id", "payment__cash_shift_link__shift_id", "expense__posted_shift_id",
    )
    facts = list(facts[:MAX_MOVEMENTS + 1])
    if len(facts) > MAX_MOVEMENTS:
        return {"state": "too_many", "limit": MAX_MOVEMENTS}

    amounts = {Payment.Kinds.RECEIPT: ZERO, Payment.Kinds.REFUND: ZERO, EXPENSE: ZERO}
    rows = []
    for pk, kind, amount, effective, posting, payment, expense, original, payment_shift, expense_shift in facts:
        shift = by_id[expense_shift if kind == EXPENSE else payment_shift]
        amounts[kind] += amount
        rows.append({
            "id": pk, "kind": kind, "amount": format(amount, ".2f"), "source_date": effective.isoformat(),
            "posting_date": posting.isoformat(), "payment_id": payment, "expense_id": expense,
            "original_payment_id": original, "shift_id": shift.pk, "register_id": shift.register_id,
            "branch_id": shift.register.branch_id,
        })
    receipts, refunds, expenses = amounts[Payment.Kinds.RECEIPT], amounts[Payment.Kinds.REFUND], amounts[EXPENSE]
    payload = {
        "state": "ready", "business": business.pk, "currency": business.currency, "timezone": business.timezone,
        "filters": filters, "count": len(rows), "rows": rows,
        "totals": {"receipts": format(receipts, ".2f"), "refunds": format(refunds, ".2f"),
                   "expenses": format(expenses, ".2f"), "net": format(receipts - refunds - expenses, ".2f")},
        "shifts": [{"id": shift.pk, "register": register_data(shift.register), "state": shift.state,
                    "opened_at": shift.opened_at, "closed_at": shift.closed_at} for shift in selected],
    }
    return payload | {"revision": canonical_request_hash(payload), "branches": branches, "registers": registers}


def history_snapshot(business, filters, shifts, *, opener=None):
    limit = settings.EXPORT_SYNC_MAX_ROWS
    items = list(shifts[:limit + 1])
    if len(items) > limit:
        return {"state": "too_many", "limit": limit}, []
    rows = [shift_data(shift) for shift in items]
    scope = [business.pk, business.timezone, filters, rows]
    revision = canonical_request_hash([*scope, opener] if opener is not None else scope)
    totals = {}
    for key in SHIFT_REPORT_TOTALS:
        values = [Decimal(row[key]) for row in rows if row[key] is not None]
        totals[key] = format(sum(values, ZERO), ".2f") if values else None
    return {
        "state": "ready", "revision": revision, "totals": totals, "count": len(rows),
        "uncounted": sum(row["counted_amount"] is None for row in rows),
    }, rows


def _result(shift, status=200):
    return CRMCommandResult(data=shift_data(shift), status_code=status, resource=shift)


@transaction.atomic
def create_register(*, actor, business, branch_id, name):
    branch = get_object_or_404(accessible_branches(actor, business, active_only=True), pk=branch_id)
    locked = type(branch).objects.select_for_update().get(pk=branch.pk)
    if CashRegister.objects.filter(branch=locked, name__iexact=name).exists():
        raise InvalidTransition("A cash register with this name already exists at the branch.")
    register = CashRegister.objects.create(branch=locked, name=name)
    _audit(actor, business, register, "cash_register_created")
    return CRMCommandResult(data=register_data(register), status_code=201, resource=register)


@transaction.atomic
def open_shift(*, actor, business, register_id, opening_amount):
    register = get_object_or_404(registers_for(actor, business).select_for_update(of=("self",)), pk=register_id)
    assert_branch_access(actor, business, register.branch, active=True)
    if CashShift.objects.filter(register=register, closed_at__isnull=True).exists():
        raise InvalidTransition("The cash register already has an open shift.")
    shift = CashShift.objects.create(register=register, opening_amount=opening_amount, opened_by=actor)
    _audit(actor, business, shift, "cash_shift_opened")
    return _result(shift, 201)


def _locked_shift(actor, business, shift_id, revision, state):
    shift = get_object_or_404(shifts_for(actor, business).select_for_update(of=("self",)), pk=shift_id)
    assert_branch_access(actor, business, shift.register.branch, active=True)
    if shift.revision != revision or shift.state != state:
        raise InvalidTransition("The cash shift has changed. Reload it before continuing.")
    return shift


def candidate_payments(actor, business, shift):
    # The payment form records a local time to the minute.
    opening_minute = shift.opened_at.replace(second=0, microsecond=0)
    return payment_queryset(actor, business).filter(
        payment_at_branch(business, shift.register.branch_id),
        source="manual", method=Payment.Methods.CASH, currency="KZT",
        occurred_at__gte=opening_minute, occurred_at__lte=timezone.now(),
        created_at__gte=shift.opened_at, cash_shift_link__isnull=True,
    ).order_by("-occurred_at", "-pk")


@transaction.atomic
def link_payment(*, actor, business, shift_id, payment_id, revision):
    Business.objects.select_for_update().get(pk=business.pk)
    shift = _locked_shift(actor, business, shift_id, revision, CashShift.States.OPEN)
    payment = get_object_or_404(payment_queryset(actor, business).select_for_update(of=("self",)), pk=payment_id)
    if not candidate_payments(actor, business, shift).filter(pk=payment.pk).exists():
        raise ValidationError({"payment": "This payment is unavailable for this cash shift."})
    CashShiftPayment.objects.create(shift=shift, payment=payment, linked_by=actor)
    shift.revision += 1
    shift.save(update_fields=["revision"])
    _audit(actor, business, shift, "cash_shift_payment_linked")
    return _result(shift)


@transaction.atomic
def count_shift(*, actor, business, shift_id, revision, counted_amount, reason):
    Business.objects.select_for_update().get(pk=business.pk)
    shift = _locked_shift(actor, business, shift_id, revision, CashShift.States.OPEN)
    receipts, refunds = _movement_amounts(shift)
    expected = shift.opening_amount + receipts - refunds - _expense_amount(shift)
    if candidate_payments(actor, business, shift).exists():
        raise InvalidTransition("Assign pending branch cash payments before closing the shift.")
    if expected != counted_amount and not reason:
        raise ValidationError({"reason": "A reason is required when cash differs from the expected amount."})
    now = timezone.now()
    shift.counted_by = actor
    shift.counted_at = now
    shift.counted_amount = counted_amount
    shift.expected_amount = expected
    shift.discrepancy_reason = reason
    shift.revision += 1
    if expected == counted_amount:
        shift.state = CashShift.States.CLOSED
        shift.closed_at = now
        shift.closed_by = actor
    else:
        shift.state = CashShift.States.REVIEW
    shift.save()
    _audit(actor, business, shift, "cash_shift_counted")
    return _result(shift)


@transaction.atomic
def confirm_discrepancy(*, actor, business, shift_id, revision):
    shift = _locked_shift(actor, business, shift_id, revision, CashShift.States.REVIEW)
    shift.state = CashShift.States.CLOSED
    shift.closed_by = actor
    shift.closed_at = timezone.now()
    shift.revision += 1
    shift.save(update_fields=["state", "closed_by", "closed_at", "revision"])
    _audit(actor, business, shift, "cash_shift_discrepancy_confirmed")
    return _result(shift)
