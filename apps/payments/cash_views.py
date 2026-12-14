from decimal import Decimal

from django.db import transaction
from django.shortcuts import get_object_or_404
from rest_framework import serializers, viewsets
from rest_framework.decorators import action
from rest_framework.exceptions import PermissionDenied, ValidationError
from rest_framework.permissions import IsAuthenticated
from rest_framework.response import Response

from apps.branches.access import accessible_branches
from apps.businesses.access import Actions, Resources, can
from apps.businesses.models import RolePermission
from apps.core.audit import write_audit_log
from apps.core.domain_errors import InvalidTransition
from apps.core.idempotency import run_idempotent_crm_command
from apps.core.models import AuditLog
from apps.procurement.views import StrictSerializer

from . import cash_shifts
from .accounting_reports import FIELDS as ACCOUNTING_REPORTS, accounting_snapshot
from .accounting_exports import accounting_export
from .cash_models import CashShift
from .cash_shift_exports import cash_accounting_export, shift_history_export
from .journal_report import SOURCES
from .models import Payment


class CashScope(StrictSerializer):
    business = serializers.IntegerField(min_value=1, max_value=9223372036854775807)


class CashDateScope(CashScope):
    branch_id = serializers.IntegerField(min_value=1, max_value=9223372036854775807, required=False)
    register_id = serializers.IntegerField(min_value=1, max_value=9223372036854775807, required=False)
    opened_from = serializers.DateField(required=False)
    opened_to = serializers.DateField(required=False)

    def validate(self, data):
        start, end = data.get("opened_from"), data.get("opened_to")
        for field, day in (("opened_from", start), ("opened_to", end)):
            if day is not None and not 2 <= day.year <= 9998:
                raise ValidationError({field: "Use a year between 0002 and 9998."})
        if start and end and start > end:
            raise ValidationError({"opened_to": "Choose an end date on or after the start."})
        return data


class CashHistoryScope(CashDateScope):
    state = serializers.ChoiceField(CashShift.States.values, required=False)
    opened_by_id = serializers.IntegerField(min_value=1, max_value=9223372036854775807, required=False)


class AccountingFileScope(CashScope):
    revision = serializers.RegexField(r"^[0-9a-f]{64}$", required=False)
    export_format = serializers.ChoiceField(("csv", "xlsx", "pdf"), required=False)
    export_language = serializers.ChoiceField(("ru", "kk", "en"), required=False)

    def validate(self, data):
        data = super().validate(data)
        if ("revision" in data) != ("export_format" in data) or ("export_language" in data and "export_format" not in data):
            raise ValidationError({"revision": "Choose a format and use the current report revision to download."})
        return data


class CashAccountingScope(AccountingFileScope, CashDateScope):
    shift_id = serializers.IntegerField(min_value=1, max_value=9223372036854775807, required=False)


class AccountingRegisterScope(AccountingFileScope):
    report = serializers.ChoiceField(tuple(ACCOUNTING_REPORTS))
    branch_id = serializers.IntegerField(min_value=1, max_value=9223372036854775807, required=False)
    start = serializers.DateField(required=False)
    end = serializers.DateField()
    method = serializers.ChoiceField(Payment.Methods.values, required=False)
    kind = serializers.ChoiceField(tuple(SOURCES), required=False)
    client = serializers.IntegerField(min_value=1, max_value=9223372036854775807, required=False)

    def validate(self, data):
        data = super().validate(data)
        report = data["report"]
        period = report in ("cashflow", "journal")
        if period != ("start" in data):
            raise ValidationError({"start": "Use a date range only for cash flow and the journal."})
        permitted = {"cashflow": "method", "journal": "kind"}.get(report, "client")
        if data.keys() & ({"method", "kind", "client"} - {permitted}):
            raise ValidationError({"report": "Choose filters for the selected register."})
        return data


class CashListScope(CashHistoryScope):
    include_export = serializers.BooleanField(default=False)


class CashExportScope(CashHistoryScope):
    revision = serializers.RegexField(r"^[0-9a-f]{64}$")


class CashReportExportScope(CashExportScope):
    export_format = serializers.ChoiceField(("csv", "xlsx", "pdf"))
    export_language = serializers.ChoiceField(("ru", "kk", "en"), default="ru")


class RegisterInput(CashScope):
    branch_id = serializers.IntegerField(min_value=1, max_value=9223372036854775807)
    name = serializers.CharField(max_length=100)


class OpenShiftInput(CashScope):
    register_id = serializers.IntegerField(min_value=1, max_value=9223372036854775807)
    opening_amount = serializers.DecimalField(min_value=Decimal(0), max_digits=14, decimal_places=2)


class ShiftRevision(CashScope):
    revision = serializers.IntegerField(min_value=1)


class CashExpensePage(ShiftRevision):
    before = serializers.IntegerField(min_value=1, max_value=9223372036854775807)


class CashLinkInput(ShiftRevision):
    payment_id = serializers.IntegerField(min_value=1, max_value=9223372036854775807)


class CashCountInput(ShiftRevision):
    counted_amount = serializers.DecimalField(min_value=Decimal(0), max_digits=14, decimal_places=2)
    reason = serializers.CharField(max_length=300, allow_blank=True, default="")


class CashShiftViewSet(viewsets.GenericViewSet):
    permission_classes = [IsAuthenticated]
    lookup_value_regex = "[0-9]+"

    def context(self, serializer=CashScope, permission=Actions.VIEW):
        form = serializer(data=self.request.query_params if self.request.method == "GET" else self.request.data)
        form.is_valid(raise_exception=True)
        data = dict(form.validated_data)
        actor = self.request.user
        return actor, cash_shifts.cash_business(actor, data.pop("business"), permission), data

    def command(self, actor, business, name, data, operation):
        key = self.request.headers.get("Idempotency-Key")
        if not key:
            raise ValidationError({"idempotency_key": "This header is required."})
        result = run_idempotent_crm_command(actor=actor, business=business, action=f"cash.{name}", idempotency_key=key,
            payload=data, operation=lambda: operation(actor=actor, business=business, **data))
        return Response(result.data, status=result.status_code, headers={"Cache-Control": "private, no-store"})

    def history(self, actor, business, filters):
        branch_id = filters.get("branch_id")
        register_id = filters.get("register_id")
        if branch_id is not None and not accessible_branches(actor, business).filter(pk=branch_id).exists():
            raise ValidationError({"branch_id": "Select an available branch."})
        if register_id is not None:
            selected = cash_shifts.registers_for(actor, business).filter(pk=register_id)
            if branch_id is not None:
                selected = selected.filter(branch_id=branch_id)
            if not selected.exists():
                raise ValidationError({"register_id": "Select a register available in this selection."})
        opener = None
        if opener_id := filters.get("opened_by_id"):
            if can(actor, business, Resources.TEAM, Actions.VIEW).scope != RolePermission.Scopes.BUSINESS:
                raise PermissionDenied("The shift opener filter requires access to the business team.")
            match = cash_shifts.history_openers(actor, business).filter(opened_by_id=opener_id).first()
            if match is None:
                raise ValidationError({"opened_by_id": "Select an opener from the available shift history."})
            opener = {"id": match[0], "name": match[1]}
        return cash_shifts.history_queryset(actor, business, **filters), opener

    def list(self, request):
        actor, business, filters = self.context(CashListScope)
        include_export = filters.pop("include_export")
        shifts, opener = self.history(actor, business, filters)
        branches = list(accessible_branches(actor, business).order_by("name", "pk"))
        active_branches = {branch.pk for branch in branches if branch.is_active and branch.archived_at is None}
        registers = list(cash_shifts.registers_with_availability(actor, business))
        metadata = {}
        if can(actor, business, Resources.TEAM, Actions.VIEW).scope == RolePermission.Scopes.BUSINESS:
            metadata["history_openers"] = [{"id": pk, "name": name} for pk, name in cash_shifts.history_openers(actor, business)]
        rows = None
        if include_export:
            snapshot, selected = cash_shifts.history_snapshot(business, filters, shifts, opener=opener)
            metadata["export"] = snapshot
            if snapshot["state"] == "ready":
                rows = selected[:50]
        if rows is None:
            rows = [cash_shifts.shift_data(shift) for shift in shifts[:50]]
        return Response(metadata | {
            "registers": [cash_shifts.register_data(register) for register in registers],
            "shifts": rows,
            "branches": [{"id": branch.pk, "name": branch.name} for branch in branches if branch.pk in active_branches],
            "history_branches": [{"id": branch.pk, "name": branch.name} for branch in branches],
            "available_register_ids": [register.pk for register in registers
                                       if register.branch_id in active_branches and not register.occupied],
            "can_operate": can(actor, business, Resources.PAYMENTS, Actions.CREATE).scope == "business",
            "can_manage": can(actor, business, Resources.PAYMENTS, Actions.MANAGE).scope == "business",
        }, headers={"Cache-Control": "private, no-store"})

    @action(detail=False, methods=["get"], url_path="csv")
    def download_csv(self, request):
        return self._download_history(request, CashExportScope)

    @action(detail=False, methods=["get"], url_path="export")
    def download_export(self, request):
        return self._download_history(request, CashReportExportScope)

    def _download_history(self, request, serializer):
        actor, business, filters = self.context(serializer)
        revision = filters.pop("revision")
        export_format = filters.pop("export_format", "csv")
        language = filters.pop("export_language", "ru")
        shifts, opener = self.history(actor, business, filters)
        snapshot, rows = cash_shifts.history_snapshot(business, filters, shifts, opener=opener)
        if snapshot["state"] != "ready" or snapshot["revision"] != revision:
            raise cash_shifts.ShiftHistoryChanged()
        response = shift_history_export(business, filters, rows, snapshot, opener, export_format, language)
        write_audit_log(request, AuditLog.Actions.CREATE, business, business=business,
                        metadata={"kind": "export", "entity_type": "cash_shift_history", "count": len(rows),
                                  "format": export_format})
        return response

    @action(detail=False, methods=["get"], url_path="accounting-report")
    def accounting_report(self, request):
        register = "report" in request.query_params
        form = (AccountingRegisterScope if register else CashAccountingScope)(data=request.query_params)
        form.is_valid(raise_exception=True)
        filters = dict(form.validated_data)
        business = cash_shifts.cash_accounting_business(request.user, filters.pop("business"))
        revision = filters.pop("revision", None)
        export_format = filters.pop("export_format", None)
        language = filters.pop("export_language", "ru")
        report = accounting_snapshot(business, filters) if register else cash_shifts.cash_accounting_snapshot(business, filters)
        if not export_format:
            return Response(report, headers={"Cache-Control": "private, no-store"})
        if report.get("revision") != revision:
            raise cash_shifts.ShiftHistoryChanged()
        export = accounting_export if register else cash_accounting_export
        response = export(report, export_format, language)
        write_audit_log(request, AuditLog.Actions.CREATE, business, business=business,
                        metadata={"kind": "export", "entity_type": "cash_accounting_report", "format": export_format,
                                  "revision": revision, "count": report["count"], **{
                                      key: filters[key] for key in ("shift_id", "branch_id", "register_id", "report") if key in filters
                                  }})
        return response

    def retrieve(self, request, pk=None):
        actor, business, _ = self.context()
        shift = get_object_or_404(cash_shifts.shifts_for(actor, business), pk=pk)
        candidates = cash_shifts.candidate_payments(actor, business, shift).values("id", "kind", "amount", "occurred_at")
        return Response(cash_shifts.shift_data(shift) | {
            "candidate_payments": [{**row, "amount": str(row["amount"])} for row in candidates[:50]]
            if shift.state == CashShift.States.OPEN else [],
            **self.expense_page(shift, business),
            "can_post_expense": business.financial_source_mode == "manual" and
            can(actor, business, Resources.PAYMENTS, Actions.POST_EXPENSE).scope == "business",
        }, headers={"Cache-Control": "private, no-store"})

    @staticmethod
    def expense_page(shift, business, before=None):
        expenses = shift.posted_expenses.filter(business=business, branch=shift.register.branch,
                                              cash_register=shift.register)
        if before is not None:
            expenses = expenses.filter(pk__lt=before)
        page = list(expenses.order_by("-pk").values("id", "title", "amount")[:51])
        return {"posted_expenses": [{**row, "amount": str(row["amount"])} for row in page[:50]],
                "expenses_before": page[49]["id"] if len(page) > 50 else None}

    @action(detail=True, methods=["get"])
    @transaction.atomic
    def expenses(self, request, pk=None):
        actor, business, data = self.context(CashExpensePage)
        shift = get_object_or_404(cash_shifts.shifts_for(actor, business).select_for_update(of=("self",)), pk=pk)
        if shift.revision != data["revision"]:
            raise InvalidTransition("The cash shift has changed. Reload it before viewing more expenses.")
        return Response(self.expense_page(shift, business, data["before"]), headers={"Cache-Control": "private, no-store"})

    @action(detail=False, methods=["post"])
    def register(self, request):
        actor, business, data = self.context(RegisterInput, Actions.MANAGE)
        get_object_or_404(accessible_branches(actor, business, active_only=True), pk=data["branch_id"])
        return self.command(actor, business, "register", data, cash_shifts.create_register)

    def create(self, request):
        actor, business, data = self.context(OpenShiftInput, Actions.CREATE)
        get_object_or_404(cash_shifts.registers_for(actor, business), pk=data["register_id"])
        return self.command(actor, business, "open", data, cash_shifts.open_shift)

    def shift_command(self, pk, name, serializer, permission, operation):
        actor, business, data = self.context(serializer, permission)
        shift = get_object_or_404(cash_shifts.shifts_for(actor, business), pk=pk)
        return self.command(actor, business, name, data | {"shift_id": shift.pk}, operation)

    @action(detail=True, methods=["post"], url_path="link")
    def link(self, request, pk=None):
        return self.shift_command(pk, "link", CashLinkInput, Actions.CREATE, cash_shifts.link_payment)

    @action(detail=True, methods=["post"], url_path="count")
    def count(self, request, pk=None):
        return self.shift_command(pk, "count", CashCountInput, Actions.CREATE, cash_shifts.count_shift)

    @action(detail=True, methods=["post"], url_path="confirm")
    def confirm(self, request, pk=None):
        return self.shift_command(pk, "confirm", ShiftRevision, Actions.MANAGE, cash_shifts.confirm_discrepancy)
