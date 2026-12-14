from django.http import HttpResponse
from rest_framework import serializers, viewsets
from rest_framework.decorators import action
from rest_framework.permissions import IsAuthenticated
from rest_framework.response import Response

from .record_services import open_dental_record
from .record_registry import read_record_registry
from .form_057 import form_057_options, preview_057_visits
from .form_057_catalog import read_catalog_category, save_catalog_category, suggest_catalog_category
from .form_057_categories import FILLING_GRAPHS
from .form_057_versions import list_form_057_drafts, read_form_057_draft_pdf, save_form_057_draft
from .serializers import StrictSerializer


class RecordOpenSerializer(StrictSerializer):
    business_id = serializers.IntegerField(min_value=1)
    patient_id = serializers.IntegerField(min_value=1)
    number = serializers.CharField(max_length=64, required=False)
    expected_patient_revision = serializers.IntegerField(min_value=1)
    appointment_id = serializers.IntegerField(min_value=1, required=False)
    participation_id = serializers.IntegerField(min_value=1, required=False)


class RecordRegistrySerializer(StrictSerializer):
    business_id = serializers.IntegerField(min_value=1)
    record_id = serializers.IntegerField(min_value=1, required=False)
    query = serializers.CharField(max_length=128, allow_blank=True, required=False)
    state = serializers.ChoiceField(choices=("active", "archived"), required=False)
    date_from = serializers.DateField(required=False)
    date_to = serializers.DateField(required=False)
    offset = serializers.IntegerField(min_value=0, default=0)
    limit = serializers.IntegerField(min_value=1, max_value=50, default=20)

    def validate(self, data):
        if data.get("date_from") and data.get("date_to") and data["date_from"] > data["date_to"]:
            raise serializers.ValidationError({"date_to": "End date precedes start date."})
        return data


class Form057OptionsSerializer(StrictSerializer):
    business_id = serializers.IntegerField(min_value=1)
    branch_id = serializers.IntegerField(min_value=1, required=False)


class Form057PreviewSerializer(Form057OptionsSerializer):
    doctor_id = serializers.IntegerField(min_value=1, required=False)
    date_from = serializers.DateField()
    date_to = serializers.DateField()

    def validate(self, data):
        span = (data["date_to"] - data["date_from"]).days
        if not 0 <= span < 31:
            raise serializers.ValidationError({"date_to": "Select a period of up to 31 days."})
        return data


class Form057SaveSerializer(Form057PreviewSerializer):
    snapshot = serializers.RegexField(r"\A[0-9a-f]{64}\Z", trim_whitespace=False)


class Form057DraftListSerializer(StrictSerializer):
    business_id = serializers.IntegerField(min_value=1)
    before = serializers.IntegerField(min_value=1, required=False)


class Form057DraftPdfSerializer(StrictSerializer):
    business_id = serializers.IntegerField(min_value=1)
    draft_id = serializers.IntegerField(min_value=1)


class Form057CatalogSerializer(StrictSerializer):
    business_id = serializers.IntegerField(min_value=1)
    service_id = serializers.IntegerField(min_value=1)
    indication = serializers.ChoiceField(choices=tuple(FILLING_GRAPHS), allow_null=True, required=False)
    expected_version_id = serializers.IntegerField(min_value=1, allow_null=True, required=False)
    appointment_id = serializers.IntegerField(min_value=1, required=False)

    def validate(self, data):
        if ("indication" in data) != ("expected_version_id" in data):
            raise serializers.ValidationError({"indication": "Provide a category and the version being edited."})
        if "appointment_id" in data and "indication" in data:
            raise serializers.ValidationError({"appointment_id": "Use the catalogue editor to change a category."})
        return data


class MedicalRecordViewSet(viewsets.GenericViewSet):
    permission_classes = [IsAuthenticated]
    serializer_class = RecordOpenSerializer
    http_method_names = ["post", "options"]

    def finalize_response(self, request, response, *args, **kwargs):
        response = super().finalize_response(request, response, *args, **kwargs)
        response["Cache-Control"] = "no-store, private"
        response["Pragma"] = "no-cache"
        return response

    def create(self, request):
        serializer = self.get_serializer(data=request.data)
        serializer.is_valid(raise_exception=True)
        record, replayed = open_dental_record(actor=request.user, **serializer.validated_data,
            idempotency_key=request.headers.get("Idempotency-Key"))
        return Response({"id": record.pk, "patient_id": record.patient_id, "replayed": replayed},
                        status=200 if replayed else 201)

    @action(detail=False, methods=["post"])
    def registry(self, request):
        serializer = RecordRegistrySerializer(data=request.data)
        serializer.is_valid(raise_exception=True)
        return Response(read_record_registry(actor=request.user, **serializer.validated_data))

    @action(detail=False, methods=["post"], url_path="form-057-preview")
    def form_057_preview(self, request):
        serializer = Form057PreviewSerializer(data=request.data)
        serializer.is_valid(raise_exception=True)
        return Response(preview_057_visits(actor=request.user, **serializer.validated_data))

    @action(detail=False, methods=["post"], url_path="form-057-options")
    def form_057_options(self, request):
        serializer = Form057OptionsSerializer(data=request.data)
        serializer.is_valid(raise_exception=True)
        return Response(form_057_options(actor=request.user, **serializer.validated_data))

    @action(detail=False, methods=["post"], url_path="form-057-catalog")
    def form_057_catalog(self, request):
        serializer = Form057CatalogSerializer(data=request.data)
        serializer.is_valid(raise_exception=True)
        data = serializer.validated_data
        if "indication" in data:
            operation = save_catalog_category
        elif "appointment_id" in data:
            operation = suggest_catalog_category
        else:
            operation = read_catalog_category
        return Response(operation(actor=request.user, **data))

    @action(detail=False, methods=["post"], url_path="form-057-save")
    def form_057_save(self, request):
        serializer = Form057SaveSerializer(data=request.data)
        serializer.is_valid(raise_exception=True)
        result, replayed = save_form_057_draft(actor=request.user, **serializer.validated_data)
        return Response(result, status=200 if replayed else 201)

    @action(detail=False, methods=["post"], url_path="form-057-drafts")
    def form_057_drafts(self, request):
        serializer = Form057DraftListSerializer(data=request.data)
        serializer.is_valid(raise_exception=True)
        return Response(list_form_057_drafts(actor=request.user, **serializer.validated_data))

    @action(detail=False, methods=["post"], url_path="form-057-pdf")
    def form_057_pdf(self, request):
        serializer = Form057DraftPdfSerializer(data=request.data)
        serializer.is_valid(raise_exception=True)
        pdf = read_form_057_draft_pdf(actor=request.user, **serializer.validated_data)
        response = HttpResponse(pdf, content_type="application/pdf")
        response["Content-Disposition"] = 'inline; filename="form-057-draft.pdf"'
        response["X-Content-Type-Options"] = "nosniff"
        return response
