"""Aggregate explicitly supplied earned components for a payroll example."""
from decimal import Decimal


def payroll_example(
    *, fixed_basis, guarantee_mode, fixed_earned=None, piece_earned=None, kpi_earned=None,
    supplements=None, reversals=None, guarantee_amount=None, deductions=None,
    employer_costs=None, confirmed_paid=None,
):
    base_components = (fixed_earned, piece_earned, kpi_earned)
    earned = None
    if fixed_basis == "gross" and all(component is not None for component in base_components):
        earned = sum(base_components, Decimal("0.00"))
        if guarantee_mode == "add":
            earned = None if guarantee_amount is None else earned + guarantee_amount
        if guarantee_mode == "top_up":
            earned = None if guarantee_amount is None else max(earned, guarantee_amount)

    gross = None if earned is None or supplements is None or reversals is None else earned + supplements - reversals
    net = None if gross is None or deductions is None else gross - deductions
    employer_total = None if gross is None or employer_costs is None else gross + employer_costs
    remaining = None if net is None or confirmed_paid is None else net - confirmed_paid
    return {
        "gross": gross,
        "net": net,
        "employer_total": employer_total,
        "confirmed_paid": confirmed_paid,
        "remaining": remaining,
    }
