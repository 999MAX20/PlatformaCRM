import csv
from datetime import date
from decimal import Decimal
from io import StringIO

from django.db import connection, transaction
from django.http import HttpResponse
from django.shortcuts import get_object_or_404
from rest_framework import serializers, viewsets
from rest_framework.decorators import action
from rest_framework.exceptions import APIException, PermissionDenied, ValidationError
from rest_framework.permissions import IsAuthenticated
from rest_framework.response import Response

from apps.analytics.manual_finance import can_view_manual_accruals
from apps.branches.access import assert_all_branch_access
from apps.businesses.access import Actions, Resources, can
from apps.businesses.capabilities import resource_is_enabled
from apps.businesses.models import Business, RolePermission
from apps.core.audit import write_audit_log
from apps.core.csv_safety import safe_csv_cell
from apps.core.idempotency import run_idempotent_crm_command
from apps.core.models import AuditLog

from . import account_exports, accounts, company_accounts, programs, receipt_preview
from .models import CompanyBonusAccount, CustomerBonusAccount, LoyaltyProgram, LoyaltyProgramDraft, LoyaltyProgramDraftExpiry


NO_STORE = {"Cache-Control": "private, no-store"}
MAX_ID = 9223372036854775807
MAX_REVISION = 2147483647


def _may_view_customers(actor, business):
    return resource_is_enabled(business, Resources.CLIENTS) and (
        can(actor, business, Resources.CLIENTS, Actions.VIEW).scope == RolePermission.Scopes.BUSINESS
    )


class BusinessInput(serializers.Serializer):
    business = serializers.IntegerField(min_value=1, max_value=MAX_ID)


class ProgramFilters(BusinessInput):
    audience = serializers.ChoiceField(LoyaltyProgram.Audiences.choices, required=False)
    start = serializers.DateField(required=False)
    end = serializers.DateField(required=False)

    def validate(self, data):
        start, end = data.get("start"), data.get("end")
        if start is not None and end is not None and end < start:
            raise ValidationError({"end": "Select an end date on or after the start date."})
        return data


class ListInput(ProgramFilters):
    before = serializers.IntegerField(min_value=1, max_value=MAX_ID, required=False)
    include_export = serializers.BooleanField(default=False)


class ExportInput(ProgramFilters):
    revision = serializers.RegexField(r"^[0-9a-f]{64}$")


class DraftsChanged(APIException):
    status_code = 409
    default_detail = "Refresh the program drafts before downloading."


class AccountSetupRequired(APIException):
    status_code = 503
    default_detail = "Bonus accounts require storage setup."


class AccountsChanged(APIException):
    status_code = 409
    default_detail = "Refresh the bonus accounts before downloading."


class HistoryInput(BusinessInput):
    before = serializers.IntegerField(min_value=1, max_value=MAX_REVISION, required=False)


class AccountFilters(BusinessInput):
    client_id = serializers.IntegerField(min_value=1, max_value=MAX_ID, required=False)


class AccountListInput(AccountFilters):
    before = serializers.IntegerField(min_value=1, max_value=MAX_ID, required=False)
    include_export = serializers.BooleanField(default=False)


class AccountExportInput(AccountFilters):
    revision = serializers.RegexField(r"^[0-9a-f]{64}$")


class AccountPrepareInput(BusinessInput):
    client_id = serializers.IntegerField(min_value=1, max_value=MAX_ID)
    expected_revision = serializers.IntegerField(min_value=1, max_value=MAX_REVISION)


class CompanyAccountFilters(BusinessInput):
    beneficiary_id = serializers.IntegerField(min_value=1, max_value=MAX_ID, required=False)


class CompanyAccountListInput(CompanyAccountFilters):
    before = serializers.IntegerField(min_value=1, max_value=MAX_ID, required=False)
    include_export = serializers.BooleanField(default=False)


class CompanyAccountExportInput(CompanyAccountFilters):
    revision = serializers.RegexField(r"^[0-9a-f]{64}$")


class CompanyAccountPrepareInput(BusinessInput):
    beneficiary_id = serializers.IntegerField(min_value=1, max_value=MAX_ID)
    expected_revision = serializers.IntegerField(min_value=1, max_value=MAX_REVISION)


class AccountReceiptInput(BusinessInput):
    account = serializers.IntegerField(min_value=1, max_value=MAX_ID)
    fact_id = serializers.IntegerField(min_value=1, max_value=MAX_ID, required=False)
    before = serializers.IntegerField(min_value=1, max_value=MAX_ID, required=False)


class DraftExpiryInput(serializers.Serializer):
    mode = serializers.ChoiceField(LoyaltyProgramDraftExpiry.Modes.choices)
    days = serializers.IntegerField(min_value=1, max_value=(date.max - date.min).days, allow_null=True, default=None)

    def validate(self, data):
        if (data["mode"] == LoyaltyProgramDraftExpiry.Modes.DAYS) != (data["days"] is not None):
            raise ValidationError({"days": "Specify days only for a duration-based expiry."})
        return data


class TermsInput(serializers.Serializer):
    name = serializers.CharField(max_length=120)
    method = serializers.ChoiceField(LoyaltyProgramDraft.Methods.choices)
    value = serializers.DecimalField(max_digits=14, decimal_places=2, min_value=Decimal("0.01"))
    starts_on = serializers.DateField(required=False, allow_null=True)
    ends_on = serializers.DateField(required=False, allow_null=True)
    budget_points = serializers.DecimalField(max_digits=14, decimal_places=2, min_value=Decimal("0.01"),
                                             required=False, allow_null=True)
    evidence = serializers.CharField(max_length=300)
    expiry = DraftExpiryInput(required=False, allow_null=True)

    def validate(self, data):
        start, end = data.get("starts_on"), data.get("ends_on")
        if start and end and end < start:
            raise ValidationError({"ends_on": "Choose an end date on or after the start date."})
        if data["method"] == LoyaltyProgramDraft.Methods.PERCENT and data["value"] > 100:
            raise ValidationError({"value": "Percentage must be between 0.01 and 100."})
        return data


class ProgramInput(BusinessInput):
    audience = serializers.ChoiceField(LoyaltyProgram.Audiences.choices)
    terms = TermsInput()


class UpdateInput(BusinessInput):
    expected_revision = serializers.IntegerField(min_value=1, max_value=MAX_REVISION - 1)
    terms = TermsInput()


class EstimateInput(BusinessInput):
    revision = serializers.IntegerField(min_value=1, max_value=MAX_REVISION)
    amount = serializers.DecimalField(max_digits=14, decimal_places=2, min_value=Decimal("0.01"))
    day = serializers.DateField()


class LoyaltyProgramViewSet(viewsets.GenericViewSet):
    permission_classes = [IsAuthenticated]
    lookup_value_regex = r"[1-9][0-9]{0,18}"

    def setup_request(self, serializer, *, write=False):
        request = self.request
        form = serializer(data=request.query_params if request.method == "GET" else request.data)
        form.is_valid(raise_exception=True)
        payload = dict(form.validated_data)
        business = Business.objects.filter(pk=payload.pop("business")).first()
        if business is None:
            raise PermissionDenied("Business settings access is required.")
        actor = request.user
        scope = RolePermission.Scopes.BUSINESS
        can_write = can(actor, business, Resources.SETTINGS, Actions.UPDATE).scope == scope
        if can(actor, business, Resources.SETTINGS, Actions.VIEW).scope != scope or (write and not can_write):
            raise PermissionDenied("Business settings access is required.")
        assert_all_branch_access(actor, business)
        return actor, business, payload, can_write

    def command(self, actor, business, name, payload, operation):
        key = self.request.headers.get("Idempotency-Key")
        if not key:
            raise ValidationError({"idempotency_key": "This header is required."})
        result = run_idempotent_crm_command(actor=actor, business=business, action=f"loyalty_program.{name}",
            idempotency_key=key, payload=payload, operation=lambda: operation(actor, business, **payload))
        return Response(result.data, status=result.status_code, headers=NO_STORE)

    def list(self, request):
        actor, business, data, can_write = self.setup_request(ListInput)
        include_export = data.pop("include_export")
        before = data.pop("before", None)
        metadata = {}
        if include_export:
            snapshot, rows = programs.export_snapshot(business, **data)
            metadata["export"] = snapshot
            if snapshot["state"] == "ready" and before is not None:
                rows = [row for row in rows if row["id"] < before]
        if not include_export or metadata["export"]["state"] == "too_many":
            latest = programs.latest_drafts(business, before=before, **data)
            rows = [programs.draft_data(row) for row in latest[:51]]
        return Response(metadata | {"items": rows[:50],
                         "next": rows[49]["id"] if len(rows) > 50 else None,
                         "can_edit": can_write, "can_open_customer_accounts": _may_view_customers(actor, business),
                         "can_open_company_accounts": business.owner_id == actor.pk,
                         "can_configure_expiry": programs.expiry_available(),
                         "currency": business.currency}, headers=NO_STORE)

    @action(detail=False, methods=["get"], url_path="csv")
    def download_csv(self, request):
        _, business, data, _ = self.setup_request(ExportInput)
        revision = data.pop("revision")
        snapshot, rows = programs.export_snapshot(business, **data)
        if snapshot.get("revision") != revision:
            raise DraftsChanged()
        columns = ("name", "audience", "state", "revision", "method", "value", "starts_on", "ends_on", "budget_points")
        output = StringIO()
        writer = csv.writer(output)
        writer.writerow((*columns, "expiry_mode", "expiry_days"))
        for row in rows:
            expiry = row.get("expiry", {})
            writer.writerow([*[safe_csv_cell(row[column]) for column in columns], expiry.get("mode"), expiry.get("days")])
        response = HttpResponse(("\ufeff" + output.getvalue()).encode("utf-8"), content_type="text/csv; charset=utf-8", headers=NO_STORE)
        response["Content-Disposition"] = 'attachment; filename="loyalty-program-drafts.csv"'
        write_audit_log(request, AuditLog.Actions.CREATE, business, business=business,
                        metadata={"kind": "export", "entity_type": "loyalty_program_drafts", "count": len(rows)})
        return response

    def create(self, request):
        actor, business, data, _ = self.setup_request(ProgramInput, write=True)
        return self.command(actor, business, "create", data, programs.create_program)

    @action(detail=True, methods=["get", "post"])
    def drafts(self, request, pk=None):
        program_id = serializers.IntegerField(min_value=1, max_value=MAX_ID).run_validation(pk)
        if request.method == "POST":
            actor, business, data, _ = self.setup_request(UpdateInput, write=True)
            return self.command(actor, business, "revise", data | {"program_id": program_id}, programs.revise_program)
        _, business, data, _ = self.setup_request(HistoryInput)
        get_object_or_404(LoyaltyProgram, issuer=business, pk=program_id)
        rows = programs.owned_drafts(business).filter(program_id=program_id)
        if "before" in data:
            rows = rows.filter(revision__lt=data["before"])
        page = list(rows[:51])
        return Response({"items": [programs.draft_data(row) for row in page[:50]],
                         "next": page[49].revision if len(page) > 50 else None}, headers=NO_STORE)

    @action(detail=True, methods=["post"])
    def preview(self, request, pk=None):
        program_id = serializers.IntegerField(min_value=1, max_value=MAX_ID).run_validation(pk)
        _, business, data, _ = self.setup_request(EstimateInput)
        draft = get_object_or_404(programs.owned_drafts(business), program_id=program_id, revision=data.pop("revision"))
        return Response(programs.estimate(draft, **data), headers=NO_STORE)

    def setup_customer_accounts(self, pk, serializer, *, write=False):
        program_id = serializers.IntegerField(min_value=1, max_value=MAX_ID).run_validation(pk)
        actor, business, data, editable = self.setup_request(serializer, write=write)
        if not _may_view_customers(actor, business):
            raise PermissionDenied("Business client access is required.")
        program = accounts.customer_program(business, program_id)
        ready = CustomerBonusAccount._meta.db_table in connection.introspection.table_names()
        return actor, business, data, editable, program, ready

    @action(detail=True, methods=["get", "post"], url_path="customer-accounts")
    def customer_accounts(self, request, pk=None):
        writing = request.method == "POST"
        actor, business, data, editable, program, ready = self.setup_customer_accounts(
            pk, AccountPrepareInput if writing else AccountListInput, write=writing,
        )
        if not ready:
            if writing:
                raise AccountSetupRequired()
            return Response({"state": "setup_required", "items": [], "next": None, "can_edit": False}, headers=NO_STORE)
        if writing:
            accounts.available_client(business, data["client_id"])
            return self.command(actor, business, "prepare_customer_account", data | {"program_id": program.pk},
                                accounts.prepare_customer_account)
        client_id = data.get("client_id")
        before = data.get("before")
        selection = accounts.customer_account_selection(program, client_id=client_id)
        result = {"state": "ready", "can_edit": editable,
                  "can_preview_receipts": can_view_manual_accruals(business, actor)}
        if data["include_export"]:
            snapshot, rows = account_exports.account_snapshot(program, selection, client_id=client_id)
            result["export"] = snapshot
            if snapshot["state"] == "ready":
                if before is not None:
                    rows = [row for row in rows if row["id"] < before]
                return Response(result | accounts.account_page(program, rows), headers=NO_STORE)
        return Response(result | accounts.account_page(
            program, accounts.customer_account_rows(selection, before=before),
        ), headers=NO_STORE)

    @action(detail=True, methods=["get"], url_path="customer-receipt-preview")
    def customer_receipt_preview(self, request, pk=None):
        actor, business, data, _, program, ready = self.setup_customer_accounts(pk, AccountReceiptInput)
        if not can_view_manual_accruals(business, actor):
            raise PermissionDenied("Network finance access is required.")
        if not ready:
            raise AccountSetupRequired()
        account = get_object_or_404(accounts.customer_account_selection(program), pk=data.pop("account"))
        return Response(receipt_preview.preview_receipts(business, account, **data), headers=NO_STORE)

    @action(detail=True, methods=["get"], url_path="customer-accounts-csv")
    def download_customer_accounts(self, request, pk=None):
        _, business, data, _, program, ready = self.setup_customer_accounts(pk, AccountExportInput)
        if not ready:
            raise AccountSetupRequired()
        client_id = data.get("client_id")
        selection = accounts.customer_account_selection(program, client_id=client_id)
        snapshot, rows = account_exports.account_snapshot(program, selection, client_id=client_id)
        if snapshot.get("revision") != data["revision"]:
            raise AccountsChanged()
        response = account_exports.account_csv(program, rows)
        write_audit_log(request, AuditLog.Actions.CREATE, program, business=business,
                        metadata={"kind": "export", "entity_type": "loyalty_customer_accounts", "count": len(rows)})
        return response

    def setup_company_accounts(self, pk, serializer, *, write=False):
        program_id = serializers.IntegerField(min_value=1, max_value=MAX_ID).run_validation(pk)
        actor, issuer, data, editable = self.setup_request(serializer, write=write)
        company_accounts.assert_company_issuer(actor, issuer)
        program = company_accounts.company_program(issuer, program_id)
        ready = CompanyBonusAccount._meta.db_table in connection.introspection.table_names()
        return actor, issuer, data, editable, program, ready

    @action(detail=True, methods=["get", "post"], url_path="company-accounts")
    def company_accounts(self, request, pk=None):
        writing = request.method == "POST"
        actor, issuer, data, editable, program, ready = self.setup_company_accounts(
            pk, CompanyAccountPrepareInput if writing else CompanyAccountListInput, write=writing,
        )
        if not ready:
            if writing:
                raise AccountSetupRequired()
            return Response({"state": "setup_required", "items": [], "next": None, "can_edit": False}, headers=NO_STORE)
        beneficiary_id = data.get("beneficiary_id")
        if writing:
            with transaction.atomic():
                company_accounts.lock_company_pair(actor, issuer, beneficiary_id)
                return self.command(actor, issuer, "prepare_company_account", data | {"program_id": program.pk},
                                    company_accounts.prepare_company_account)
        selection = company_accounts.company_account_selection(actor, program, beneficiary_id=beneficiary_id)
        before = data.get("before")
        result = {"state": "ready", "can_edit": editable, "can_preview_receipts": False}
        if data["include_export"]:
            snapshot, rows = account_exports.company_snapshot(program, selection, beneficiary_id=beneficiary_id)
            result["export"] = snapshot
            if snapshot["state"] == "ready":
                if before is not None:
                    rows = [row for row in rows if row["id"] < before]
                return Response(result | accounts.account_page(program, rows), headers=NO_STORE)
        if before is not None:
            selection = selection.filter(pk__lt=before)
        rows = [company_accounts.company_account_data(account) for account in selection[:51]]
        return Response(result | accounts.account_page(program, rows), headers=NO_STORE)

    @action(detail=True, methods=["get"], url_path="company-accounts-csv")
    def download_company_accounts(self, request, pk=None):
        actor, issuer, data, _, program, ready = self.setup_company_accounts(pk, CompanyAccountExportInput)
        if not ready:
            raise AccountSetupRequired()
        beneficiary_id = data.get("beneficiary_id")
        selection = company_accounts.company_account_selection(actor, program, beneficiary_id=beneficiary_id)
        snapshot, rows = account_exports.company_snapshot(program, selection, beneficiary_id=beneficiary_id)
        if snapshot.get("revision") != data["revision"]:
            raise AccountsChanged()
        response = account_exports.company_csv(program, rows)
        write_audit_log(request, AuditLog.Actions.CREATE, program, business=issuer,
                        metadata={"kind": "export", "entity_type": "loyalty_company_accounts", "count": len(rows)})
        return response
