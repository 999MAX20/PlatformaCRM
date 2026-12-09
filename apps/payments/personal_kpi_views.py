import csv
from io import StringIO
from zoneinfo import ZoneInfo

from django.conf import settings
from django.db import connection
from django.http import HttpResponse
from django.utils import timezone
from rest_framework import serializers
from rest_framework.decorators import api_view, permission_classes
from rest_framework.exceptions import APIException, PermissionDenied, ValidationError
from rest_framework.permissions import IsAuthenticated
from rest_framework.response import Response

from apps.analytics.workspace import workspace_period
from apps.businesses.models import Business, BusinessMember
from apps.core.audit import write_audit_log
from apps.core.idempotency import canonical_request_hash
from apps.core.models import AuditLog

from .kpi_views import KPIBasisInput
from .kpi_attribution_models import KPIAttributionRevision, KPIAttributionShare
from .kpi_target_preview import target_control_example
from .personal_kpi import personal_kpi


class PersonalKPIScope(KPIBasisInput):
    start = serializers.DateField(required=False)
    end = serializers.DateField(required=False)
    export_revision = serializers.RegexField(r"^[0-9a-f]{64}$", required=False)


class PersonalKPIChanged(APIException):
    status_code = 409
    default_detail = "Refresh your individual KPI report before downloading."


def _personal_member(user, business_id):
    if not settings.DENTAL_FINANCIAL_EVENTS_ENABLED:
        raise PermissionDenied()
    member = BusinessMember.objects.select_related("business", "user").filter(
        business_id=business_id, user=user, is_active=True,
        business__business_type=Business.BusinessTypes.DENTISTRY, business__currency="KZT",
        business__financial_source_mode="manual",
    ).first()
    if member is None:
        raise PermissionDenied()
    return member


def _export(request, member, report):
    out = StringIO()
    writer = csv.writer(out)
    writer.writerow(["type", "basis", "currency", "start", "end", "fact", "posting_date", "branch", "share",
                     "basis_amount", "confirmed_count", "review_count"])
    base = [report["basis"], report["currency"], report["start"], report["end"]]
    writer.writerow(["total", *base, None, None, None, None, report["basis_total"], report["confirmed_count"], report["review_count"]])
    for row in report["rows"]:
        writer.writerow(["fact", *base, row["fact"], row["posting_date"], row["branch"], row["share"], row["basis_amount"]])
    response = HttpResponse(out.getvalue(), content_type="text/csv; charset=utf-8")
    response["Content-Disposition"] = 'attachment; filename="personal-kpi-basis.csv"'
    write_audit_log(request, AuditLog.Actions.CREATE, member, business=member.business, metadata={
        "kind": "export", "entity_type": "analytics_report", "report": "personal_kpi", "count": len(report["rows"]),
    })
    return response


@api_view(["GET"])
@permission_classes([IsAuthenticated])
def personal_kpi_view(request):
    form = PersonalKPIScope(data=request.query_params)
    form.is_valid(raise_exception=True)
    data = form.validated_data
    member = _personal_member(request.user, data["business"])
    start, end = workspace_period(member.business, data)
    if end > timezone.localdate(timezone=ZoneInfo(member.business.timezone)):
        raise ValidationError({"end": "Select an end date through today in the business timezone."})
    tables = set(connection.introspection.table_names())
    if not {KPIAttributionRevision._meta.db_table, KPIAttributionShare._meta.db_table} <= tables:
        payload = {"state": "setup_required"}
    else:
        payload = personal_kpi(member, start=start, end=end, basis=data["basis"])
    payload.update({"start": start.isoformat(), "end": end.isoformat(), "currency": "KZT", "basis": data["basis"]})
    payload["revision"] = canonical_request_hash([member.pk, payload])
    if "export_revision" in data:
        if payload["state"] != "ready" or data["export_revision"] != payload["revision"]:
            raise PersonalKPIChanged()
        response = _export(request, member, payload)
    else:
        response = Response(payload | {"control_example": target_control_example()})
    response["Cache-Control"] = "private, no-store"
    return response
