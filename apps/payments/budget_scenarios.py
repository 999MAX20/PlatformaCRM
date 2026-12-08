"""Provide draft cash forecasts without posting obligations or payments."""
from collections import defaultdict
from decimal import Decimal

from django.db import transaction
from django.db.models import OuterRef, Q, Subquery
from django.shortcuts import get_object_or_404

from apps.core.audit import write_actor_audit_log
from apps.core.domain_errors import InvalidTransition
from apps.core.idempotency import CRMCommandResult
from apps.core.models import AuditLog

from .budget_models import BudgetForecastLine, BudgetScenario, BudgetScenarioDraft
from .finance_accounts import account_branch


ZERO = Decimal("0.00")


def forecasts(business):
    return BudgetScenarioDraft.objects.filter(scenario__business=business).filter(
        Q(scenario__branch__isnull=True) | Q(scenario__branch__business=business),
    ).select_related("scenario__branch")


def latest_scenarios(business, *, kind=None, branch=None, before=None):
    latest = BudgetScenarioDraft.objects.filter(scenario_id=OuterRef("scenario_id")).order_by("-revision").values("pk")[:1]
    rows = forecasts(business).filter(pk=Subquery(latest)).order_by("-scenario_id")
    if kind is not None:
        rows = rows.filter(scenario__kind=kind)
    if branch is not None:
        rows = rows.filter(scenario__branch=branch)
    if before is not None:
        rows = rows.filter(scenario_id__lt=before)
    return rows


def _money(amount):
    return None if amount is None else format(amount, ".2f")


def summary(draft):
    return {"id": draft.scenario_id, "revision": draft.revision, "title": draft.title, "kind": draft.scenario.kind,
            "branch": draft.scenario.branch_id, "branch_name": draft.scenario.branch.name if draft.scenario.branch_id else None,
            "starts_on": draft.starts_on.isoformat(), "ends_on": draft.ends_on.isoformat(), "assumptions": draft.assumptions,
            "opening_estimate": _money(draft.opening_estimate), "state": "draft"}


def projection(draft):
    estimate = draft.opening_estimate
    deficit = draft.starts_on if estimate is not None and estimate < ZERO else None
    days = defaultdict(lambda: {"receipt": ZERO, "expense": ZERO})
    lines = []
    for line in draft.lines.all():
        days[line.day][line.direction] += line.amount
        lines.append({"day": line.day.isoformat(), "direction": line.direction, "amount": _money(line.amount), "title": line.title})
    totals = {direction: sum((day[direction] for day in days.values()), ZERO) for direction in ("receipt", "expense")}
    calendar = []
    for day, values in sorted(days.items()):
        if estimate is not None:
            estimate += values["receipt"] - values["expense"]
            if deficit is None and estimate < ZERO:
                deficit = day
        calendar.append({"day": day.isoformat(), "receipt": _money(values["receipt"]), "expense": _money(values["expense"]),
                         "balance": _money(estimate)})
    return {"lines": lines, "calendar": calendar, "forecast_receipts": _money(totals["receipt"]),
            "forecast_expenses": _money(totals["expense"]), "forecast_net": _money(totals["receipt"] - totals["expense"]),
            "closing_estimate": _money(estimate), "first_deficit": deficit.isoformat() if deficit else None,
            "obligations": None, "confirmed_money": None}


def _save(actor, business, scenario, revision, terms, lines):
    draft = BudgetScenarioDraft.objects.create(scenario=scenario, revision=revision, created_by=actor, **terms)
    BudgetForecastLine.objects.bulk_create([BudgetForecastLine(draft=draft, **line) for line in lines])
    write_actor_audit_log(actor=actor, business=business, instance=draft, action=AuditLog.Actions.CREATE,
                          metadata={"kind": "budget_scenario_draft", "scenario": scenario.pk, "revision": revision})
    return CRMCommandResult(data=summary(draft), status_code=201, resource=draft)


@transaction.atomic
def create(actor, business, *, kind, branch=None, terms, lines):
    location = account_branch(actor, business, branch)
    scenario = BudgetScenario.objects.create(business=business, branch=location, kind=kind)
    return _save(actor, business, scenario, 1, terms, lines)


@transaction.atomic
def revise(actor, business, *, scenario_id, expected_revision, terms, lines):
    scenario = get_object_or_404(BudgetScenario.objects.select_for_update(), business=business, pk=scenario_id)
    account_branch(actor, business, scenario.branch_id)
    newest = scenario.drafts.values_list("revision", flat=True).first()
    if newest != expected_revision:
        raise InvalidTransition("Review the latest scenario draft before creating a new version.")
    return _save(actor, business, scenario, expected_revision + 1, terms, lines)
