import csv
from decimal import Decimal
from io import StringIO

from django.http import HttpResponse
from django.shortcuts import get_object_or_404
from rest_framework import serializers, viewsets
from rest_framework.decorators import action
from rest_framework.permissions import IsAuthenticated
from rest_framework.response import Response

from apps.businesses.access import Actions
from apps.core.audit import write_audit_log
from apps.core.csv_safety import safe_csv_cell
from apps.core.domain_errors import InvalidTransition
from apps.core.idempotency import canonical_request_hash
from apps.core.models import AuditLog

from . import stock, stock_counts
from .stock_models import StockMaterial
from .stock_views import BranchScope, validated


MAX_ID = 9223372036854775807
NO_STORE = {"Cache-Control": "private, no-store"}


class CountScope(BranchScope):
    material = serializers.IntegerField(min_value=1, max_value=MAX_ID)


class CountPageScope(CountScope):
    before = serializers.IntegerField(min_value=1, max_value=MAX_ID, required=False)


class CountReviewScope(BranchScope):
    before = serializers.IntegerField(min_value=1, max_value=MAX_ID, required=False)


class CountLotScope(CountScope):
    after = serializers.IntegerField(min_value=0, max_value=MAX_ID, default=0)


class CountDraftInput(CountScope):
    lot = serializers.IntegerField(min_value=1, max_value=MAX_ID)


class CountObservationInput(CountScope):
    expected_revision = serializers.IntegerField(min_value=0, max_value=2147483646)
    quantity = serializers.DecimalField(max_digits=12, decimal_places=3, min_value=Decimal(0))
    note = serializers.CharField(max_length=250, allow_blank=True, default="")


class CountExportScope(CountPageScope):
    export_revision = serializers.RegexField(r"^[0-9a-f]{64}$")


class StockCountDraftViewSet(viewsets.GenericViewSet):
    permission_classes = [IsAuthenticated]
    lookup_value_regex = r"[1-9][0-9]{0,18}"

    def branch_scope(self, serializer):
        reading = self.request.method == "GET"
        data = validated(serializer, self.request.query_params if reading else self.request.data)
        actor = self.request.user
        business = stock.stock_business(actor, data["business"])
        branch = stock.branch_for(actor, business, data["branch"])
        stock.assert_catalog(actor, business, Actions.VIEW if reading else Actions.UPDATE)
        stock.assert_internal_authority(business)
        return actor, business, branch, data

    def scope(self, serializer):
        actor, business, branch, data = self.branch_scope(serializer)
        material = get_object_or_404(StockMaterial, pk=data["material"], business=business)
        return actor, business, branch, material, data

    def command(self, actor, business, kind, data, operation):
        result = stock.idempotent_stock_command(actor=actor, business=business, action=kind,
            key=self.request.headers.get("Idempotency-Key"), payload=data, operation=operation)
        return Response(result.data, status=result.status_code, headers=NO_STORE)

    def list(self, request):
        actor, business, branch, material, data = self.scope(CountPageScope)
        if not stock_counts.available():
            return Response({"state": "setup_required", "items": [], "next": None, "can_manage": False}, headers=NO_STORE)
        rows = stock_counts.list_drafts(business, branch, material.pk, data.get("before"))
        return Response(rows | {"state": "ready", "can_manage": stock.catalog_allowed(actor, business, Actions.UPDATE)},
                        headers=NO_STORE)

    @action(detail=False, methods=["get"])
    def review(self, request):
        _, business, branch, data = self.branch_scope(CountReviewScope)
        if not stock_counts.available():
            return Response({"state": "setup_required", "items": [], "next": None}, headers=NO_STORE)
        report = stock_counts.review_discrepancies(business, branch, data.get("before"))
        return Response(report | {"state": "ready"}, headers=NO_STORE)

    @action(detail=False, methods=["get"])
    def lots(self, request):
        actor, business, branch, material, data = self.scope(CountLotScope)
        stock.assert_catalog(actor, business, Actions.UPDATE)
        stock_counts.require_schema()
        return Response(stock_counts.lots(business, branch, material.pk, data["after"]), headers=NO_STORE)

    def create(self, request):
        actor, business, branch, material, data = self.scope(CountDraftInput)
        stock_counts.require_schema()
        return self.command(actor, business, "count_snapshot", data, lambda: stock_counts.create_draft(
            actor=actor, business=business, branch=branch, material_id=material.pk, lot_id=data["lot"],
        ))

    def _detail(self, pk, serializer):
        _, business, branch, material, data = self.scope(serializer)
        stock_counts.require_schema()
        draft = stock_counts.draft_for(business, branch, material.pk, pk)
        report = stock_counts.detail(business, branch, draft, data.get("before"))
        report["export_revision"] = canonical_request_hash([business.pk, branch.pk, report])
        return business, branch, draft, report, data

    def retrieve(self, request, pk=None):
        _, _, _, report, _ = self._detail(pk, CountPageScope)
        return Response(report, headers=NO_STORE)

    @action(detail=True, methods=["post"])
    def observations(self, request, pk=None):
        actor, business, branch, material, data = self.scope(CountObservationInput)
        stock_counts.require_schema()
        draft = stock_counts.draft_for(business, branch, material.pk, pk)
        return self.command(actor, business, "count_observation", data | {"draft": draft.pk}, lambda: stock_counts.observe(
            actor=actor, business=business, branch=branch, draft=draft, expected_revision=data["expected_revision"],
            quantity=data["quantity"], note=data["note"],
        ))

    @action(detail=True, methods=["get"])
    def export(self, request, pk=None):
        business, branch, draft, report, data = self._detail(pk, CountExportScope)
        if report["export_revision"] != data["export_revision"]:
            raise InvalidTransition("Refresh this count before exporting.")
        out = StringIO()
        writer = csv.writer(out)
        writer.writerow(["draft", "branch", "receipt", "lot", "type", "movement", "version", "quantity",
                         "difference_from_snapshot", "movement_changed", "actor", "recorded_at", "note"])
        prefix = [draft.pk, branch.pk, report["receipt"], safe_csv_cell(report["lot_code"])]
        writer.writerow([*prefix, "snapshot", report["snapshot_movement"], None, report["snapshot_quantity"],
                         None, report["movement_changed"], safe_csv_cell(report["created_by"]), report["created_at"], None])
        writer.writerow([*prefix, "current", report["current_movement"], None, report["current_quantity"],
                         None, report["movement_changed"]])
        for row in report["observations"]:
            writer.writerow([*prefix, "observation", None, row["revision"], row["quantity"], row["difference"],
                             report["movement_changed"], safe_csv_cell(row["created_by"]), row["created_at"], safe_csv_cell(row["note"])])
        write_audit_log(request, AuditLog.Actions.CREATE, draft, business=business,
            metadata={"kind": "export", "report": "stock_count_draft", "count": len(report["observations"])})
        return HttpResponse(out.getvalue(), content_type="text/csv; charset=utf-8",
                            headers=NO_STORE | {"Content-Disposition": 'attachment; filename="stock-count-draft.csv"'})
