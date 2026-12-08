from decimal import Decimal

from rest_framework import serializers
from rest_framework.decorators import api_view, permission_classes
from rest_framework.permissions import IsAuthenticated
from rest_framework.response import Response

from apps.procurement.views import StrictSerializer
from . import kpi_preview


class KPIBasisInput(StrictSerializer):
    business = serializers.IntegerField(min_value=1, max_value=9223372036854775807)
    basis = serializers.ChoiceField(choices=list(kpi_preview.BASES))


class KPIOptionsInput(KPIBasisInput):
    event_id = serializers.IntegerField(required=False, min_value=1, max_value=9223372036854775807)


class KPIShareInput(StrictSerializer):
    member = serializers.IntegerField(min_value=1, max_value=9223372036854775807)
    percent = serializers.DecimalField(min_value=Decimal("0.01"), max_value=Decimal("100.00"),
                                       max_digits=5, decimal_places=2)


class KPISimulationInput(KPIBasisInput):
    event_id = serializers.IntegerField(min_value=1, max_value=9223372036854775807)
    rate = serializers.DecimalField(min_value=Decimal(0), max_value=Decimal("100.00"), max_digits=5, decimal_places=2)
    shares = KPIShareInput(many=True, max_length=20)
    verified = serializers.BooleanField()


@api_view(["GET", "POST"])
@permission_classes([IsAuthenticated])
def kpi_simulation(request):
    reading = request.method == "GET"
    form = KPIOptionsInput(data=request.query_params) if reading else KPISimulationInput(data=request.data)
    form.is_valid(raise_exception=True)
    data = dict(form.validated_data)
    business = kpi_preview.simulation_business(request.user, data.pop("business"))
    if reading and "event_id" in data:
        result = {"staff": kpi_preview.staff_options(business, **data)}
    elif reading:
        result = {"facts": kpi_preview.fact_options(business, **data)}
    else:
        result = kpi_preview.calculate_preview(business, **data)
    return Response(result, headers={"Cache-Control": "private, no-store"})
