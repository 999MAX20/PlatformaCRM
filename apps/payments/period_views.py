from django.shortcuts import get_object_or_404
from rest_framework import serializers, viewsets
from rest_framework.decorators import action
from rest_framework.exceptions import ValidationError
from rest_framework.permissions import IsAuthenticated
from rest_framework.response import Response

from apps.businesses.access import Actions, Resources, can
from apps.businesses.models import RolePermission
from apps.core.idempotency import run_idempotent_crm_command
from apps.procurement.views import StrictSerializer

from . import financial_periods as periods
from .period_models import FinancialPeriod


class PeriodScope(StrictSerializer):
    business = serializers.IntegerField(min_value=1, max_value=9223372036854775807)


class PeriodInput(PeriodScope):
    start = serializers.DateField()
    end = serializers.DateField()


class PeriodFactsInput(PeriodScope):
    after = serializers.IntegerField(min_value=0, default=0, max_value=9223372036854775807)


class CloseInput(PeriodScope):
    revision = serializers.RegexField(r"^[0-9a-f]{64}$")
    acknowledged = serializers.BooleanField()

    def validate_acknowledged(self, value):
        if not value:
            raise serializers.ValidationError("Confirm the scope of the report before closing.")
        return value


class LateInput(PeriodScope):
    target_id = serializers.IntegerField(min_value=1, max_value=9223372036854775807)
    event_id = serializers.IntegerField(min_value=1, max_value=9223372036854775807)
    posting_date = serializers.DateField()
    reason = serializers.CharField(max_length=300)


class FinancialPeriodViewSet(viewsets.GenericViewSet):
    permission_classes = [IsAuthenticated]
    lookup_value_regex = "[0-9]+"

    def context(self, serializer=PeriodScope):
        reading = self.request.method == "GET"
        form = serializer(data=self.request.query_params if reading else self.request.data)
        form.is_valid(raise_exception=True)
        data = dict(form.validated_data)
        actor = self.request.user
        return actor, periods.scoped_period_business(actor, data.pop("business"), manage=not reading), data

    def command(self, actor, business, name, data, operation):
        key = self.request.headers.get("Idempotency-Key")
        if not key:
            raise ValidationError({"idempotency_key": "This header is required."})
        result = run_idempotent_crm_command(actor=actor, business=business, action=f"finance_period.{name}",
            idempotency_key=key, payload=data, operation=lambda: operation(actor=actor, business=business, **data))
        return Response(result.data, status=result.status_code, headers={"Cache-Control": "private, no-store"})

    def list(self, request):
        actor, business, _ = self.context()
        rows = FinancialPeriod.objects.filter(business=business).order_by("-start", "-pk")[:100]
        return Response({
            "periods": [periods.period_data(row) for row in rows],
            "can_manage": can(actor, business, Resources.PAYMENTS, Actions.MANAGE).scope == RolePermission.Scopes.BUSINESS,
        }, headers={"Cache-Control": "private, no-store"})

    def retrieve(self, request, pk=None):
        _, business, _ = self.context()
        period = get_object_or_404(FinancialPeriod, business=business, pk=pk)
        pending = periods.pending_late_facts(period)
        return Response(periods.period_data(period) | {
            "report": periods.preview_report(period),
            "late_facts": [{"id": fact.pk, "kind": fact.kind, "amount": str(fact.amount),
                            "source_date": fact.effective_date.isoformat()} for fact in pending],
        }, headers={"Cache-Control": "private, no-store"})

    def create(self, request):
        actor, business, data = self.context(PeriodInput)
        return self.command(actor, business, "create", data, periods.create_period)

    @action(detail=True, methods=["get"], url_path="facts")
    def facts(self, request, pk=None):
        _, business, data = self.context(PeriodFactsInput)
        period = get_object_or_404(FinancialPeriod, business=business, pk=pk)
        return Response(periods.period_facts_page(period, data["after"]), headers={"Cache-Control": "private, no-store"})

    @action(detail=True, methods=["post"], url_path="close")
    def close(self, request, pk=None):
        actor, business, data = self.context(CloseInput)
        data.pop("acknowledged")
        period = get_object_or_404(FinancialPeriod, business=business, pk=pk)
        return self.command(actor, business, "close", data | {"period_id": period.pk}, periods.close_period)

    @action(detail=True, methods=["post"], url_path="post-late")
    def post_late(self, request, pk=None):
        actor, business, data = self.context(LateInput)
        period = get_object_or_404(FinancialPeriod, business=business, pk=pk)
        return self.command(actor, business, "post_late", data | {"period_id": period.pk}, periods.post_late_fact)
