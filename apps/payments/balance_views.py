import csv
from decimal import Decimal
import io
from zoneinfo import ZoneInfo

from django.http import HttpResponse
from django.utils import timezone
from rest_framework import serializers
from rest_framework.decorators import api_view, permission_classes
from rest_framework.exceptions import APIException, ValidationError
from rest_framework.permissions import IsAuthenticated
from rest_framework.response import Response

from apps.analytics.workspace import workspace_period
from apps.branches.access import accessible_branches
from apps.businesses.access import Resources
from apps.clients.models import Client
from apps.core.audit import write_audit_log
from apps.core.crm_read_scope import readable_queryset
from apps.core.csv_safety import safe_csv_cell
from apps.core.idempotency import canonical_request_hash
from apps.core.models import AuditLog
from apps.scheduling.models import Resource
from apps.scheduling.plan_selectors import readable_plans

from . import receivable_terms
from .balance_register import (
    ADVANCE_STATES, UNASSIGNED, advance_period_totals, advances_for_period, advance_state, balance_totals,
    confirmed_balances,
)
from .financial_periods import scoped_period_business
from .period_views import PeriodScope
from .receivables_exports import POINT_AMOUNTS, POINT_FIELDS, RECEIVABLE_FIELDS, receivables_export


class BalanceScope(PeriodScope):
    as_of = serializers.DateField(required=False)
    start = serializers.DateField(required=False)
    branch = serializers.CharField(required=False, max_length=19)
    client = serializers.IntegerField(min_value=1, max_value=9223372036854775807, required=False)
    plan = serializers.IntegerField(min_value=1, max_value=9223372036854775807, required=False)
    aging = serializers.ChoiceField(receivable_terms.AGING_STATES, required=False)
    balance_state = serializers.ChoiceField(ADVANCE_STATES, required=False)
    doctor_id = serializers.IntegerField(min_value=1, max_value=9223372036854775807, required=False)
    export_revision = serializers.RegexField(r"^[0-9a-f]{64}$", required=False)
    export_format = serializers.ChoiceField(("csv", "xlsx", "pdf"), required=False)
    export_language = serializers.ChoiceField(("ru", "kk", "en"), required=False)

    def validate(self, data):
        if ("export_format" in data or "export_language" in data) and "export_revision" not in data:
            raise ValidationError("Report formats require a report revision.")
        return data


class BalanceChanged(APIException):
    status_code = 409
    default_detail = "Refresh the balance register before downloading."


def _download(register, payload):
    buf = io.StringIO()
    writer = csv.writer(buf)
    fields = RECEIVABLE_FIELDS if register == "receivables" else POINT_FIELDS
    writer.writerow(["as_of", "coverage", "currency", *fields])
    for row in payload["rows"]:
        writer.writerow([payload["as_of"], payload["coverage"], payload["currency"], *(
            Decimal(row[key]) if key in POINT_AMOUNTS and row[key] is not None else safe_csv_cell(row.get(key))
            for key in fields
        )])
    response = HttpResponse(buf.getvalue(), content_type="text/csv; charset=utf-8")
    response["Content-Disposition"] = f'attachment; filename="finance-{register}.csv"'
    return response


@api_view(["GET"])
@permission_classes([IsAuthenticated])
def balance_register(request, register):
    register = serializers.ChoiceField(("receivables", "advances")).run_validation(register)
    form = BalanceScope(data=request.query_params)
    form.is_valid(raise_exception=True)
    data = form.validated_data
    business = scoped_period_business(request.user, data["business"])
    aging = data.get("aging")
    client = data.get("client")
    plan = data.get("plan")
    balance_state = data.get("balance_state")
    doctor_id = data.get("doctor_id")
    start = data.get("start")
    if register == "advances" and start is None and ("export_format" in data or "export_language" in data):
        raise ValidationError("Report formats require an advances period and its revision.")
    if aging is not None and register != "receivables":
        raise ValidationError({"aging": "Aging applies only to receivables."})
    if plan is not None and register != "advances":
        raise ValidationError({"plan": "The plan filter applies only to advances."})
    if balance_state is not None and register != "advances":
        raise ValidationError({"balance_state": "The balance state filter applies only to advances."})
    if doctor_id is not None and register != "receivables":
        raise ValidationError({"doctor_id": "The specialist filter applies only to receivables."})
    if start is not None and register != "advances":
        raise ValidationError({"start": "A reporting period applies only to advances."})
    today = timezone.localdate(timezone=ZoneInfo(business.timezone))
    day = data.get("as_of", today)
    if not 2 <= day.year <= 9998 or day > today:
        raise ValidationError({"as_of": "Select a date through today in the business timezone."})
    branches = list(accessible_branches(request.user, business).order_by("name", "pk").values("id", "name"))
    branch = data.get("branch")
    if branch not in (None, UNASSIGNED):
        branch = serializers.IntegerField(min_value=1, max_value=9223372036854775807).run_validation(branch)
        if not any(row["id"] == branch for row in branches):
            raise ValidationError({"branch": "Select an available branch."})
    if client is not None:
        allowed_clients = readable_queryset(Client.objects.all(), actor=request.user, business=business, resource=Resources.CLIENTS)
        if not allowed_clients.filter(pk=client).exists():
            raise ValidationError({"client": "Select a client available to this business."})
    if register == "receivables":
        doctors = Resource.objects.filter(business=business, resource_type="staff").order_by("name", "pk")
        if doctor_id is not None and not doctors.filter(pk=doctor_id).exists():
            raise ValidationError({"doctor_id": "Select a specialist available to this business."})
    if plan is not None:
        plans = readable_plans(business=business, actor=request.user).filter(pk=plan)
        if client is not None:
            plans = plans.filter(client_id=client)
        if not plans.exists():
            raise ValidationError({"plan": "Select an available plan for this client."})
    if start is not None:
        start, day = workspace_period(business, {"start": start, "end": day})
        payload = advances_for_period(business, start=start, end=day, branch=branch, client=client, plan=plan)
        payload["start"] = start.isoformat()
    else:
        payload = confirmed_balances(business, day=day, branch=branch, register=register, client=client, plan=plan,
                                     doctor_id=doctor_id)
    if client is not None:
        payload["client"] = client
    if plan is not None:
        payload["plan"] = plan
    if doctor_id is not None:
        payload["doctor_id"] = doctor_id
    if balance_state is not None:
        payload["balance_state"] = balance_state
        if payload["state"] == "ready":
            rows = [row for row in payload["rows"] if advance_state(row) == balance_state]
            totals = advance_period_totals(rows) if start is not None else balance_totals(rows)
            payload.update(rows=rows, **totals)
    if register == "receivables" and payload["state"] == "ready":
        payload["terms_state"] = receivable_terms.add_register_terms(business, day, payload["rows"])
        if aging is not None:
            if payload["terms_state"] != "ready":
                raise receivable_terms.ReceivableTermsUnavailable()
            rows = [row for row in payload["rows"] if receivable_terms.aging_state(row) == aging]
            payload.update(rows=rows, aging=aging, **balance_totals(rows))
    payload.update({"branches": branches, "as_of": day.isoformat(), "currency": business.currency})
    payload["revision"] = canonical_request_hash([business.pk, register, branch, payload])
    if "export_revision" in data:
        if payload["state"] != "ready" or payload["revision"] != data["export_revision"]:
            raise BalanceChanged()
        export_format = data.get("export_format", "csv")
        language = data.get("export_language", "ru")
        if start is not None:
            from .advance_period_exports import advance_period_export

            response = advance_period_export(payload, export_format, language)
        elif register == "receivables" and export_format != "csv":
            response = receivables_export(payload, export_format, language)
        else:
            response = _download(register, payload)
        write_audit_log(request, AuditLog.Actions.CREATE, business, business=business, metadata={
            "kind": "export", "entity_type": "analytics_report", "report": register, "count": len(payload["rows"]),
            **({"format": export_format} if start is not None or "export_format" in data else {}),
        })
    else:
        if register == "receivables":
            payload["doctors"] = list(doctors.values("id", "name"))
        response = Response(payload)
    response["Cache-Control"] = "private, no-store"
    return response
