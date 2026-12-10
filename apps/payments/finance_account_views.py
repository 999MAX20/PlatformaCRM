import csv
from io import StringIO

from django.http import HttpResponse
from rest_framework import serializers, viewsets
from rest_framework.decorators import action
from rest_framework.exceptions import PermissionDenied, ValidationError
from rest_framework.permissions import IsAuthenticated
from rest_framework.response import Response

from apps.analytics.manual_finance import can_view_manual_accruals
from apps.core.audit import write_audit_log
from apps.core.csv_safety import safe_csv_cell
from apps.core.idempotency import run_idempotent_crm_command
from apps.core.models import AuditLog

from . import cashflow_account_preview, finance_accounts
from .finance_account_models import FinanceAccount
from .period_views import PeriodScope


MAX_ID = 9223372036854775807
NO_STORE = {"Cache-Control": "private, no-store"}


class AccountFilter(PeriodScope):
    kind = serializers.ChoiceField(choices=("cash", *FinanceAccount.Kinds.values), required=False)
    branch = serializers.IntegerField(min_value=1, max_value=MAX_ID, required=False)


class AccountDirectoryScope(AccountFilter):
    include_export = serializers.BooleanField(default=False)
    cursor_type = serializers.ChoiceField(choices=("cash", "account"), required=False)
    after = serializers.IntegerField(min_value=1, max_value=MAX_ID, required=False)

    def validate(self, data):
        cursor_type, after = data.pop("cursor_type", None), data.pop("after", None)
        if (cursor_type is None) != (after is None):
            raise ValidationError({"after": "Specify both pagination fields."})
        if cursor_type is not None:
            data["cursor"] = (cursor_type, after)
        return data


class AccountExportScope(AccountFilter):
    revision = serializers.RegexField(r"^[0-9a-f]{64}$")


class AccountCreateScope(PeriodScope):
    name = serializers.CharField(max_length=120)
    kind = serializers.ChoiceField(FinanceAccount.Kinds.values)
    branch = serializers.IntegerField(min_value=1, max_value=MAX_ID, required=False, allow_null=True)


class CashflowPreviewOptions(PeriodScope):
    shift = serializers.IntegerField(min_value=1, max_value=MAX_ID)
    bank = serializers.IntegerField(min_value=1, max_value=MAX_ID, required=False)


class CashflowPreviewInput(CashflowPreviewOptions):
    bank = serializers.IntegerField(min_value=1, max_value=MAX_ID)
    expense = serializers.IntegerField(min_value=1, max_value=MAX_ID)
    transfer = serializers.IntegerField(min_value=1, max_value=MAX_ID)
    bank_opening = serializers.DecimalField(max_digits=14, decimal_places=2, required=False, allow_null=True)
    bank_control = serializers.DecimalField(max_digits=14, decimal_places=2, required=False, allow_null=True)


class FinanceAccountViewSet(viewsets.GenericViewSet):
    permission_classes = [IsAuthenticated]

    def validate_scope(self, form, *, write=False):
        form.is_valid(raise_exception=True)
        data = dict(form.validated_data)
        actor = self.request.user
        return actor, finance_accounts.account_business(actor, data.pop("business"), write=write), data

    def list(self, request):
        actor, business, data = self.validate_scope(AccountDirectoryScope(data=request.query_params))
        return Response(finance_accounts.directory(actor, business, **data), headers=NO_STORE)

    @action(detail=False, methods=["get", "post"], url_path="cashflow-preview")
    def cashflow_preview(self, request):
        if request.method == "POST":
            form = CashflowPreviewInput(data=request.data)
            action = cashflow_account_preview.compare
        else:
            form = CashflowPreviewOptions(data=request.query_params)
            action = cashflow_account_preview.options
        actor, business, data = self.validate_scope(form)
        if not can_view_manual_accruals(business, actor):
            raise PermissionDenied("Network financial access is required.")
        return Response(action(actor, business, **data), headers=NO_STORE)

    @action(detail=False, methods=["get"], url_path="csv")
    def download_csv(self, request):
        actor, business, data = self.validate_scope(AccountExportScope(data=request.query_params))
        rows = finance_accounts.export_rows(actor, business, **data)
        columns = ("name", "kind", "branch_name", "currency", "balance", "balance_state")
        output = StringIO()
        writer = csv.writer(output)
        writer.writerow(columns)
        writer.writerows([safe_csv_cell(row[key]) for key in columns] for row in rows)
        response = HttpResponse(("\ufeff" + output.getvalue()).encode("utf-8"),
                                content_type="text/csv; charset=utf-8", headers=NO_STORE)
        response["Content-Disposition"] = 'attachment; filename="finance-accounts.csv"'
        write_audit_log(request, AuditLog.Actions.CREATE, business, business=business,
                        metadata={"kind": "export", "entity_type": "finance_account_directory", "count": len(rows)})
        return response

    def create(self, request):
        actor, business, data = self.validate_scope(AccountCreateScope(data=request.data), write=True)
        key = request.headers.get("Idempotency-Key")
        if not key:
            raise ValidationError({"idempotency_key": "This header is required."})
        result = run_idempotent_crm_command(actor=actor, business=business, action="finance_account.create",
            idempotency_key=key, payload=data, operation=lambda: finance_accounts.create_account(actor, business, **data))
        return Response(result.data, status=result.status_code, headers=NO_STORE)
