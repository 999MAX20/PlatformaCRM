import csv
from decimal import Decimal
from io import StringIO

from django.http import HttpResponse
from django.shortcuts import get_object_or_404
from rest_framework import serializers, viewsets
from rest_framework.decorators import action
from rest_framework.exceptions import APIException, ValidationError
from rest_framework.permissions import IsAuthenticated
from rest_framework.response import Response

from apps.branches.access import accessible_branches
from apps.businesses.access import Actions, Resources, can
from apps.businesses.models import RolePermission
from apps.core.audit import write_audit_log
from apps.core.csv_safety import safe_csv_cell
from apps.core.idempotency import run_idempotent_crm_command
from apps.core.models import AuditLog

from . import bank_tariffs as tariffs
from .bank_tariff_models import BankTariff, BankTariffDraft
from .period_views import PeriodScope


NO_STORE = {"Cache-Control": "private, no-store"}
MAX_ID = 9223372036854775807


class TariffHistoryScope(PeriodScope):
    before = serializers.IntegerField(min_value=1, max_value=MAX_ID, required=False)


class TariffFilter(PeriodScope):
    branch = serializers.IntegerField(min_value=1, max_value=MAX_ID, required=False)
    method = serializers.ChoiceField(BankTariff.Methods.values, required=False)
    bank = serializers.CharField(max_length=120, required=False)
    agreement = serializers.CharField(max_length=120, required=False)
    installment_months = serializers.IntegerField(min_value=1, max_value=32767, required=False)


class TariffListScope(TariffFilter):
    before = serializers.IntegerField(min_value=1, max_value=MAX_ID, required=False)
    include_export = serializers.BooleanField(default=False)


class TariffExportScope(TariffFilter):
    revision = serializers.RegexField(r"^[0-9a-f]{64}$")


class TariffListChanged(APIException):
    status_code = 409
    default_detail = "Refresh the tariff list before downloading."


class TariffIdentity(serializers.Serializer):
    bank = serializers.CharField(max_length=120)
    agreement = serializers.CharField(max_length=120)
    product = serializers.CharField(max_length=120)
    method = serializers.ChoiceField(BankTariff.Methods.values)
    installment_months = serializers.IntegerField(min_value=1, max_value=32767, allow_null=True, required=False)
    branch = serializers.IntegerField(min_value=1, max_value=MAX_ID, allow_null=True, required=False)

    def validate(self, data):
        if (data["method"] == BankTariff.Methods.INSTALLMENT) != (data.get("installment_months") is not None):
            raise ValidationError({"installment_months": "Specify the term only for installment payments."})
        return data


class TariffTerms(serializers.Serializer):
    effective_from = serializers.DateField()
    effective_to = serializers.DateField(allow_null=True, required=False)
    percent = serializers.DecimalField(max_digits=7, decimal_places=4, min_value=Decimal(0), max_value=Decimal(100))
    fixed_fee = serializers.DecimalField(max_digits=14, decimal_places=2, min_value=Decimal(0))
    minimum_fee = serializers.DecimalField(max_digits=14, decimal_places=2, min_value=Decimal(0), allow_null=True, required=False)
    maximum_fee = serializers.DecimalField(max_digits=14, decimal_places=2, min_value=Decimal(0), allow_null=True, required=False)
    rounding = serializers.ChoiceField(BankTariffDraft.Rounding.values)
    evidence = serializers.CharField(max_length=300)

    def validate(self, data):
        minimum, maximum = data.get("minimum_fee"), data.get("maximum_fee")
        if minimum is not None and maximum is not None and maximum < minimum:
            raise ValidationError({"maximum_fee": "Maximum fee must be at least the minimum fee."})
        if data.get("effective_to") and data["effective_to"] < data["effective_from"]:
            raise ValidationError({"effective_to": "Select an end date on or after the start date."})
        return data


class TariffCreate(PeriodScope):
    identity = TariffIdentity()
    terms = TariffTerms()


class TariffRevise(PeriodScope):
    expected_revision = serializers.IntegerField(min_value=1, max_value=2147483646)
    terms = TariffTerms()


class TariffEstimate(PeriodScope):
    revision = serializers.IntegerField(min_value=1, max_value=2147483647)
    gross = serializers.DecimalField(max_digits=14, decimal_places=2, min_value=Decimal("0.01"))


class BankTariffViewSet(viewsets.GenericViewSet):
    permission_classes = [IsAuthenticated]
    lookup_value_regex = r"\d+"

    def scope(self, serializer):
        reading = self.request.method == "GET"
        form = serializer(data=self.request.query_params if reading else self.request.data)
        form.is_valid(raise_exception=True)
        data = dict(form.validated_data)
        actor = self.request.user
        return actor, tariffs.tariff_business(actor, data.pop("business"), manage=not reading), data

    def command(self, actor, business, action_name, data, operation):
        key = self.request.headers.get("Idempotency-Key")
        if not key:
            raise ValidationError({"idempotency_key": "This header is required."})
        result = run_idempotent_crm_command(actor=actor, business=business, action=f"bank_tariff.{action_name}",
            idempotency_key=key, payload=data, operation=lambda: operation(actor, business, **data))
        return Response(result.data, status=result.status_code, headers=NO_STORE)

    def list(self, request):
        actor, business, data = self.scope(TariffListScope)
        tariffs.select_branch(actor, business, data.get("branch"))
        before = data.pop("before", None)
        include_export = data.pop("include_export")
        metadata = {}
        if include_export:
            snapshot, rows = tariffs.export_snapshot(business, **data)
            metadata["export"] = snapshot
            if snapshot["state"] == "ready" and before is not None:
                rows = [row for row in rows if row["id"] < before]
        if not include_export or metadata["export"]["state"] == "too_many":
            rows = [tariffs.draft_data(row) for row in tariffs.latest_tariffs(business, before=before, **data)[:51]]
        return Response(metadata | {"items": rows[:50],
            "next": rows[49]["id"] if len(rows) > 50 else None,
            "branches": list(accessible_branches(actor, business, active_only=True).order_by("name", "id").values("id", "name")),
            "can_manage": can(actor, business, Resources.PAYMENTS, Actions.MANAGE).scope == RolePermission.Scopes.BUSINESS},
            headers=NO_STORE)

    @action(detail=False, methods=["get"], url_path="csv")
    def download_csv(self, request):
        actor, business, data = self.scope(TariffExportScope)
        revision = data.pop("revision")
        tariffs.select_branch(actor, business, data.get("branch"))
        snapshot, rows = tariffs.export_snapshot(business, **data)
        if snapshot.get("revision") != revision:
            raise TariffListChanged()
        columns = ("bank", "agreement", "product", "method", "installment_months", "branch_name", "state", "revision",
                   "effective_from", "effective_to", "percent", "fixed_fee", "minimum_fee", "maximum_fee", "rounding", "evidence")
        output = StringIO()
        writer = csv.writer(output)
        writer.writerow(columns)
        writer.writerows([safe_csv_cell(row[column]) for column in columns] for row in rows)
        response = HttpResponse(("\ufeff" + output.getvalue()).encode("utf-8"), content_type="text/csv; charset=utf-8", headers=NO_STORE)
        response["Content-Disposition"] = 'attachment; filename="bank-tariff-drafts.csv"'
        write_audit_log(request, AuditLog.Actions.CREATE, business, business=business,
                        metadata={"kind": "export", "entity_type": "bank_tariff_draft", "count": len(rows)})
        return response

    def retrieve(self, request, pk=None):
        _, business, data = self.scope(TariffHistoryScope)
        get_object_or_404(BankTariff, business=business, pk=pk)
        versions = tariffs.tariff_rows(business).filter(tariff_id=pk)
        if before := data.get("before"):
            versions = versions.filter(revision__lt=before)
        rows = list(versions[:51])
        return Response({"items": [tariffs.draft_data(row) for row in rows[:50]],
                         "next": rows[49].revision if len(rows) > 50 else None}, headers=NO_STORE)

    def create(self, request):
        actor, business, data = self.scope(TariffCreate)
        return self.command(actor, business, "create", data, tariffs.create_tariff)

    @action(detail=True, methods=["post"], url_path="versions")
    def create_version(self, request, pk=None):
        actor, business, data = self.scope(TariffRevise)
        tariff = get_object_or_404(BankTariff, business=business, pk=pk)
        return self.command(actor, business, "revise", data | {"tariff_id": tariff.pk}, tariffs.revise_tariff)

    @action(detail=True, methods=["get"])
    def estimate(self, request, pk=None):
        _, business, data = self.scope(TariffEstimate)
        draft = get_object_or_404(tariffs.tariff_rows(business), tariff_id=pk, revision=data["revision"])
        return Response(tariffs.estimate_fee(draft, data["gross"]), headers=NO_STORE)
