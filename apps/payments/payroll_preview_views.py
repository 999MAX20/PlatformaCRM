from decimal import Decimal

from rest_framework import serializers
from rest_framework.decorators import api_view, permission_classes
from rest_framework.exceptions import ValidationError
from rest_framework.permissions import IsAuthenticated
from rest_framework.response import Response

from .payroll_preview import payroll_example
from .payroll_terms import employee_terms_member, fixed_terms_available, fixed_terms_on, payroll_terms_business
from .payroll_terms_models import PayrollFixedTermsDraft
from .payroll_terms_views import PayrollFixedTermsUnavailable
from .period_views import PeriodScope


class PayrollExampleTerms(serializers.Serializer):
    member = serializers.IntegerField(min_value=1, max_value=9223372036854775807)
    as_of = serializers.DateField()


class PayrollExampleInput(PeriodScope):
    fixed_basis = serializers.ChoiceField(PayrollFixedTermsDraft.Bases.values, required=False)
    terms = PayrollExampleTerms(required=False)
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
        if "terms" in data:
            if "fixed_basis" in data or "fixed_earned" in data:
                raise ValidationError({"terms": "Remove the manual salary fields when using a saved draft."})
        elif "fixed_basis" not in data:
            raise ValidationError({"fixed_basis": "Select a salary basis."})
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
    source = {}
    if selection := data.pop("terms", None):
        member = employee_terms_member(business, selection["member"])
        if not fixed_terms_available():
            raise PayrollFixedTermsUnavailable()
        draft = fixed_terms_on(business, member, selection["as_of"])
        source = {"as_of": selection["as_of"].isoformat(), "fixed_terms": None}
        data["fixed_basis"] = draft.basis if draft is not None else None
        if draft is not None:
            data["fixed_earned"] = draft.fixed_amount
            source["fixed_terms"] = {"revision": draft.revision, "basis": draft.basis,
                                     "effective_on": draft.effective_on.isoformat(), "amount": format(draft.fixed_amount, ".2f")}
    result = {key: format(value, ".2f") if value is not None else None for key, value in payroll_example(**data).items()}
    return Response({"state": "example", "currency": business.currency, **result, **source},
                    headers={"Cache-Control": "private, no-store"})
