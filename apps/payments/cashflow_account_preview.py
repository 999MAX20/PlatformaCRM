"""Compare one closed shift and one bank with selected draft assumptions."""

from decimal import Decimal
from zoneinfo import ZoneInfo

from django.db.models import Q
from django.shortcuts import get_object_or_404
from rest_framework.exceptions import ValidationError

from apps.core.domain_errors import InvalidTransition

from .cash_models import CashShift
from .cash_shifts import shifts_for
from .cashflow_shift_check import check_closed_cash_shifts
from .finance_account_models import FinanceAccount
from .finance_expense_models import FinanceExpenseDraft
from .finance_transfer_models import FinanceTransferDraft
from .finance_transfers import available as transfer_drafts_available


OPTION_LIMIT = 50
ZERO = Decimal("0.00")


def _selection(actor, business, shift_id):
    if not transfer_drafts_available():
        raise InvalidTransition("Install the finance transfer draft schema.")
    shift = get_object_or_404(shifts_for(actor, business), pk=shift_id, state=CashShift.States.CLOSED)
    zone = ZoneInfo(business.timezone)
    day = shift.opened_at.astimezone(zone).date()
    if any(value.astimezone(zone).date() != day for value in (shift.counted_at, shift.closed_at)):
        raise ValidationError({"shift": "Select a shift opened, counted and closed on the same local day."})
    banks = FinanceAccount.objects.filter(business=business, branch_id=shift.register.branch_id,
                                          currency="KZT", kind=FinanceAccount.Kinds.BANK)
    return shift, day, banks


def _drafts(business, shift, bank, day):
    cash = shift.register_id
    expenses = FinanceExpenseDraft.objects.filter(business=business, branch_id=shift.register.branch_id,
                                                   posted_shift__isnull=True,
                                                   source_date=day, currency="KZT", category__business=business).filter(
        Q(cash_register_id=cash) | Q(account=bank),
    )
    transfers = FinanceTransferDraft.objects.filter(business=business, transfer_date=day, currency="KZT").filter(
        Q(source_register_id=cash, destination_account=bank) | Q(source_account=bank, destination_register_id=cash),
    )
    return expenses, transfers


def _options(rows):
    capped = list(rows[:OPTION_LIMIT + 1])
    for row in capped:
        if "amount" in row:
            row["amount"] = _amount(row["amount"])
    return {"items": capped[:OPTION_LIMIT], "more": len(capped) > OPTION_LIMIT}


def options(actor, business, *, shift, bank=None):
    shift, day, banks = _selection(actor, business, shift)
    if bank is None:
        return {"banks": _options(banks.order_by("name", "id").values("id", "name"))}
    chosen = get_object_or_404(banks, pk=bank)
    expenses, transfers = _drafts(business, shift, chosen, day)
    return {
        "expenses": _options(expenses.order_by("-id").values("id", "title", "amount")),
        "transfers": _options(transfers.order_by("-id").values("id", "amount", "source_register_id")),
    }


def _amount(value):
    return format(value, ".2f") if value is not None else None


def _account(name, opening, recorded, expense, transfer, control):
    closing = opening + (recorded or ZERO) - expense + transfer if opening is not None else None
    difference = control - closing if control is not None and closing is not None else None
    return {"name": name, "opening": _amount(opening), "recorded": _amount(recorded), "expense": _amount(expense),
            "transfer": _amount(transfer), "closing": _amount(closing), "control": _amount(control),
            "difference": _amount(difference)}


def compare(actor, business, *, shift, bank, expense, transfer, bank_opening=None, bank_control=None):
    shift, day, banks = _selection(actor, business, shift)
    bank = get_object_or_404(banks, pk=bank)
    expenses, transfers = _drafts(business, shift, bank, day)
    expense = get_object_or_404(expenses, pk=expense)
    transfer = get_object_or_404(transfers, pk=transfer)
    actual = check_closed_cash_shifts(actor=actor, business=business, start=day, end=day,
                                      branch=shift.register.branch_id, shift_id=shift.pk)
    if actual["state"] == "incomplete":
        return {"state": "incomplete_shift"}
    cash_net = Decimal(actual["net"])
    cash_expense = expense.amount if expense.cash_register_id else ZERO
    cash_transfer = -transfer.amount if transfer.source_register_id else transfer.amount
    return {
        "state": "preview", "day": day.isoformat(), "expense": expense.pk, "transfer": transfer.pk,
        "cash": _account(shift.register.name, Decimal(actual["opening"]), cash_net, cash_expense,
                         cash_transfer, Decimal(actual["counted"])),
        "bank": _account(bank.name, bank_opening, None, expense.amount - cash_expense, -cash_transfer, bank_control),
        "net": _amount(cash_net - expense.amount), "internal_net": _amount(ZERO),
    }
