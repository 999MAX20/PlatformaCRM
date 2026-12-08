from rest_framework import serializers
from rest_framework.permissions import IsAuthenticated
from rest_framework.response import Response
from rest_framework.views import APIView

from apps.businesses.colleague_access import COLLEAGUE_SECTIONS
from .colleague_data import read_colleague_data


class ColleagueDataQuery(serializers.Serializer):
    business_id = serializers.IntegerField(min_value=1, max_value=2**63 - 1)
    member_id = serializers.IntegerField(min_value=1, max_value=2**63 - 1, required=False)
    section = serializers.ChoiceField(choices=COLLEAGUE_SECTIONS, required=False)
    encounter_id = serializers.IntegerField(min_value=1, max_value=2**63 - 1, required=False)
    offset = serializers.IntegerField(min_value=0, max_value=10000, required=False)

    def validate(self, attrs):
        if ("member_id" in attrs) != ("section" in attrs):
            raise serializers.ValidationError("Select a doctor and a section.")
        if "encounter_id" in attrs and attrs.get("section") != "medical_records":
            raise serializers.ValidationError("Select a medical record.")
        return attrs


class ColleagueDataView(APIView):
    permission_classes = [IsAuthenticated]

    def get(self, request):
        query = ColleagueDataQuery(data=request.query_params)
        query.is_valid(raise_exception=True)
        return Response(read_colleague_data(request.user, **query.validated_data))

    def finalize_response(self, request, response, *args, **kwargs):
        response = super().finalize_response(request, response, *args, **kwargs)
        response["Cache-Control"] = "private, no-store"
        return response
