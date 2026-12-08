"""Check the recorded charge types whose financial sources are versioned."""
from collections import defaultdict
from decimal import Decimal, InvalidOperation
from zoneinfo import ZoneInfo, ZoneInfoNotFoundError

from apps.payments.models import FinancialEvent


BOOKED = FinancialEvent.Kinds.BOOKED_CHARGE
PLAN = FinancialEvent.Kinds.PLAN_CHARGE
REVERSAL = FinancialEvent.Kinds.PLAN_CHARGE_REVERSED
RECORDED_CHARGE_KINDS = (BOOKED, PLAN, REVERSAL)


class ReconciliationScanLimit(Exception):
    pass


def _snapshot_valid(event):
    try:
        zone = ZoneInfo(event.business_timezone)
    except (ValueError, ZoneInfoNotFoundError):
        return False
    return (event.currency == "KZT"
            and event.occurred_at.astimezone(zone).date() == event.effective_date
            and event.service_ended_at <= event.occurred_at
            and (event.branch is None or event.branch.business_id == event.business_id))


def _matches_plan_line(event):
    terms = event.plan_terms
    if (terms.plan_id != event.plan_step.plan_id or terms.currency != event.currency
            or terms.plan.business_id != event.business_id or not isinstance(terms.lines, list)):
        return False
    prices = [row.get("amount") for row in terms.lines
              if isinstance(row, dict) and row.get("step") == event.plan_step_id]
    try:
        return len(prices) == 1 and Decimal(str(prices[0])) == event.amount
    except InvalidOperation:
        return False


def _matches_source(event):
    if event.kind == REVERSAL:
        original, correction = event.reverses_charge, event.completion_correction
        return (original.kind == PLAN and original.business_id == event.business_id
                and original.branch_id == event.branch_id and original.currency == event.currency
                and original.plan_step_id == correction.step_id
                and original.service_ended_at == event.service_ended_at
                and original.amount == correction.removed_price == event.amount
                and correction.created_at == event.occurred_at and original.occurred_at <= event.occurred_at)
    encounter = event.encounter_version.encounter
    if (encounter.business_id != event.business_id or encounter.branch_id != event.branch_id
            or encounter.ended_at != event.service_ended_at or encounter.state != "finalized"):
        return False
    if event.kind == BOOKED:
        basis = event.booking_basis
        return (basis.appointment_id == encounter.appointment_id and basis.currency == event.currency
                and basis.amount == event.amount and event.occurred_at == event.service_ended_at)
    return _matches_plan_line(event)


def _bucket():
    return {"recorded_count": 0, "recorded_amount": Decimal("0.00"), "matched_count": 0,
            "matched_amount": Decimal("0.00"), "conflicting_count": 0}


def _roundtrip_amounts(totals):
    return {**totals, "recorded_amount": format(totals["recorded_amount"], ".2f"),
            "matched_amount": format(totals["matched_amount"], ".2f")}


def check_recorded_charges(business, *, start, end, issue_limit, branch_id=None, detailed=False, scan_limit=None, kind=None):
    kinds = (kind,) if kind is not None else RECORDED_CHARGE_KINDS
    query = FinancialEvent.objects.filter(business=business, kind__in=kinds,
        occurred_at__gte=start, occurred_at__lt=end).select_related(
        "branch", "booking_basis", "encounter_version__encounter", "plan_terms__plan", "plan_step",
        "reverses_charge", "completion_correction",
    ).defer("encounter_version__content_encrypted", "encounter_version__reason_encrypted",
            "plan_terms__reason", "plan_terms__composition", "completion_correction__reason").order_by("pk")
    if branch_id is not None:
        query = query.filter(branch_id=branch_id, branch__business=business)
    if scan_limit is not None:
        query = query[:scan_limit + 1]
    totals = {kind: _bucket() for kind in kinds}
    by_branch = defaultdict(_bucket)
    issues = []
    for index, event in enumerate(query.iterator(chunk_size=500)):
        if index == scan_limit:
            raise ReconciliationScanLimit()
        branch = event.branch_id if event.branch and event.branch.business_id == business.pk else None
        matched = _snapshot_valid(event) and _matches_source(event)
        for row in (totals[event.kind], by_branch[(event.kind, branch)]):
            row["recorded_count"] += 1
            row["recorded_amount"] += event.amount
            if matched:
                row["matched_count"] += 1
                row["matched_amount"] += event.amount
            else:
                row["conflicting_count"] += 1
        if not matched and len(issues) < issue_limit:
            issue = {"fact_id": event.pk, "kind": event.kind, "issue": "source_conflict"}
            if detailed:
                issue.update(branch=branch, source_at=event.occurred_at,
                             fact_amount=event.amount if event.currency == "KZT" else None)
            issues.append(issue)
    return {
        "coverage": "recorded_booked_and_plan_charges_only",
        "totals": {kind: _roundtrip_amounts(row) for kind, row in totals.items()},
        "by_branch": [{"kind": kind, "branch": branch, **_roundtrip_amounts(row)}
                      for (kind, branch), row in by_branch.items()],
        "issue_sample": issues,
    }
