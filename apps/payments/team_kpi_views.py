import csv
from io import StringIO
from zoneinfo import ZoneInfo

from django.db import connection
from django.http import HttpResponse
from django.utils import timezone
from rest_framework import serializers
from rest_framework.decorators import api_view, permission_classes
from rest_framework.exceptions import APIException, ValidationError
from rest_framework.permissions import IsAuthenticated
from rest_framework.response import Response

from apps.analytics.workspace import workspace_period
from apps.branches.access import accessible_branches
from apps.businesses.models import BusinessMember
from apps.core.audit import write_audit_log
from apps.core.csv_safety import safe_csv_cell
from apps.core.idempotency import canonical_request_hash
from apps.core.models import AuditLog

from .kpi_attribution_models import KPIAttributionRevision, KPIAttributionShare
from .kpi_preview import simulation_business
from .personal_kpi_views import PersonalKPIScope
from .team_kpi import team_kpi


class TeamKPIScope(PersonalKPIScope):
    member = serializers.IntegerField(min_value=1, max_value=9223372036854775807, required=False)
    branch = serializers.IntegerField(min_value=1, max_value=9223372036854775807, required=False)


class TeamKPIChanged(APIException):
    status_code = 409
    default_detail = "Refresh the team KPI report before downloading."


def _csv(request, business, report):
    output = StringIO()
    writer = csv.writer(output)
    writer.writerow(("type", "basis", "start", "end", "currency", "branch", "member", "name",
                     "basis_amount", "confirmed_count", "review_count", "unattributed_count"))
    scope = [report[field] for field in ("basis", "start", "end", "currency", "branch")]
    writer.writerow(["total", *scope, report["member"], None, report["basis_total"], report["confirmed_count"],
                     report["review_count"], report["unattributed_count"]])
    writer.writerows(["member", *scope, row["member"], safe_csv_cell(row["name"]), row["basis_amount"],
                      row["confirmed_count"], row["review_count"], None] for row in report["rows"])
    response = HttpResponse(("\ufeff" + output.getvalue()).encode("utf-8"), content_type="text/csv; charset=utf-8")
    response["Content-Disposition"] = 'attachment; filename="team-kpi-basis.csv"'
    write_audit_log(request, AuditLog.Actions.CREATE, business, business=business,
                    metadata={"kind": "export", "entity_type": "analytics_report", "report": "team_kpi",
                              "count": len(report["rows"])})
    return response


@api_view(["GET"])
@permission_classes([IsAuthenticated])
def team_kpi_view(request):
    form = TeamKPIScope(data=request.query_params)
    form.is_valid(raise_exception=True)
    data = form.validated_data
    business = simulation_business(request.user, data["business"])
    start, end = workspace_period(business, data)
    if end > timezone.localdate(timezone=ZoneInfo(business.timezone)):
        raise ValidationError({"end": "Select an end date through today in the business timezone."})
    branches = accessible_branches(request.user, business).order_by("name", "pk")
    branch = data.get("branch")
    member = data.get("member")
    if branch is not None and not branches.filter(pk=branch).exists():
        raise ValidationError({"branch": "Select a branch available to this business."})
    if member is not None and not BusinessMember.objects.filter(business=business, pk=member).exists():
        raise ValidationError({"member": "Select a member available to this business."})
    selected = branches if branch is None else branches.filter(pk=branch)
    tables = set(connection.introspection.table_names())
    if not {KPIAttributionRevision._meta.db_table, KPIAttributionShare._meta.db_table} <= tables:
        payload = {"state": "setup_required"}
    else:
        payload = team_kpi(business, start=start, end=end, basis=data["basis"], branches=selected, member=member)
    payload.update({"start": start.isoformat(), "end": end.isoformat(), "currency": business.currency,
                    "basis": data["basis"], "branch": branch, "member": member})
    payload["revision"] = canonical_request_hash([business.pk, payload])
    if "export_revision" in data:
        if payload["state"] != "ready" or data["export_revision"] != payload["revision"]:
            raise TeamKPIChanged()
        response = _csv(request, business, payload)
    else:
        payload["branches"] = list(branches.values("id", "name"))
        response = Response(payload)
    response["Cache-Control"] = "private, no-store"
    return response
