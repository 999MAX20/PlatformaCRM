import csv
from datetime import timedelta
from decimal import Decimal
from io import StringIO

from django.db import connection
from django.http import HttpResponse
from django.shortcuts import get_object_or_404
from rest_framework import serializers, viewsets
from rest_framework.decorators import action
from rest_framework.exceptions import APIException, NotFound, ValidationError
from rest_framework.permissions import IsAuthenticated
from rest_framework.response import Response

from apps.businesses.access import Actions, Resources, can
from apps.businesses.models import RolePermission
from apps.core.audit import write_audit_log
from apps.core.csv_safety import safe_csv_cell
from apps.core.domain_errors import InvalidTransition
from apps.core.idempotency import run_idempotent_crm_command
from apps.core.models import AuditLog

from . import budget_scenarios
from .budget_cash_activity import confirmed_budget_cash
from .budget_models import BudgetForecastLine, BudgetScenario, BudgetScenarioDraft
from .finance_accounts import account_branch, account_business, visible_branches
from .period_views import PeriodScope


MAX_ID = 9223372036854775807
NO_STORE = {"Cache-Control": "private, no-store"}
REQUIRED_TABLES = {model._meta.db_table for model in (BudgetScenario, BudgetScenarioDraft, BudgetForecastLine)}


def _available():
    return REQUIRED_TABLES <= set(connection.introspection.table_names())


class ScenarioScope(PeriodScope):
    kind = serializers.ChoiceField(choices=BudgetScenario.Types, required=False)
    branch = serializers.IntegerField(min_value=1, max_value=MAX_ID, required=False)
    before = serializers.IntegerField(min_value=1, max_value=MAX_ID, required=False)


class ForecastLineInput(serializers.Serializer):
    day = serializers.DateField()
    direction = serializers.ChoiceField(choices=BudgetForecastLine.Directions)
    title = serializers.CharField(max_length=120)
    amount = serializers.DecimalField(max_digits=14, decimal_places=2, min_value=Decimal("0.01"))


class ForecastInput(PeriodScope):
    title = serializers.CharField(max_length=120)
    starts_on = serializers.DateField()
    ends_on = serializers.DateField()
    assumptions = serializers.CharField(max_length=1000)
    opening_estimate = serializers.DecimalField(max_digits=14, decimal_places=2, required=False, allow_null=True)
    lines = ForecastLineInput(many=True, max_length=80)

    def validate(self, data):
        first, last = data["starts_on"], data["ends_on"]
        if not timedelta(0) <= last - first <= timedelta(days=365):
            raise ValidationError({"ends_on": "Choose a forecast horizon of up to 366 dates."})
        if any(not first <= line["day"] <= last for line in data["lines"]):
            raise ValidationError({"lines": "Each forecast entry must be within the scenario dates."})
        return data


class ScenarioInput(ForecastInput):
    kind = serializers.ChoiceField(choices=BudgetScenario.Types)
    branch = serializers.IntegerField(min_value=1, max_value=MAX_ID, required=False, allow_null=True)


class RevisionInput(ForecastInput):
    expected_revision = serializers.IntegerField(min_value=1, max_value=2147483646)


class DetailScope(PeriodScope):
    revision = serializers.IntegerField(min_value=1, max_value=2147483647, required=False)


class BudgetExportScope(DetailScope):
    cash_revision = serializers.RegexField(r"^[0-9a-f]{64}$", required=False)


class BudgetCashChanged(APIException):
    status_code = 409
    default_detail = "Refresh the forecast and confirmed cash activity before downloading."


class BudgetScenarioViewSet(viewsets.GenericViewSet):
    permission_classes = [IsAuthenticated]
    lookup_value_regex = r"[1-9][0-9]{0,18}"

    def scope(self, serializer):
        reading = self.request.method == "GET"
        form = serializer(data=self.request.query_params if reading else self.request.data)
        form.is_valid(raise_exception=True)
        data = dict(form.validated_data)
        actor = self.request.user
        return actor, account_business(actor, data.pop("business"), write=not reading), data

    def list(self, request):
        actor, business, data = self.scope(ScenarioScope)
        if not _available():
            return Response({"state": "setup_required", "items": [], "next": None, "branches": [],
                             "can_manage": False, "currency": business.currency}, headers=NO_STORE)
        branch = account_branch(actor, business, data.pop("branch", None))
        rows = list(budget_scenarios.latest_scenarios(business, branch=branch, **data)[:51])
        branches = visible_branches(actor, business).order_by("name", "id").values("id", "name")
        grant = can(actor, business, Resources.PAYMENTS, Actions.MANAGE)
        return Response({
            "items": [budget_scenarios.summary(row) for row in rows[:50]],
            "next": rows[49].scenario_id if len(rows) > 50 else None,
            "branches": list(branches), "can_manage": grant.scope == RolePermission.Scopes.BUSINESS,
            "currency": business.currency, "state": "ready",
        }, headers=NO_STORE)

    def _detail(self, pk, serializer=DetailScope):
        actor, business, data = self.scope(serializer)
        if not _available():
            raise InvalidTransition("The budget schema must be installed before opening scenarios.")
        drafts = budget_scenarios.forecasts(business).filter(scenario_id=self._scenario_id(pk))
        revision = data.get("revision")
        draft = drafts.first() if revision is None else get_object_or_404(drafts, revision=revision)
        if draft is None:
            raise NotFound()
        return actor, business, draft, drafts, data

    @staticmethod
    def _scenario_id(pk):
        value = int(pk)
        if value > MAX_ID:
            raise ValidationError({"scenario": "Select a valid scenario."})
        return value

    def retrieve(self, request, pk=None):
        actor, business, draft, drafts, _ = self._detail(pk)
        revisions = list(drafts.values("revision", "title", "created_at")[:50])
        return Response(budget_scenarios.summary(draft) | budget_scenarios.projection(draft) | {
            "currency": business.currency, "revisions": revisions, "cash_activity": confirmed_budget_cash(business, actor, draft),
        }, headers=NO_STORE)

    @action(detail=True, methods=["get"])
    def export(self, request, pk=None):
        actor, business, draft, _, data = self._detail(pk, BudgetExportScope)
        actual = None
        if "cash_revision" in data:
            actual = confirmed_budget_cash(business, actor, draft)
            if actual["revision"] != data["cash_revision"]:
                raise BudgetCashChanged()
        forecast = budget_scenarios.projection(draft)
        out = StringIO()
        writer = csv.writer(out)
        header = ["state", "scenario", "revision", "currency", "type", "date", "title", "receipt", "expense", "net", "estimated_balance"]
        if actual is not None:
            header.extend(("refund", "cash_start", "cash_state", "cash_count"))
        writer.writerow(header)
        base = ("draft", draft.scenario_id, draft.revision, business.currency)
        writer.writerow([*base, "opening", draft.starts_on, safe_csv_cell(draft.title), None, None, None,
                         budget_scenarios.summary(draft)["opening_estimate"]])
        writer.writerow([*base, "assumptions", None, safe_csv_cell(draft.assumptions)])
        for line in forecast["lines"]:
            receipt = line["amount"] if line["direction"] == "receipt" else None
            expense = line["amount"] if line["direction"] == "expense" else None
            writer.writerow([*base, "entry", line["day"], safe_csv_cell(line["title"]), receipt, expense])
        for day in forecast["calendar"]:
            writer.writerow([*base, "day", day["day"], None, day["receipt"], day["expense"], None, day["balance"]])
        writer.writerow([*base, "total", draft.ends_on, None, forecast["forecast_receipts"],
                         forecast["forecast_expenses"], forecast["forecast_net"], forecast["closing_estimate"]])
        writer.writerow([*base, "obligations", None, "source_unavailable"])
        if actual is None:
            writer.writerow([*base, "confirmed_money", None, "source_unavailable"])
        else:
            writer.writerow([*base, "crm_cash_activity", actual.get("end"), None, actual.get("receipts"), None,
                             actual.get("net"), None, actual.get("refunds"), actual.get("start"), actual["state"], actual.get("count")])
            for day in actual.get("days", ()):
                writer.writerow([*base, "crm_cash_day", day["day"], None, day["receipts"], None,
                                 day["net"], None, day["refunds"], day["day"], actual["state"], day["count"]])
        write_audit_log(request, AuditLog.Actions.CREATE, draft, business=business, metadata={"kind": "budget_forecast_export"})
        return HttpResponse(out.getvalue(), content_type="text/csv; charset=utf-8", headers=NO_STORE | {
            "Content-Disposition": 'attachment; filename="budget-forecast.csv"',
        })

    def _command(self, serializer, name, operation, **extra):
        actor, business, data = self.scope(serializer)
        if not _available():
            raise InvalidTransition("The budget schema must be installed before saving scenarios.")
        key = self.request.headers.get("Idempotency-Key")
        if not key:
            raise ValidationError({"idempotency_key": "This header is required."})
        lines = data.pop("lines")
        for field in ("kind", "branch", "expected_revision"):
            if field in data:
                extra[field] = data.pop(field)
        payload = {"terms": data, "lines": lines, **extra}
        result = run_idempotent_crm_command(
            actor=actor, business=business, action=f"budget_scenario.{name}", idempotency_key=key,
            payload=payload, operation=lambda: operation(actor, business, **payload),
        )
        return Response(result.data, status=result.status_code, headers=NO_STORE)

    def create(self, request):
        return self._command(ScenarioInput, "create", budget_scenarios.create)

    @action(detail=True, methods=["post"])
    def revisions(self, request, pk=None):
        return self._command(RevisionInput, "revise", budget_scenarios.revise, scenario_id=self._scenario_id(pk))
