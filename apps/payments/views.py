from decimal import Decimal

from django.http import HttpResponse
from django.shortcuts import get_object_or_404
from rest_framework import serializers
from rest_framework.decorators import action
from rest_framework.exceptions import ValidationError
from rest_framework.pagination import PageNumberPagination
from rest_framework.response import Response
from rest_framework.viewsets import GenericViewSet

from apps.core.audit import write_audit_log
from apps.core.models import AuditLog
from apps.core.permissions import IsTenantMember
from .mixed_receipts import record_mixed_receipt
from .models import Payment
from .payment_documents import read_payment_document
from .received_overpayments import keep_received_remainder, record_confirmed_receipts
from .selectors import appointment_payments, filter_payments, payment_business, payment_options, payment_queryset, payment_totals
from .serializers import MixedReceiptSerializer, PaymentOptionQuerySerializer, PaymentQuerySerializer, PaymentSerializer, PaymentWriteSerializer
from .serializers import VisitCalculationConfirmSerializer, VisitCalculationQuerySerializer
from .serializers import PatientReconciliationQuerySerializer, PreliminaryReceiptQuerySerializer
from .services import record_payment
from .standalone_advances import advance_options, change_advance
from .visit_calculations import confirm_visit_calculation, read_visit_calculation, visit_debt


class PaymentPagination(PageNumberPagination):
    page_size = 20
    page_size_query_param = "page_size"
    max_page_size = 100


class StandaloneAdvanceInput(VisitCalculationQuerySerializer):
    allocation = serializers.IntegerField(min_value=1, required=False)
    receipt = serializers.IntegerField(min_value=1, required=False)
    amount = serializers.DecimalField(max_digits=14, decimal_places=2, min_value=Decimal("0.01"), required=False)
    expected_debt = serializers.DecimalField(max_digits=14, decimal_places=2, min_value=Decimal(0), required=False)
    expected_available = serializers.DecimalField(max_digits=14, decimal_places=2, min_value=Decimal(0), required=False)
    basis = serializers.CharField(max_length=500)

    def validate(self, data):
        fields = {"receipt", "amount", "expected_debt", "expected_available"}
        if ("allocation" in data and fields & data.keys()) or ("allocation" not in data and fields - data.keys()):
            raise ValidationError("Provide either an allocation to reverse or an advance and both balances.")
        return data


class ReceivedTenderInput(serializers.Serializer):
    amount = serializers.DecimalField(max_digits=14, decimal_places=2, min_value=Decimal("0.01"))
    method = serializers.ChoiceField(choices=Payment.Methods.choices)
    reference = serializers.CharField(max_length=250)


class ReceivedPaymentInput(VisitCalculationQuerySerializer):
    submission_id = serializers.UUIDField()
    occurred_at = serializers.DateTimeField()
    confirmed_received = serializers.BooleanField()
    payments = ReceivedTenderInput(many=True, min_length=1, max_length=4)

    def validate_confirmed_received(self, value):
        if not value:
            raise ValidationError("Confirm that the amounts were already received.")
        return value


class RemainderConsentInput(serializers.Serializer):
    business = serializers.IntegerField(min_value=1)
    basis = serializers.CharField(max_length=500)


class PaymentViewSet(GenericViewSet):
    lookup_value_regex = r"\d+"
    permission_classes = [IsTenantMember]
    serializer_class = PaymentSerializer
    pagination_class = PaymentPagination

    def get_queryset(self):
        business = payment_business(self.request.user, self.request.query_params.get("business"))
        return payment_queryset(self.request.user, business)

    def list(self, request):
        filters = PaymentQuerySerializer(data=request.query_params)
        filters.is_valid(raise_exception=True)
        business = payment_business(request.user, request.query_params.get("business"))
        queryset = filter_payments(payment_queryset(request.user, business), filters.validated_data, business)
        appointment_id = filters.validated_data.get("appointment")
        if appointment_id:
            queryset = appointment_payments(queryset, request.user, business, appointment_id)
        response = self.get_paginated_response(self.get_serializer(self.paginate_queryset(queryset), many=True).data)
        if appointment_id:
            response.data["totals"] = [{"currency": row["currency"], "received": str(row["received"]),
                                        "refunded": str(row["refunded"])} for row in payment_totals(queryset)]
        return response

    def retrieve(self, request, pk=None):
        return Response(self.get_serializer(get_object_or_404(self.get_queryset(), pk=pk)).data)

    @action(detail=False, methods=["get"], url_path="preliminary-receipt")
    def preliminary_receipt(self, request):
        from .booking_printable_pdf import render_preliminary_receipt
        from .booking_printables import read_preliminary_receipt

        serializer = PreliminaryReceiptQuerySerializer(data=request.query_params)
        serializer.is_valid(raise_exception=True)
        fields = serializer.validated_data
        business = payment_business(request.user, fields["business_id"])
        visit, data = read_preliminary_receipt(request.user, business, fields["appointment_id"])
        content = render_preliminary_receipt(data, fields["language"])
        write_audit_log(request, AuditLog.Actions.DOWNLOAD, visit, business,
                        {"kind": "file_download", "document_type": "preliminary_receipt"})
        return self._printable_response(content, f"preliminary-receipt-{visit.pk}.pdf")

    @action(detail=False, methods=["get"], url_path="patient-reconciliation")
    def patient_reconciliation(self, request):
        from .booking_printable_pdf import render_patient_reconciliation
        from .booking_printables import read_patient_reconciliation

        serializer = PatientReconciliationQuerySerializer(data=request.query_params)
        serializer.is_valid(raise_exception=True)
        fields = serializer.validated_data
        business = payment_business(request.user, fields["business_id"])
        client, data = read_patient_reconciliation(request.user, business, fields["client_id"], fields["start"], fields["end"])
        content = render_patient_reconciliation(business, client, data, fields["language"])
        write_audit_log(request, AuditLog.Actions.DOWNLOAD, client, business,
                        {"kind": "file_download", "document_type": "patient_reconciliation",
                         "start": fields["start"].isoformat(), "end": fields["end"].isoformat()})
        return self._printable_response(content, f"patient-reconciliation-{client.pk}.pdf")

    @staticmethod
    def _printable_response(content, filename):
        return HttpResponse(content, content_type="application/pdf", headers={
            "Cache-Control": "private, no-store", "Content-Disposition": f'attachment; filename="{filename}"',
        })

    @action(detail=True, methods=["get"], url_path="document")
    def document(self, request, pk=None):
        from .payment_document_pdf import LABELS, LAYOUTS, render_payment_document

        business = payment_business(request.user, request.query_params.get("business"))
        language = request.query_params.get("language", "ru")
        if language not in LABELS:
            raise ValidationError({"language": "Unsupported document language."})
        layout = request.query_params.get("layout", "standard")
        if layout not in LAYOUTS:
            raise ValidationError({"layout": "Unsupported payment document layout."})
        payment, details = read_payment_document(request.user, business, pk)
        content = render_payment_document(payment, details, language, layout)
        write_audit_log(request, AuditLog.Actions.DOWNLOAD, payment, business,
                        {"kind": "file_download", "document_type": "payment_statement", "layout": layout})
        return self._printable_response(content, f"payment-{payment.pk}.pdf")

    def create(self, request):
        serializer = PaymentWriteSerializer(data=request.data)
        serializer.is_valid(raise_exception=True)
        payment, replayed = record_payment(actor=request.user, data=serializer.validated_data)
        return Response(self.get_serializer(payment).data, status=200 if replayed else 201)

    @action(detail=False, methods=["post"], url_path="mixed-receipt")
    def mixed_receipt(self, request):
        serializer = MixedReceiptSerializer(data=request.data)
        serializer.is_valid(raise_exception=True)
        result = record_mixed_receipt(actor=request.user, data=serializer.validated_data)
        return Response(result.data, status=200 if result.replayed else 201,
                        headers={"Cache-Control": "no-store, private"})

    @action(detail=False, methods=["get", "post"], url_path="visit-calculation")
    def visit_calculation(self, request):
        if request.method == "POST":
            serializer = VisitCalculationConfirmSerializer(data=request.data)
            command = confirm_visit_calculation
        else:
            serializer = VisitCalculationQuerySerializer(data=request.query_params)
            command = read_visit_calculation
        serializer.is_valid(raise_exception=True)
        return Response(command(actor=request.user, **serializer.validated_data),
                        headers={"Cache-Control": "no-store, private"})

    @action(detail=False, methods=["get"], url_path="link-options")
    def link_options(self, request):
        business = payment_business(request.user, request.query_params.get("business"))
        serializer = PaymentOptionQuerySerializer(data=request.query_params)
        serializer.is_valid(raise_exception=True)
        params = serializer.validated_data
        queryset = payment_options(request.user, business, kind=params["kind"],
                                   client_id=params.get("client"), query=params.get("q", ""),
                                   completed_only=params["completed_only"])
        page = self.paginate_queryset(queryset)
        items = []
        for obj in page:
            if params["kind"] == "client":
                label = obj.full_name
            elif params["kind"] == "deal":
                label = obj.title
            else:
                label = obj.service.name if obj.service_id else f"№ {obj.pk}"
            items.append({"id": obj.pk, "label": label,
                          "occurred_at": obj.start_at.isoformat() if params["kind"] == "appointment" else None})
        return self.get_paginated_response(items)

    @action(detail=False, methods=["get"], url_path="visit-debt")
    def visit_debt(self, request):
        serializer = VisitCalculationQuerySerializer(data=request.query_params)
        serializer.is_valid(raise_exception=True)
        remaining = visit_debt(request.user, **serializer.validated_data)
        return Response({"remaining": remaining}, headers={"Cache-Control": "no-store, private"})

    @action(detail=False, methods=["get", "post"], url_path="standalone-advance")
    def standalone_advance(self, request):
        headers = {"Cache-Control": "no-store, private"}
        if request.method == "GET":
            serializer = VisitCalculationQuerySerializer(data=request.query_params)
            serializer.is_valid(raise_exception=True)
            return Response(advance_options(request.user, **serializer.validated_data), headers=headers)
        serializer = StandaloneAdvanceInput(data=request.data)
        serializer.is_valid(raise_exception=True)
        data = dict(serializer.validated_data)
        business, appointment = data.pop("business_id"), data.pop("appointment_id")
        key = request.headers.get("Idempotency-Key")
        if not key:
            raise ValidationError({"idempotency_key": "This header is required."})
        result = change_advance(request.user, business, appointment, key=key, data=data)
        return Response(result.data, status=200 if result.replayed else 201, headers=headers)

    @action(detail=False, methods=["post"], url_path="received-payments")
    def received_payments(self, request):
        serializer = ReceivedPaymentInput(data=request.data)
        serializer.is_valid(raise_exception=True)
        data = dict(serializer.validated_data)
        business, appointment = data.pop("business_id"), data.pop("appointment_id")
        result = record_confirmed_receipts(request.user, business, appointment, data)
        return Response(result.data, status=200 if result.replayed else 201,
                        headers={"Cache-Control": "no-store, private"})

    @action(detail=True, methods=["post"], url_path="keep-remainder")
    def keep_remainder(self, request, pk=None):
        serializer = RemainderConsentInput(data=request.data)
        serializer.is_valid(raise_exception=True)
        key = request.headers.get("Idempotency-Key")
        if not key:
            raise ValidationError({"idempotency_key": "This header is required."})
        result = keep_received_remainder(request.user, serializer.validated_data["business"], pk,
                                         basis=serializer.validated_data["basis"], key=key)
        return Response(result.data, headers={"Cache-Control": "no-store, private"})
