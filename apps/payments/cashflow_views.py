import csv
from collections import defaultdict
from decimal import Decimal
import io
from zoneinfo import ZoneInfo

from django.http import HttpResponse
from django.utils import timezone
from rest_framework import serializers
from rest_framework.decorators import api_view, permission_classes
from rest_framework.exceptions import APIException, PermissionDenied, ValidationError
from rest_framework.permissions import IsAuthenticated
from rest_framework.response import Response

from apps.analytics.workspace import workspace_period
from apps.branches.access import accessible_branches
from apps.businesses.access import Actions, Resources, can
from apps.businesses.models import RolePermission
from apps.core.audit import write_audit_log
from apps.core.csv_safety import safe_csv_cell
from apps.core.idempotency import canonical_request_hash
from apps.core.models import AuditLog
from .cashflow_report import confirmed_cashflow
from .financial_periods import scoped_period_business
from .models import Payment
from .period_views import PeriodScope


FIELDS = ("id", "payment", "kind", "amount", "branch", "method", "group", "source_date", "posting_date", "client",
          "doctor_id", "doctor_name", "fiscal_status")


class CashflowScope(PeriodScope):
    start = serializers.DateField(required=False)
    end = serializers.DateField(required=False)
    branch = serializers.CharField(max_length=19, required=False)
    method = serializers.ChoiceField(Payment.Methods.values, required=False)
    doctor_id = serializers.IntegerField(min_value=1, max_value=9223372036854775807, required=False)
    registrar_id = serializers.IntegerField(min_value=1, max_value=9223372036854775807, required=False)
    group_by = serializers.ChoiceField(("day", "week", "month"), default="day")
    export_revision = serializers.RegexField(r"^[0-9a-f]{64}$", required=False)
    export_group = serializers.DateField(required=False)

    def validate(self, data):
        if "export_group" in data and "export_revision" not in data:
            raise ValidationError({"export_group": "A report version is required to download a group."})
        return data


class CashflowChanged(APIException):
    status_code = 409
    default_detail = "Refresh the cash flow report before downloading."


def _group_exports(payload, scope):
    rows = defaultdict(list)
    for row in payload["rows"]:
        rows[row["group"]].append(row)
    context = [payload[key] for key in ("start", "end", "group_by", "coverage", "currency")]
    return {
        group: (canonical_request_hash([*scope, context, group, group_rows]), group_rows)
        for group, group_rows in rows.items()
    }


def _csv(payload, *, show_registrar):
    buffer = io.StringIO()
    writer = csv.writer(buffer)
    fields = FIELDS + (("registrar_id", "registrar_name") if show_registrar else ())
    writer.writerow(["start", "end", "coverage", "currency", *fields])
    for row in payload["rows"]:
        writer.writerow([payload["start"], payload["end"], payload["coverage"], payload["currency"], *(
            Decimal(row[key]) if key == "amount" else safe_csv_cell(row[key]) for key in fields
        )])
    response = HttpResponse(buffer.getvalue(), content_type="text/csv; charset=utf-8")
    response["Content-Disposition"] = 'attachment; filename="finance-cashflow.csv"'
    return response


@api_view(["GET"])
@permission_classes([IsAuthenticated])
def cashflow_report(request):
    form = CashflowScope(data=request.query_params)
    form.is_valid(raise_exception=True)
    data = form.validated_data
    business = scoped_period_business(request.user, data["business"])
    start, end = workspace_period(business, data)
    if end > timezone.localdate(timezone=ZoneInfo(business.timezone)):
        raise ValidationError({"end": "Select an end date through today in the business timezone."})
    branches = list(accessible_branches(request.user, business).order_by("name", "pk").values("id", "name"))
    branch = data.get("branch")
    if branch not in (None, "unassigned"):
        branch = serializers.IntegerField(min_value=1, max_value=9223372036854775807).run_validation(branch)
        if not any(row["id"] == branch for row in branches):
            raise ValidationError({"branch": "Select an available branch."})
    method, group_by = data.get("method"), data["group_by"]
    doctor_id, registrar_id = data.get("doctor_id"), data.get("registrar_id")
    show_registrar = can(request.user, business, Resources.TEAM, Actions.VIEW).scope == RolePermission.Scopes.BUSINESS
    if registrar_id is not None and not show_registrar:
        raise PermissionDenied("The payment registrar filter requires access to the business team.")
    exporting = "export_revision" in data
    payload = confirmed_cashflow(business, start=start, end=end, branch=branch, method=method, group_by=group_by,
        doctor_id=doctor_id, registrar_id=registrar_id, show_registrar=show_registrar,
        include_people=not exporting, include_details=True)
    people = {name: payload.pop(name) for name in ("doctors", "registrars") if name in payload}
    payload.update({"branches": branches, "start": start.isoformat(), "end": end.isoformat(),
                    "group_by": group_by, "currency": business.currency})
    scope = (business.pk, branch, method, doctor_id, registrar_id, show_registrar)
    payload["revision"] = canonical_request_hash([*scope, payload])
    groups = _group_exports(payload, scope) if payload["state"] == "ready" else {}
    if exporting:
        if payload["state"] != "ready":
            raise CashflowChanged()
        if group := data.get("export_group"):
            entry = groups.get(group.isoformat())
            if entry is None:
                raise CashflowChanged()
            revision, rows = entry
        else:
            revision, rows = payload["revision"], payload["rows"]
        if revision != data["export_revision"]:
            raise CashflowChanged()
        payload["rows"] = rows
        response = _csv(payload, show_registrar=show_registrar)
        write_audit_log(request, AuditLog.Actions.CREATE, business, business=business, metadata={
            "kind": "export", "entity_type": "analytics_report", "report": "cashflow", "count": len(rows),
            **({"group": group.isoformat()} if group is not None else {}),
        })
    else:
        for group in payload.get("groups", []):
            group["revision"] = groups[group["date"]][0]
        response = Response(payload | people)
    response["Cache-Control"] = "private, no-store"
    return response
