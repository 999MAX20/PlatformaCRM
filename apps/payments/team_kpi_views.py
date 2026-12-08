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
from apps.businesses.access import normalize_role
from apps.businesses.models import BusinessMember, BusinessRole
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
    role = serializers.CharField(max_length=32, required=False)


class TeamKPIChanged(APIException):
    status_code = 409
    default_detail = "Refresh the team KPI report before downloading."


LEGACY_SPECIALISTS = (BusinessMember.Roles.STAFF, BusinessMember.Roles.DOCTOR)
STORED_ROLE_CODES = (*BusinessMember.Roles.values, "business_manager", "business_operator")


def _canonical_role(role):
    return BusinessMember.Roles.SPECIALIST if role in LEGACY_SPECIALISTS else normalize_role(role)


def _member_scope(business, member, role):
    roster = BusinessMember.objects.filter(business=business)
    if member is not None and not roster.filter(pk=member).exists():
        raise ValidationError({"member": "Select a member available to this business."})
    custom = BusinessRole.objects.filter(business=business, is_system=False, is_active=True)
    standard = roster.exclude(business_role_id__in=custom.order_by().values("pk"))
    if role is None:
        matched = roster if member is not None else None
    elif role.startswith("custom:"):
        role_id = serializers.IntegerField(min_value=1, max_value=9223372036854775807).run_validation(role.removeprefix("custom:"))
        if not custom.filter(pk=role_id).exists():
            raise ValidationError({"role": "Select a role available to this business."})
        matched = roster.filter(business_role_id=role_id)
    elif role in BusinessMember.Roles.values and role not in LEGACY_SPECIALISTS:
        equivalents = [value for value in STORED_ROLE_CODES if _canonical_role(value) == role]
        matched = standard.filter(role__in=equivalents)
    else:
        raise ValidationError({"role": "Select a role available to this business."})
    if matched is not None and member is not None:
        matched = matched.filter(pk=member)
    return matched, standard, custom


def _csv(request, business, report):
    output = StringIO()
    writer = csv.writer(output)
    columns = ("type", "basis", "start", "end", "currency", "branch", "member", "name",
               "basis_amount", "confirmed_count", "review_count", "unattributed_count")
    selected_role = [report["role"]] if "role" in report else []
    writer.writerow([*columns, *(["role_filter"] if selected_role else [])])
    scope = [report[field] for field in ("basis", "start", "end", "currency", "branch")]
    writer.writerow(["total", *scope, report["member"], None, report["basis_total"], report["confirmed_count"],
                     report["review_count"], report["unattributed_count"], *selected_role])
    writer.writerows(["member", *scope, row["member"], safe_csv_cell(row["name"]), row["basis_amount"],
                      row["confirmed_count"], row["review_count"], None, *selected_role] for row in report["rows"])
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
    role = data.get("role")
    if branch is not None and not branches.filter(pk=branch).exists():
        raise ValidationError({"branch": "Select a branch available to this business."})
    matched, standard, custom = _member_scope(business, member, role)
    selected = branches if branch is None else branches.filter(pk=branch)
    tables = set(connection.introspection.table_names())
    if not {KPIAttributionRevision._meta.db_table, KPIAttributionShare._meta.db_table} <= tables:
        payload = {"state": "setup_required"}
    else:
        payload = team_kpi(business, start=start, end=end, basis=data["basis"], branches=selected, members=matched)
    payload.update({"start": start.isoformat(), "end": end.isoformat(), "currency": business.currency,
                    "basis": data["basis"], "branch": branch, "member": member})
    if role is not None:
        payload["role"] = role
    payload["revision"] = canonical_request_hash([business.pk, payload])
    if "export_revision" in data:
        if payload["state"] != "ready" or data["export_revision"] != payload["revision"]:
            raise TeamKPIChanged()
        response = _csv(request, business, payload)
    else:
        payload["branches"] = list(branches.values("id", "name"))
        standard_codes = {_canonical_role(value) for value in standard.filter(role__in=STORED_ROLE_CODES)
                          .order_by().values_list("role", flat=True).distinct()}
        payload["roles"] = [{"code": value, "name": None} for value in sorted(standard_codes)]
        payload["roles"] += [{"code": f"custom:{pk}", "name": name}
                             for pk, name in custom.order_by("name", "pk").values_list("pk", "name")]
        response = Response(payload)
    response["Cache-Control"] = "private, no-store"
    return response
