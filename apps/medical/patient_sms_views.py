from django.http import HttpResponse
from rest_framework import serializers
from rest_framework.exceptions import NotFound, PermissionDenied, ValidationError
from rest_framework.permissions import AllowAny, IsAuthenticated
from rest_framework.response import Response
from rest_framework.views import APIView

from apps.accounts.csrf import AuthCookieCsrfMixin
from .file_audit import record_denied_file_access
from .egov_signing import patient_egov_signing
from .issuance_views import PrivateResponseMixin
from .patient_sms_signing import confirm_patient_code, invite_patient, read_patient_invite, request_patient_sms, send_patient_link
from .serializers import StrictSerializer


class PatientSmsInviteSerializer(StrictSerializer):
    business_id = serializers.IntegerField(min_value=1)
    patient_id = serializers.IntegerField(min_value=1)
    appointment_id = serializers.IntegerField(min_value=1, required=False)
    participation_id = serializers.IntegerField(min_value=1, required=False)
    session_id = serializers.UUIDField()
    expected_revision = serializers.IntegerField(min_value=1)
    personally_verified = serializers.BooleanField()


class PatientSmsInviteView(PrivateResponseMixin, APIView):
    permission_classes = [IsAuthenticated]

    def post(self, request, version_id):
        serializer = PatientSmsInviteSerializer(data=request.data)
        serializer.is_valid(raise_exception=True)
        try:
            result = invite_patient(actor=request.user, version_id=version_id, **serializer.validated_data)
        except (NotFound, PermissionDenied):
            record_denied_file_access(actor=request.user, business_id=serializer.validated_data["business_id"])
            raise
        return Response(result, status=201)


class PatientSmsTokenSerializer(StrictSerializer):
    token = serializers.RegexField(r"\A[A-Za-z0-9_-]{43}\Z", trim_whitespace=False, write_only=True)


class PatientSmsIdentitySerializer(PatientSmsTokenSerializer):
    iin = serializers.RegexField(r"\A[0-9]{12}\Z", trim_whitespace=False, write_only=True)


class PatientSmsCodeSerializer(PatientSmsIdentitySerializer):
    code = serializers.RegexField(r"\A[0-9]{6}\Z", trim_whitespace=False, write_only=True)


class PatientSmsSendLinkView(PrivateResponseMixin, APIView):
    permission_classes = [IsAuthenticated]

    def post(self, request, version_id):
        serializer = PatientSmsTokenSerializer(data=request.data)
        serializer.is_valid(raise_exception=True)
        send_patient_link(actor=request.user, version_id=version_id, **serializer.validated_data)
        return Response(status=204)


class PatientSmsView(PrivateResponseMixin, AuthCookieCsrfMixin, APIView):
    throttle_scope = "medical_patient_sms"
    authentication_classes = []
    permission_classes = [AllowAny]

    def post(self, request, action):
        if action not in {"status", "request-code", "preview", "download", "confirm"}:
            raise NotFound()
        serializer_class = PatientSmsCodeSerializer if action == "confirm" else PatientSmsIdentitySerializer
        serializer = serializer_class(data=request.data)
        serializer.is_valid(raise_exception=True)
        if action == "request-code":
            if request_patient_sms(**serializer.validated_data):
                return Response(status=204)
            result = None
        elif action == "confirm":
            result = confirm_patient_code(**serializer.validated_data)
            if result is False:
                raise ValidationError({"code": "The SMS code is wrong or expired."})
        else:
            result = read_patient_invite(**serializer.validated_data, action=action)
        if result is None:
            raise ValidationError({"iin": "The IIN does not match."})
        if action in {"status", "confirm"}:
            return Response(result)
        response = HttpResponse(result, content_type="application/pdf")
        disposition = "attachment" if action == "download" else "inline"
        response["Content-Disposition"] = f'{disposition}; filename="document.pdf"'
        response["Content-Security-Policy"] = "default-src 'none'; sandbox"
        return response


class PatientEgovSigningView(PrivateResponseMixin, AuthCookieCsrfMixin, APIView):
    authentication_classes = []
    permission_classes = [AllowAny]
    throttle_scope = "medical_patient_egov"

    def post(self, request, action):
        if action not in {"status", "preview", "start"}:
            raise NotFound()
        serializer = PatientSmsIdentitySerializer(data=request.data)
        serializer.is_valid(raise_exception=True)
        result = patient_egov_signing(**serializer.validated_data, action=action)
        if result is None:
            raise ValidationError({"iin": "The IIN does not match."})
        if action != "preview":
            return Response(result)
        response = HttpResponse(result, content_type="application/pdf")
        response["Content-Disposition"] = 'inline; filename="document.pdf"'
        response["Content-Security-Policy"] = "default-src 'none'; sandbox"
        return response
