import csv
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
from .financial_periods import scoped_period_business
from .journal_report import JOURNAL_GROUPS, SOURCES, confirmed_journal
from .period_views import PeriodScope


FIELDS = ("id", "kind", "amount", "branch", "source", "source_id", "source_date", "posting_date", "visit", "client")


class JournalScope(PeriodScope):
    start = serializers.DateField(required=False)
    end = serializers.DateField(required=False)
    branch = serializers.CharField(max_length=19, required=False)
    kind = serializers.ChoiceField((*SOURCES, *JOURNAL_GROUPS), required=False)
    fact = serializers.IntegerField(min_value=1, max_value=9223372036854775807, required=False)
    author_id = serializers.IntegerField(min_value=1, max_value=9223372036854775807, required=False)
    export_revision = serializers.RegexField(r"^[0-9a-f]{64}$", required=False)


class JournalChanged(APIException):
    status_code = 409
    default_detail = "Refresh the finance journal before downloading."


def _csv(payload, *, show_author):
    buffer = io.StringIO()
    writer = csv.writer(buffer)
    author_fields = ("author_id", "author_name") if show_author else ()
    writer.writerow(["start", "end", "currency", "coverage", *FIELDS, *author_fields])
    for row in payload["rows"]:
        authors = [row["author_id"], safe_csv_cell(row["author_name"])] if show_author else []
        writer.writerow([payload["start"], payload["end"], payload["currency"], payload["coverage"],
                         *(row[field] for field in FIELDS), *authors])
    response = HttpResponse(buffer.getvalue(), content_type="text/csv; charset=utf-8")
    response["Content-Disposition"] = 'attachment; filename="finance-operations.csv"'
    return response


@api_view(["GET"])
@permission_classes([IsAuthenticated])
def journal_report(request):
    form = JournalScope(data=request.query_params)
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
    kind, fact = data.get("kind"), data.get("fact")
    author_id = data.get("author_id")
    show_author = can(request.user, business, Resources.TEAM, Actions.VIEW).scope == RolePermission.Scopes.BUSINESS
    if author_id is not None and not show_author:
        raise PermissionDenied("The journal author filter requires access to the business team.")
    exporting = "export_revision" in data
    payload = confirmed_journal(business, start=start, end=end, branch=branch, kind=kind, fact=fact, author_id=author_id,
        show_author=show_author, include_authors=show_author and not exporting)
    authors = {"authors": payload.pop("authors")} if "authors" in payload else {}
    payload.update({"start": start.isoformat(), "end": end.isoformat(), "currency": business.currency})
    payload["revision"] = canonical_request_hash([business.pk, branch, kind, fact, author_id, show_author, payload])
    if exporting:
        if payload["state"] != "ready" or payload["revision"] != data["export_revision"]:
            raise JournalChanged()
        response = _csv(payload, show_author=show_author)
        write_audit_log(request, AuditLog.Actions.CREATE, business, business=business, metadata={
            "kind": "export", "entity_type": "analytics_report", "report": "finance_operations", "count": len(payload["rows"]),
        })
    else:
        response = Response(payload | authors | {"branches": branches})
    response["Cache-Control"] = "private, no-store"
    return response
