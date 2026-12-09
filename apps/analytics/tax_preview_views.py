from decimal import Decimal

from rest_framework import serializers
from rest_framework.decorators import api_view, permission_classes
from rest_framework.exceptions import ValidationError
from rest_framework.permissions import IsAuthenticated
from rest_framework.response import Response

from apps.payments.financial_periods import scoped_period_business
from apps.payments.period_views import PeriodScope

from .tax_preview import tax_example


class TaxExampleInput(PeriodScope):
    price_mode = serializers.ChoiceField(("included", "excluded", "not_applicable"))
    price = serializers.DecimalField(max_digits=14, decimal_places=2, min_value=Decimal("0"))
    vat_rate = serializers.DecimalField(max_digits=7, decimal_places=4, min_value=Decimal("0"),
                                        max_value=Decimal("100"), allow_null=True, required=False)
    deductible_vat = serializers.DecimalField(max_digits=14, decimal_places=2, min_value=Decimal("0"),
                                              allow_null=True, required=False)
    direct_cost = serializers.DecimalField(max_digits=14, decimal_places=2, min_value=Decimal("0"),
                                           allow_null=True, required=False)
    operating_cost = serializers.DecimalField(max_digits=14, decimal_places=2, min_value=Decimal("0"),
                                              allow_null=True, required=False)
    income_tax = serializers.DecimalField(max_digits=14, decimal_places=2, min_value=Decimal("0"),
                                          allow_null=True, required=False)

    def validate(self, data):
        if data["price_mode"] == "not_applicable" and (data.get("vat_rate") is not None or data.get("deductible_vat")):
            raise ValidationError({"price_mode": "VAT inputs require an applicable VAT mode."})
        return data


@api_view(["POST"])
@permission_classes([IsAuthenticated])
def tax_example_view(request):
    form = TaxExampleInput(data=request.data)
    form.is_valid(raise_exception=True)
    data = dict(form.validated_data)
    business = scoped_period_business(request.user, data.pop("business"))
    result = {key: format(value, ".2f") if value is not None else None for key, value in tax_example(**data).items()}
    return Response({"currency": business.currency, "state": "example", **result},
                    headers={"Cache-Control": "private, no-store"})
