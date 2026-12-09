"""Evaluate the plan example without publishing a rule or saving a reward."""
from decimal import Decimal, ROUND_HALF_UP

from rest_framework import serializers
from rest_framework.decorators import api_view, permission_classes
from rest_framework.permissions import IsAuthenticated
from rest_framework.response import Response

from .kpi_preview import simulation_business
from .period_views import PeriodScope


ZERO = Decimal("0.00")
HUNDRED = Decimal("100")
CONTROL_EXAMPLE = {"target": Decimal("3000000"), "actual": Decimal("2520000"),
                   "rate": Decimal("30"), "bonus": Decimal("200000")}


def estimate_target(*, target, actual, rate, bonus):
    progress = (actual * HUNDRED / target).quantize(Decimal("0.01"), rounding=ROUND_HALF_UP) if target else None
    percent_reward = actual * rate / HUNDRED
    bonus_earned = bonus if target and actual >= target else ZERO
    remaining = max(ZERO, target - actual) if target else None
    at_target = target * rate / HUNDRED + bonus if target else None
    return {
        "state": "estimate", "progress": format(progress, ".2f") if progress is not None else None,
        "remaining": format(remaining, ".2f") if remaining is not None else None,
        "percent_reward": format(percent_reward, "f"), "earned_bonus": format(bonus_earned, "f"),
        "estimated_reward": format(percent_reward + bonus_earned, "f"),
        "reward_at_target": format(at_target, "f") if at_target is not None else None,
    }


def target_control_example():
    return {
        "inputs": {name: str(value) for name, value in CONTROL_EXAMPLE.items()},
        "estimate": estimate_target(**CONTROL_EXAMPLE) | {"currency": "KZT"},
    }


class TargetInput(PeriodScope):
    target = serializers.DecimalField(max_digits=14, decimal_places=2, min_value=ZERO)
    actual = serializers.DecimalField(max_digits=14, decimal_places=2, min_value=ZERO)
    rate = serializers.DecimalField(max_digits=5, decimal_places=2, min_value=ZERO, max_value=HUNDRED)
    bonus = serializers.DecimalField(max_digits=14, decimal_places=2, min_value=ZERO)


@api_view(["POST"])
@permission_classes([IsAuthenticated])
def preview_kpi_target(request):
    form = TargetInput(data=request.data)
    form.is_valid(raise_exception=True)
    inputs = dict(form.validated_data)
    business = simulation_business(request.user, inputs.pop("business"))
    return Response(estimate_target(**inputs) | {"currency": business.currency},
                    headers={"Cache-Control": "private, no-store"})
