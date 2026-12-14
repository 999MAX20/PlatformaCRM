from rest_framework import serializers, viewsets
from rest_framework.permissions import IsAuthenticated
from rest_framework.response import Response

from .serializers import StrictSerializer


class MedicalRoleScopeSerializer(StrictSerializer):
    business_id = serializers.IntegerField(min_value=1)


class ReceptionDutyReadSerializer(MedicalRoleScopeSerializer):
    branch_id = serializers.IntegerField(min_value=1, required=False)
    after_id = serializers.IntegerField(min_value=0, default=0)
    search = serializers.CharField(max_length=100, required=False, allow_blank=True)
    kind = serializers.ChoiceField(choices=("branches", "members"), default="branches")


class ReceptionDutyWriteSerializer(MedicalRoleScopeSerializer):
    branch_id = serializers.IntegerField(min_value=1)
    lead_id = serializers.IntegerField(min_value=1)
    deputy_id = serializers.IntegerField(min_value=1, allow_null=True)
    lead_available = serializers.BooleanField()
    starts_at = serializers.DateTimeField()
    ends_at = serializers.DateTimeField()
    expected_revision = serializers.IntegerField(min_value=0)
    reason = serializers.CharField(max_length=1000)


class ReceptionDutyViewSet(viewsets.GenericViewSet):
    permission_classes = [IsAuthenticated]
    serializer_class = MedicalRoleScopeSerializer

    def list(self, request):
        from .reception_duties import read_reception_duty

        serializer = ReceptionDutyReadSerializer(data=request.query_params)
        serializer.is_valid(raise_exception=True)
        return Response(read_reception_duty(actor=request.user, **serializer.validated_data))

    def create(self, request):
        from .reception_duties import save_reception_duty

        serializer = ReceptionDutyWriteSerializer(data=request.data)
        serializer.is_valid(raise_exception=True)
        return Response(save_reception_duty(actor=request.user, **serializer.validated_data,
            idempotency_key=request.headers.get("Idempotency-Key")))

    def finalize_response(self, request, response, *args, **kwargs):
        response = super().finalize_response(request, response, *args, **kwargs)
        response["Cache-Control"] = "no-store, private"
        response["Pragma"] = "no-cache"
        return response
