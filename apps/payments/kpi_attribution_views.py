from rest_framework import serializers
from rest_framework.decorators import api_view, permission_classes
from rest_framework.exceptions import ValidationError
from rest_framework.permissions import IsAuthenticated
from rest_framework.response import Response

from apps.core.idempotency import run_idempotent_crm_command

from .kpi_attribution import attribution_history, record_attribution
from .kpi_preview import simulation_business
from .kpi_views import KPIBasisInput, KPIShareInput


NO_STORE = {"Cache-Control": "private, no-store"}


class AttributionScope(KPIBasisInput):
    event_id = serializers.IntegerField(min_value=1, max_value=9223372036854775807)


class AttributionHistory(AttributionScope):
    before = serializers.IntegerField(min_value=1, max_value=2147483647, required=False)


class AttributionInput(AttributionScope):
    expected_revision = serializers.IntegerField(min_value=0, max_value=2147483646)
    shares = KPIShareInput(many=True, max_length=20)
    verified = serializers.BooleanField()
    evidence = serializers.CharField(max_length=300)


@api_view(["GET", "POST"])
@permission_classes([IsAuthenticated])
def kpi_attribution_view(request):
    reading = request.method == "GET"
    form = AttributionHistory(data=request.query_params) if reading else AttributionInput(data=request.data)
    form.is_valid(raise_exception=True)
    data = dict(form.validated_data)
    business = simulation_business(request.user, data.pop("business"))
    if reading:
        return Response(attribution_history(business, **data), headers=NO_STORE)
    key = request.headers.get("Idempotency-Key")
    if not key:
        raise ValidationError({"idempotency_key": "This header is required."})
    result = run_idempotent_crm_command(actor=request.user, business=business, action="kpi_attribution.record",
        idempotency_key=key, payload=data, operation=lambda: record_attribution(request.user, business, **data))
    return Response(result.data, status=result.status_code, headers=NO_STORE)
