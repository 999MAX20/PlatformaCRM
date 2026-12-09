import csv
from decimal import Decimal
from io import StringIO
from zoneinfo import ZoneInfo

from django.db import connection
from django.http import HttpResponse
from django.shortcuts import get_object_or_404
from django.utils import timezone
from rest_framework import serializers, viewsets
from rest_framework.decorators import action
from rest_framework.exceptions import APIException, ValidationError
from rest_framework.permissions import IsAuthenticated
from rest_framework.response import Response

from apps.analytics.workspace import workspace_period
from apps.branches.access import accessible_branches
from apps.businesses.models import BusinessMember
from apps.core.audit import write_audit_log
from apps.core.csv_safety import safe_csv_cell
from apps.core.idempotency import canonical_request_hash, run_idempotent_crm_command
from apps.core.models import AuditLog
from . import kpi_rules
from .kpi_accrual_preview import draft_accrual_preview
from .kpi_attribution_models import KPIAttributionRevision, KPIAttributionShare
from .kpi_preview import simulation_business
from .kpi_rule_models import KPIRewardRule, KPIRewardRuleDraft
from .period_views import PeriodScope


class DraftCursor(PeriodScope):
    before = serializers.IntegerField(min_value=1, max_value=9223372036854775807, required=False)


class DraftFilters(PeriodScope):
    basis = serializers.ChoiceField(KPIRewardRuleDraft.Bases.values, required=False)
    effective_on = serializers.DateField(required=False)
    branch = serializers.IntegerField(min_value=1, max_value=9223372036854775807, required=False)
    performer = serializers.IntegerField(min_value=1, max_value=9223372036854775807, required=False)


class DraftList(DraftFilters, DraftCursor):
    include_export = serializers.BooleanField(required=False, default=False)


class DraftExport(DraftFilters):
    revision = serializers.RegexField(r"^[0-9a-f]{64}$")


class RuleDraftsChanged(APIException):
    status_code = 409
    default_detail = "Refresh the reward rules before downloading."


class DraftOverlapInput(PeriodScope):
    version = serializers.IntegerField(min_value=1, max_value=2147483647)


class DraftAccrualInput(DraftOverlapInput):
    start = serializers.DateField(required=False)
    end = serializers.DateField(required=False)
    branch = serializers.IntegerField(min_value=1, max_value=9223372036854775807, required=False)
    member = serializers.IntegerField(min_value=1, max_value=9223372036854775807, required=False)
    export_revision = serializers.RegexField(r"^[0-9a-f]{64}$", required=False)


class DraftAccrualChanged(APIException):
    status_code = 409
    default_detail = "Refresh the reward preview before downloading."


def _accrual_csv(request, business, report):
    buffer = StringIO()
    writer = csv.writer(buffer)
    lines = ("fact", "source_date", "posting_date", "branch", "attribution_version", "member", "name", "share",
             "basis_amount", "preview_amount")
    totals = ("confirmed_count", "review_count", "unattributed_count")
    member = [report["filter_member"]] if "filter_member" in report else []
    writer.writerow(["type", "start", "end", "currency", "rule", "rule_version", "basis", "rate",
                     "filter_branch", "rule_branch", "rule_performer", *lines, *totals,
                     *(["filter_member"] if member else [])])
    scope = [report[field] for field in ("start", "end", "currency", "rule", "rule_version", "basis", "rate",
                                        "filter_branch", "rule_branch", "rule_performer")]
    writer.writerow(["total", *scope, *([None] * (len(lines) - 1)), report["preview_total"],
                     *(report[key] for key in totals), *member])
    for row in report["rows"]:
        writer.writerow(["fact", *scope, *(safe_csv_cell(row[key]) for key in lines), *([None] * len(totals)), *member])
    response = HttpResponse(("\ufeff" + buffer.getvalue()).encode("utf-8"), content_type="text/csv; charset=utf-8")
    response["Content-Disposition"] = 'attachment; filename="kpi-reward-preview.csv"'
    write_audit_log(request, AuditLog.Actions.CREATE, business, business=business,
                    metadata={"kind": "export", "entity_type": "analytics_report", "report": "kpi_reward_preview",
                              "count": len(report["rows"])})
    return response


class DraftContents(PeriodScope):
    basis = serializers.ChoiceField(KPIRewardRuleDraft.Bases.values)
    rate = serializers.DecimalField(max_digits=5, decimal_places=2, min_value=Decimal("0"),
                                    max_value=Decimal("100.00"))
    starts_on = serializers.DateField()
    ends_on = serializers.DateField(required=False, allow_null=True)
    branch = serializers.IntegerField(min_value=1, max_value=9223372036854775807, required=False, allow_null=True)
    performer = serializers.IntegerField(min_value=1, max_value=9223372036854775807, required=False, allow_null=True)
    reason = serializers.CharField(max_length=300)

    def validate(self, data):
        if data.get("ends_on") and data["ends_on"] < data["starts_on"]:
            raise ValidationError({"ends_on": "Select an end date on or after the start date."})
        return data


class NewDraft(DraftContents):
    name = serializers.CharField(max_length=150)


class ReviseDraft(DraftContents):
    expected_version = serializers.IntegerField(min_value=1, max_value=2147483646)


class KPIRewardRuleViewSet(viewsets.GenericViewSet):
    permission_classes = [IsAuthenticated]
    lookup_value_regex = "[0-9]+"

    def scope(self, serializer=PeriodScope):
        reading = self.request.method == "GET"
        form = serializer(data=self.request.query_params if reading else self.request.data)
        form.is_valid(raise_exception=True)
        data = dict(form.validated_data)
        actor = self.request.user
        return actor, simulation_business(actor, data.pop("business")), data

    def command(self, actor, business, action_name, data, operation):
        key = self.request.headers.get("Idempotency-Key")
        if not key:
            raise ValidationError({"idempotency_key": "This header is required."})
        result = run_idempotent_crm_command(actor=actor, business=business, action=f"kpi_rule.{action_name}",
            idempotency_key=key, payload=data, operation=lambda: operation(actor, business, **data))
        return Response(result.data, status=result.status_code, headers={"Cache-Control": "private, no-store"})

    def list(self, request):
        actor, business, data = self.scope(DraftList)
        self.validate_draft_filters(actor, business, data)
        return Response(kpi_rules.list_latest_drafts(business, **data), headers={"Cache-Control": "private, no-store"})

    @staticmethod
    def validate_draft_filters(actor, business, data):
        branch = data.get("branch")
        if branch is not None and not accessible_branches(actor, business).filter(pk=branch).exists():
            raise ValidationError({"branch": "Select an available branch."})
        performer = data.get("performer")
        if performer is not None and not BusinessMember.objects.filter(business=business, pk=performer).exists():
            raise ValidationError({"performer": "Select a member of this business."})

    @action(detail=False, methods=["get"], url_path="csv")
    def download_drafts(self, request):
        actor, business, data = self.scope(DraftExport)
        self.validate_draft_filters(actor, business, data)
        revision = data.pop("revision")
        snapshot, rows = kpi_rules.draft_export_snapshot(business, **data)
        if snapshot.get("revision") != revision:
            raise RuleDraftsChanged()
        columns = ("rule", "name", "status", "version", "basis", "rate", "starts_on", "ends_on",
                   "branch", "branch_name", "performer", "performer_name")
        output = StringIO()
        writer = csv.writer(output)
        writer.writerow(columns)
        writer.writerows([safe_csv_cell(row[column]) for column in columns] for row in rows)
        response = HttpResponse(("\ufeff" + output.getvalue()).encode("utf-8"), content_type="text/csv; charset=utf-8",
                                headers={"Cache-Control": "private, no-store"})
        response["Content-Disposition"] = 'attachment; filename="kpi-rule-drafts.csv"'
        write_audit_log(request, AuditLog.Actions.CREATE, business, business=business,
                        metadata={"kind": "export", "entity_type": "kpi_rule_drafts", "count": len(rows)})
        return response

    def retrieve(self, request, pk=None):
        _, business, data = self.scope(DraftCursor)
        rule = get_object_or_404(KPIRewardRule, business=business, pk=pk)
        versions = rule.drafts.select_related("rule").order_by("-version")
        if before := data.get("before"):
            versions = versions.filter(version__lt=before)
        rows = list(versions[:51])
        return Response({
            "items": [kpi_rules.draft_data(row) for row in rows[:50]],
            "next": rows[49].version if len(rows) > 50 else None,
        }, headers={"Cache-Control": "private, no-store"})

    @action(detail=True, methods=["get"], url_path="overlaps")
    def overlaps(self, request, pk=None):
        _, business, data = self.scope(DraftOverlapInput)
        return Response(kpi_rules.draft_overlaps(business, pk, **data), headers={"Cache-Control": "private, no-store"})

    @action(detail=True, methods=["get"], url_path="accrual-preview")
    def accrual_preview(self, request, pk=None):
        actor, business, data = self.scope(DraftAccrualInput)
        start, end = workspace_period(business, data)
        if end > timezone.localdate(timezone=ZoneInfo(business.timezone)):
            raise ValidationError({"end": "Select an end date through today in the business timezone."})
        draft = get_object_or_404(KPIRewardRuleDraft.objects.select_related("rule"),
                                  rule__business=business, rule_id=pk, version=data["version"])
        branches = accessible_branches(actor, business).order_by("name", "pk")
        branch = data.get("branch")
        selected = branches if branch is None else branches.filter(pk=branch)
        if branch is not None and not selected.exists():
            raise ValidationError({"branch": "Select a branch available to this business."})
        member = data.get("member")
        if member is not None and not BusinessMember.objects.filter(business=business, pk=member).exists():
            raise ValidationError({"member": "Select a member available to this business."})
        required_tables = {KPIAttributionRevision._meta.db_table, KPIAttributionShare._meta.db_table}
        if required_tables <= set(connection.introspection.table_names()):
            report = draft_accrual_preview(business, draft, start=start, end=end, branches=selected, member=member)
        else:
            report = {"state": "setup_required"}
        report.update(start=start.isoformat(), end=end.isoformat(), currency=business.currency, rule=draft.rule_id,
                      rule_name=draft.rule.name, rule_version=draft.version, basis=draft.basis, rate=format(draft.rate, ".2f"),
                      filter_branch=branch, rule_branch=draft.branch_id, rule_performer=draft.performer_id)
        if member is not None:
            report["filter_member"] = member
        report["revision"] = canonical_request_hash([business.pk, report])
        if "export_revision" in data:
            if report["state"] != "ready" or data["export_revision"] != report["revision"]:
                raise DraftAccrualChanged()
            response = _accrual_csv(request, business, report)
        else:
            report["branches"] = list(branches.values("id", "name"))
            response = Response(report)
        response["Cache-Control"] = "private, no-store"
        return response

    def create(self, request):
        actor, business, data = self.scope(NewDraft)
        return self.command(actor, business, "create", data, kpi_rules.create_rule)

    @action(detail=True, methods=["post"], url_path="versions")
    def create_version(self, request, pk=None):
        actor, business, data = self.scope(ReviseDraft)
        rule = get_object_or_404(KPIRewardRule, business=business, pk=pk)
        return self.command(actor, business, "revise", data | {"rule_id": rule.pk}, kpi_rules.revise_rule)
