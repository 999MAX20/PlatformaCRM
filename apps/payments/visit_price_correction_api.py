from decimal import Decimal

from django.urls import path
from rest_framework import serializers
from rest_framework.response import Response
from rest_framework.views import APIView

from apps.core.permissions import IsTenantMember

from .serializers import VisitCalculationQuerySerializer
from .visit_calculations import correct_visit_price


class VisitPriceCorrectionSerializer(VisitCalculationQuerySerializer):
    source_version = serializers.IntegerField(min_value=1)
    expected_total = serializers.DecimalField(max_digits=14, decimal_places=2, min_value=Decimal("0.00"))
    new_total = serializers.DecimalField(max_digits=14, decimal_places=2, min_value=Decimal("0.00"))
    reason = serializers.CharField(max_length=500)


class VisitPriceCorrectionView(APIView):
    permission_classes = [IsTenantMember]

    def post(self, request):
        serializer = VisitPriceCorrectionSerializer(data=request.data)
        serializer.is_valid(raise_exception=True)
        result = correct_visit_price(actor=request.user, idempotency_key=request.headers.get("Idempotency-Key"),
                                     **serializer.validated_data)
        return Response(result.data, status=200 if result.replayed else result.status_code,
                        headers={"Cache-Control": "private, no-store"})


urlpatterns = [path("visit-price-correction/", VisitPriceCorrectionView.as_view(), name="visit-price-correction")]
