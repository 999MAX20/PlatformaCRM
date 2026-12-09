from decimal import Decimal

from django.shortcuts import get_object_or_404
from rest_framework import serializers, viewsets
from rest_framework.decorators import action
from rest_framework.exceptions import ValidationError
from rest_framework.permissions import IsAuthenticated
from rest_framework.response import Response

from apps.core.idempotency import run_idempotent_crm_command
from . import kpi_rules
from .kpi_preview import simulation_business
from .kpi_rule_models import KPIRewardRule, KPIRewardRuleDraft
from .period_views import PeriodScope


class DraftList(PeriodScope):
    before = serializers.IntegerField(min_value=1, max_value=9223372036854775807, required=False)


class DraftOverlapInput(PeriodScope):
    version = serializers.IntegerField(min_value=1, max_value=2147483647)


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
        _, business, data = self.scope(DraftList)
        return Response(kpi_rules.list_latest_drafts(business, **data), headers={"Cache-Control": "private, no-store"})

    def retrieve(self, request, pk=None):
        _, business, data = self.scope(DraftList)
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

    def create(self, request):
        actor, business, data = self.scope(NewDraft)
        return self.command(actor, business, "create", data, kpi_rules.create_rule)

    @action(detail=True, methods=["post"], url_path="versions")
    def create_version(self, request, pk=None):
        actor, business, data = self.scope(ReviseDraft)
        rule = get_object_or_404(KPIRewardRule, business=business, pk=pk)
        return self.command(actor, business, "revise", data | {"rule_id": rule.pk}, kpi_rules.revise_rule)
