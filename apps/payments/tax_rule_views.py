from decimal import Decimal

from rest_framework import serializers, viewsets
from rest_framework.decorators import action
from rest_framework.exceptions import PermissionDenied, ValidationError
from rest_framework.permissions import IsAuthenticated
from rest_framework.response import Response

from apps.core.idempotency import run_idempotent_crm_command
from apps.core.domain_errors import DomainAPIException

from . import tax_rules
from .financial_periods import scoped_period_business
from .period_views import PeriodScope
from .tax_rule_models import TaxRule, TaxRuleDraft


NO_STORE = {"Cache-Control": "private, no-store"}


class TaxRuleCursor(PeriodScope):
    before = serializers.IntegerField(min_value=1, max_value=9223372036854775807, required=False)


class TaxRuleList(TaxRuleCursor):
    tax_kind = serializers.ChoiceField(TaxRule.Kinds.values, required=False)


class TaxTerms(serializers.Serializer):
    applicability = serializers.ChoiceField(TaxRuleDraft.Applicability.values)
    basis = serializers.CharField(max_length=200)
    rate = serializers.DecimalField(max_digits=7, decimal_places=4, required=False, allow_null=True,
                                    min_value=Decimal("0.0001"), max_value=Decimal("100"))
    fixed_amount = serializers.DecimalField(max_digits=14, decimal_places=2, required=False, allow_null=True,
                                            min_value=Decimal("0.01"))
    vat_price = serializers.ChoiceField(TaxRuleDraft.VATPrice.values, allow_blank=True, default="")
    starts_on = serializers.DateField()
    ends_on = serializers.DateField(required=False, allow_null=True)
    evidence = serializers.CharField(max_length=300)

    def validate(self, data):
        if data.get("ends_on") is not None and data["ends_on"] < data["starts_on"]:
            raise ValidationError({"ends_on": "Choose an end date on or after the start date."})
        values = sum(data.get(field) is not None for field in ("rate", "fixed_amount"))
        if data["applicability"] == TaxRuleDraft.Applicability.TAXABLE and values != 1:
            raise ValidationError({"rate": "Enter a rate or a fixed amount."})
        if data["applicability"] != TaxRuleDraft.Applicability.TAXABLE and values:
            raise ValidationError({"applicability": "Remove calculation values for this applicability."})
        return data


class NewTaxRule(PeriodScope):
    name = serializers.CharField(max_length=120)
    tax_kind = serializers.ChoiceField(TaxRule.Kinds.values)
    terms = TaxTerms()


class ReviseTaxRule(PeriodScope):
    expected_revision = serializers.IntegerField(min_value=1, max_value=2147483646)
    terms = TaxTerms()


class VATDraftExample(PeriodScope):
    revision = serializers.IntegerField(min_value=1, max_value=2147483647)
    price = serializers.DecimalField(max_digits=14, decimal_places=2, min_value=Decimal(0))


class TaxRulesUnavailable(DomainAPIException):
    status_code = 503
    default_detail = "Tax draft storage requires setup."
    error_code = "tax_rules_setup_required"
    category = "temporary"


class TaxRulesViewSet(viewsets.GenericViewSet):
    permission_classes = [IsAuthenticated]
    lookup_value_regex = "[1-9][0-9]{0,18}"

    def scope(self, serializer):
        request = self.request
        form = serializer(data=request.query_params if request.method == "GET" else request.data)
        form.is_valid(raise_exception=True)
        data = dict(form.validated_data)
        actor = request.user
        business = scoped_period_business(actor, data.pop("business"))
        if business.currency != "KZT" or not tax_rules.has_tax_rules_role(actor, business):
            raise PermissionDenied("Tax draft access is required.")
        return actor, business, data

    def list(self, request):
        _, business, data = self.scope(TaxRuleList)
        ready = tax_rules.tax_rules_available()
        rules = tax_rules.rule_drafts(business, **data) if ready else {"items": [], "next": None}
        return Response({"state": "ready" if ready else "setup_required", "currency": business.currency,
                         "organization": business.legal_name or business.name} | rules, headers=NO_STORE)

    def retrieve(self, request, pk=None):
        _, business, data = self.scope(TaxRuleCursor)
        if not tax_rules.tax_rules_available():
            raise TaxRulesUnavailable()
        return Response(tax_rules.rule_history(business, self.rule_id(pk), **data), headers=NO_STORE)

    @staticmethod
    def rule_id(pk):
        return serializers.IntegerField(min_value=1, max_value=9223372036854775807).run_validation(pk)

    def _run(self, serializer, name, operation, **extra):
        actor, business, data = self.scope(serializer)
        if not tax_rules.tax_rules_available():
            raise TaxRulesUnavailable()
        key = self.request.headers.get("Idempotency-Key")
        if not key:
            raise ValidationError({"idempotency_key": "This header is required."})
        payload = data | extra
        result = run_idempotent_crm_command(
            actor=actor, business=business, action=f"tax_rule.{name}", idempotency_key=key, payload=payload,
            operation=lambda: operation(actor, business, **payload),
        )
        return Response(result.data, status=result.status_code, headers=NO_STORE)

    def create(self, request):
        return self._run(NewTaxRule, "create", tax_rules.create_rule)

    @action(detail=True, methods=["post"])
    def revisions(self, request, pk=None):
        return self._run(ReviseTaxRule, "revise", tax_rules.revise_rule, rule_id=self.rule_id(pk))

    @action(detail=True, methods=["post"], url_path="vat-example")
    def vat_example(self, request, pk=None):
        _, business, data = self.scope(VATDraftExample)
        if not tax_rules.tax_rules_available():
            raise TaxRulesUnavailable()
        return Response(tax_rules.vat_draft_example(business, self.rule_id(pk), **data), headers=NO_STORE)
