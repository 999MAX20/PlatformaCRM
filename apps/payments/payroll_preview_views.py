from decimal import Decimal

from rest_framework import serializers
from rest_framework.decorators import api_view, permission_classes
from rest_framework.exceptions import ValidationError
from rest_framework.permissions import IsAuthenticated
from rest_framework.response import Response

from .payroll_preview import payroll_example
from .payroll_terms import payroll_terms_business
from .payroll_terms_models import PayrollFixedTermsDraft
from .period_views import PeriodScope


class PayrollExampleInput(PeriodScope):
    fixed_basis = serializers.ChoiceField(PayrollFixedTermsDraft.Bases.values)
    guarantee_mode = serializers.ChoiceField(("none", "add", "top_up"))
    fixed_earned = serializers.DecimalField(max_digits=14, decimal_places=2, min_value=Decimal("0"),
                                             allow_null=True, required=False)
    piece_earned = serializers.DecimalField(max_digits=14, decimal_places=2, min_value=Decimal("0"),
                                             allow_null=True, required=False)
    kpi_earned = serializers.DecimalField(max_digits=14, decimal_places=2, min_value=Decimal("0"),
                                           allow_null=True, required=False)
    supplements = serializers.DecimalField(max_digits=14, decimal_places=2, min_value=Decimal("0"),
                                            allow_null=True, required=False)
    reversals = serializers.DecimalField(max_digits=14, decimal_places=2, min_value=Decimal("0"),
                                          allow_null=True, required=False)
    guarantee_amount = serializers.DecimalField(max_digits=14, decimal_places=2, min_value=Decimal("0"),
                                                 allow_null=True, required=False)
    deductions = serializers.DecimalField(max_digits=14, decimal_places=2, min_value=Decimal("0"),
                                           allow_null=True, required=False)
    employer_costs = serializers.DecimalField(max_digits=14, decimal_places=2, min_value=Decimal("0"),
                                               allow_null=True, required=False)
    confirmed_paid = serializers.DecimalField(max_digits=14, decimal_places=2, allow_null=True, required=False)

    def validate(self, data):
        if data["guarantee_mode"] == "none" and data.get("guarantee_amount") is not None:
            raise ValidationError({"guarantee_amount": "Select a guarantee mode before entering its amount."})
        return data


@api_view(["POST"])
@permission_classes([IsAuthenticated])
def payroll_example_view(request):
    form = PayrollExampleInput(data=request.data)
    form.is_valid(raise_exception=True)
    data = dict(form.validated_data)
    business = payroll_terms_business(request.user, data.pop("business"))
    result = {key: format(value, ".2f") if value is not None else None for key, value in payroll_example(**data).items()}
    return Response({"state": "example", "currency": business.currency, **result},
                    headers={"Cache-Control": "private, no-store"})
