from django.http import HttpResponse
from rest_framework import serializers, viewsets
from rest_framework.decorators import action
from rest_framework.permissions import IsAuthenticated
from rest_framework.response import Response
from rest_framework.exceptions import NotFound, PermissionDenied

from .document_reads import document_workspace_access, list_document_revisions, list_patient_documents
from .document_previews import preview_document_template
from .document_services import read_document_for_treating_clinician, save_primary_document_draft
from .serializers import StrictSerializer
from .document_artifact_services import (prepare_document_draft_pdf, read_document_draft_pdf,
    prepare_document_draft_docx, read_document_draft_docx, document_artifact_can_docx, DOCX_CONTENT_TYPE)
from .document_export_history import list_document_export_history
from .document_review_services import read_document_review, transition_document_review
from .document_requirements import read_document_requirements
from .document_head_review import confirm_document_by_head, read_document_head_review
from .document_head_gaps import list_head_document_gaps
from .document_head_queue import list_head_document_queue
from .document_registry import find_registry_document, list_registry_documents
from .document_finalization_services import finalize_document, finalization_data
from .egov_signing import invite_egov_signing, refresh_egov_invite, revoke_egov_invite, send_egov_invite
from .signing_services import read_document_signing, read_signing_pdf, start_synthetic_signing, advance_synthetic_signing, signing_session_data
from .document_artifact_services import prepare_document_signing_pdf
from .file_audit import record_denied_file_access as record_denied_document_access
from .form_058 import FORM_058_CODE


class DocumentScopeSerializer(StrictSerializer):
    business_id = serializers.IntegerField(min_value=1)
    patient_id = serializers.IntegerField(min_value=1)


class DocumentHeadQueueSerializer(StrictSerializer):
    business_id = serializers.IntegerField(min_value=1)

class ReadyDocumentSerializer(DocumentHeadQueueSerializer):
    client_id = serializers.IntegerField(min_value=1)
    branch_id = serializers.IntegerField(min_value=1)
    appointment_id = serializers.IntegerField(min_value=1, required=False)
    before_id = serializers.IntegerField(min_value=1, required=False)


class DocumentRegistrySerializer(DocumentHeadQueueSerializer):
    document_id = serializers.IntegerField(min_value=1, max_value=2**53 - 1)
    version_id = serializers.IntegerField(min_value=1, max_value=2**53 - 1, required=False)
    kind = serializers.ChoiceField(choices=("form_058", "other"), required=False)


class DocumentRegistryListSerializer(DocumentHeadQueueSerializer):
    client_id = serializers.IntegerField(min_value=1, max_value=2**53 - 1, required=False)
    exclude_appointment_id = serializers.IntegerField(min_value=1, max_value=2**53 - 1, required=False)
    query = serializers.CharField(max_length=128, required=False, allow_blank=True)
    kind = serializers.ChoiceField(choices=("form_058", "other"), required=False)
    state = serializers.ChoiceField(choices=("draft", "ready_for_review", "reviewed", "finalized"), required=False)
    date_from = serializers.DateField(required=False)
    date_to = serializers.DateField(required=False)
    before_id = serializers.IntegerField(min_value=1, max_value=2**53 - 1, required=False)
    limit = serializers.IntegerField(min_value=1, max_value=40, required=False)

    def validate(self, attrs):
        if "exclude_appointment_id" in attrs and "client_id" not in attrs:
            raise serializers.ValidationError({"client_id": "Select a patient."})
        return attrs


class DocumentReadSerializer(DocumentScopeSerializer):
    appointment_id = serializers.IntegerField(min_value=1, required=False)
    participation_id = serializers.IntegerField(min_value=1, required=False)


class DocumentScopedReadSerializer(DocumentReadSerializer):
    head_branch_id = serializers.IntegerField(min_value=1, required=False)


class DocumentArtifactSerializer(DocumentScopedReadSerializer):
    correction_access_id = serializers.IntegerField(min_value=1, required=False)
    language = serializers.ChoiceField(choices=("ru", "kk", "en"))


class DocumentPdfExportSerializer(DocumentArtifactSerializer):
    signed = serializers.BooleanField(required=False, default=False)


class DocumentRequirementsSerializer(DocumentScopedReadSerializer):
    correction_access_id = serializers.IntegerField(min_value=1, required=False)


class DocumentExportHistorySerializer(DocumentScopedReadSerializer):
    correction_access_id = serializers.IntegerField(min_value=1, required=False)
    before_id = serializers.IntegerField(min_value=1, required=False)
    limit = serializers.IntegerField(min_value=1, max_value=50, required=False, default=20)


class DocumentReviewTransitionSerializer(DocumentReadSerializer):
    correction_access_id = serializers.IntegerField(min_value=1, required=False)
    expected_state_revision = serializers.IntegerField(min_value=1)
    target = serializers.ChoiceField(choices=("draft", "ready_for_review", "reviewed"))
    reason = serializers.CharField(max_length=2000, allow_blank=True, trim_whitespace=False, default="")


class DocumentHeadConfirmSerializer(DocumentScopeSerializer):
    head_branch_id = serializers.IntegerField(min_value=1)
    expected_state_revision = serializers.IntegerField(min_value=1)


class DocumentSigningStartSerializer(DocumentRequirementsSerializer):
    artifact_id = serializers.IntegerField(min_value=1)


class DocumentFinalizeSerializer(DocumentSigningStartSerializer):
    expected_state_revision = serializers.IntegerField(min_value=1)


class DocumentSigningActionSerializer(DocumentRequirementsSerializer):
    session_id = serializers.UUIDField()
    expected_revision = serializers.IntegerField(min_value=1)
    action = serializers.ChoiceField(choices=("sign", "cancel"))


class EgovInviteSerializer(DocumentRequirementsSerializer):
    session_id = serializers.UUIDField()


class EgovSendInviteSerializer(EgovInviteSerializer):
    personally_verified = serializers.BooleanField()


class DocumentListSerializer(DocumentScopedReadSerializer):
    encounter_id = serializers.IntegerField(min_value=1, required=False)
    source_appointment_id = serializers.IntegerField(min_value=1, required=False)
    before_id = serializers.IntegerField(min_value=1, required=False)
    limit = serializers.IntegerField(min_value=1, max_value=50, required=False, default=20)


class DocumentHistorySerializer(DocumentScopedReadSerializer):
    before_revision = serializers.IntegerField(min_value=1, required=False)
    limit = serializers.IntegerField(min_value=1, max_value=50, required=False, default=20)


class DocumentAccessSerializer(DocumentReadSerializer):
    encounter_id = serializers.IntegerField(min_value=1)


class DocumentPreviewSerializer(DocumentAccessSerializer):
    template_version_id = serializers.IntegerField(min_value=1)
    document_id = serializers.IntegerField(min_value=1, required=False)


class DocumentDraftSerializer(DocumentScopeSerializer):
    encounter_id = serializers.IntegerField(min_value=1)
    expected_encounter_revision = serializers.IntegerField(min_value=1)
    expected_patient_revision = serializers.IntegerField(min_value=1)
    template_version_id = serializers.IntegerField(min_value=1)
    document_text = serializers.CharField(max_length=131072, allow_blank=True, trim_whitespace=False)
    reason = serializers.CharField(max_length=2000, allow_blank=True, required=False, trim_whitespace=False)
    participation_id = serializers.IntegerField(min_value=1, required=False)
    expected_source_digest = serializers.RegexField(r"\A[a-f0-9]{64}\Z", required=False, trim_whitespace=False)
    preparation_token = serializers.UUIDField(required=False)


class DocumentUpdateSerializer(DocumentDraftSerializer):
    expected_document_revision = serializers.IntegerField(min_value=1)


class DocumentCorrectionSerializer(DocumentReadSerializer):
    correction_access_id = serializers.IntegerField(min_value=1, required=False)
    expected_state_revision = serializers.IntegerField(min_value=1)
    document_text = serializers.CharField(max_length=131072, allow_blank=True, trim_whitespace=False)
    reason = serializers.CharField(max_length=2000, trim_whitespace=False)


class MedicalDocumentViewSet(viewsets.GenericViewSet):
    permission_classes = [IsAuthenticated]
    lookup_value_regex = r"[0-9]+"
    serializer_class = DocumentReadSerializer
    http_method_names = ["get", "post", "head", "options"]

    def get_serializer_class(self):
        return {"ready_prints": ReadyDocumentSerializer,
                "create": DocumentDraftSerializer, "draft": DocumentUpdateSerializer, "correct_document": DocumentCorrectionSerializer,
                "list": DocumentListSerializer, "revisions": DocumentHistorySerializer,
                "workspace_access": DocumentAccessSerializer, "preview": DocumentPreviewSerializer,
                "prepare_pdf": DocumentArtifactSerializer, "pdf": DocumentArtifactSerializer,
                "export_pdf": DocumentPdfExportSerializer, "print_pdf": DocumentPdfExportSerializer,
                "prepare_docx": DocumentArtifactSerializer, "export_docx": DocumentArtifactSerializer,
                "export_history": DocumentExportHistorySerializer,
                "review_state": DocumentExportHistorySerializer,
                "requirements": DocumentRequirementsSerializer,
                "head_review": DocumentRequirementsSerializer, "head_queue": DocumentHeadQueueSerializer,
                "head_gaps": DocumentHeadQueueSerializer, "registry_match": DocumentRegistrySerializer, "registry_list": DocumentRegistryListSerializer,
                "head_confirm": DocumentHeadConfirmSerializer,
                "signing": DocumentArtifactSerializer, "prepare_signing": DocumentArtifactSerializer,
                "start_signing": DocumentSigningStartSerializer, "advance_signing": DocumentSigningActionSerializer,
                "egov_invite": DocumentSigningStartSerializer, "egov_revoke": EgovInviteSerializer,
                "egov_send": EgovSendInviteSerializer, "egov_refresh": EgovInviteSerializer,
                "signing_pdf": DocumentSigningStartSerializer, "finalize_document": DocumentFinalizeSerializer,
                "review_transition": DocumentReviewTransitionSerializer}.get(
                    self.action, DocumentScopedReadSerializer)

    def finalize_response(self, request, response, *args, **kwargs):
        response = super().finalize_response(request, response, *args, **kwargs)
        response["Cache-Control"] = "no-store, private"
        response["Pragma"] = "no-cache"
        return response

    def _read(self, request, service, **identity):
        serializer = self.get_serializer(data=request.query_params)
        serializer.is_valid(raise_exception=True)
        return Response(service(actor=request.user, **identity, **serializer.validated_data))

    @action(detail=False, methods=["get"], url_path="ready-prints")
    def ready_prints(self, request):
        from .ready_documents import list_ready_documents
        return self._read(request, list_ready_documents)

    def _command(self, request, document_id=None):
        serializer = self.get_serializer(data=request.data)
        serializer.is_valid(raise_exception=True)
        version, replayed = save_primary_document_draft(actor=request.user, document_id=document_id,
            **serializer.validated_data, idempotency_key=request.headers.get("Idempotency-Key"))
        return Response({"id": version.document_id, "version_id": version.pk,
                         "revision": version.revision, "replayed": replayed},
                        status=201 if document_id is None and not replayed else 200)

    @action(detail=False, methods=["post"], url_path="registry-match")
    def registry_match(self, request):
        serializer = self.get_serializer(data=request.data)
        serializer.is_valid(raise_exception=True)
        return Response(find_registry_document(actor=request.user, **serializer.validated_data))

    @action(detail=False, methods=["post"], url_path="registry-list")
    def registry_list(self, request):
        serializer = self.get_serializer(data=request.data)
        serializer.is_valid(raise_exception=True)
        return Response(list_registry_documents(actor=request.user, **serializer.validated_data))

    def create(self, request):
        return self._command(request)

    @action(detail=False, methods=["post"], url_path=r"versions/(?P<version_id>[0-9]+)/correction")
    def correct_document(self, request, version_id=None):
        from .document_corrections import correct_final_document
        serializer = self.get_serializer(data=request.data)
        serializer.is_valid(raise_exception=True)
        try:
            version, replayed = correct_final_document(actor=request.user, version_id=int(version_id),
                idempotency_key=request.headers.get("Idempotency-Key"), **serializer.validated_data)
        except (NotFound, PermissionDenied):
            record_denied_document_access(actor=request.user, business_id=serializer.validated_data["business_id"])
            raise
        return Response({"version_id": version.pk, "revision": version.revision, "replayed": replayed})

    @action(detail=False, methods=["get"], url_path=r"versions/(?P<version_id>[0-9]+)/review")
    def review_state(self, request, version_id=None):
        serializer = self.get_serializer(data=request.query_params)
        serializer.is_valid(raise_exception=True)
        try:
            return Response(read_document_review(actor=request.user, version_id=int(version_id), **serializer.validated_data))
        except (NotFound, PermissionDenied):
            record_denied_document_access(actor=request.user, business_id=serializer.validated_data["business_id"])
            raise

    @action(detail=False, methods=["post"], url_path=r"versions/(?P<version_id>[0-9]+)/review-transition")
    def review_transition(self, request, version_id=None):
        serializer = self.get_serializer(data=request.data)
        serializer.is_valid(raise_exception=True)
        try:
            item, replayed = transition_document_review(actor=request.user, version_id=int(version_id),
                idempotency_key=request.headers.get("Idempotency-Key"), **serializer.validated_data)
        except (NotFound, PermissionDenied):
            record_denied_document_access(actor=request.user, business_id=serializer.validated_data["business_id"])
            raise
        return Response({"id": item.pk, "version_id": item.version_id, "state": item.state,
                         "state_revision": item.state_revision, "replayed": replayed})

    def list(self, request):
        return self._read(request, list_patient_documents)

    @action(detail=False, methods=["get"], url_path="head-queue")
    def head_queue(self, request):
        return self._read_head_summary(request, list_head_document_queue)

    @action(detail=False, methods=["get"], url_path="head-gaps")
    def head_gaps(self, request):
        return self._read_head_summary(request, list_head_document_gaps)

    def _read_head_summary(self, request, service):
        serializer = self.get_serializer(data=request.query_params)
        serializer.is_valid(raise_exception=True)
        business_id = serializer.validated_data["business_id"]
        try:
            return Response(service(actor=request.user, business_id=business_id))
        except (NotFound, PermissionDenied):
            record_denied_document_access(actor=request.user, business_id=business_id)
            raise

    @action(detail=False, methods=["get"], url_path=r"versions/(?P<version_id>[0-9]+)/head-review")
    def head_review(self, request, version_id=None):
        serializer = self.get_serializer(data=request.query_params)
        serializer.is_valid(raise_exception=True)
        try:
            return Response(read_document_head_review(actor=request.user, version_id=int(version_id),
                **serializer.validated_data))
        except (NotFound, PermissionDenied):
            record_denied_document_access(actor=request.user, business_id=serializer.validated_data["business_id"])
            raise

    @action(detail=False, methods=["post"], url_path=r"versions/(?P<version_id>[0-9]+)/head-confirm")
    def head_confirm(self, request, version_id=None):
        serializer = self.get_serializer(data=request.data)
        serializer.is_valid(raise_exception=True)
        try:
            item, replayed = confirm_document_by_head(actor=request.user, version_id=int(version_id),
                idempotency_key=request.headers.get("Idempotency-Key"), **serializer.validated_data)
        except (NotFound, PermissionDenied):
            record_denied_document_access(actor=request.user, business_id=serializer.validated_data["business_id"])
            raise
        return Response({"id": item.pk, "version_id": item.submission.version_id,
            "submission_id": item.submission_id, "replayed": replayed})

    def _signing(self, request, version_id, operation):
        serializer = self.get_serializer(data=request.query_params if request.method == "GET" else request.data)
        serializer.is_valid(raise_exception=True)
        args = dict(actor=request.user, version_id=int(version_id), **serializer.validated_data)
        try:
            if operation == "read":
                return Response(read_document_signing(**args))
            if operation == "pdf":
                response = HttpResponse(read_signing_pdf(**args), content_type="application/pdf")
                response["Content-Disposition"] = 'inline; filename="document-signing.pdf"'
                response["X-Content-Type-Options"] = "nosniff"
                response["Content-Security-Policy"] = "default-src 'none'; sandbox"
                return response
            if operation == "finalize":
                item, replayed = finalize_document(**args, idempotency_key=request.headers.get("Idempotency-Key"))
                return Response(finalization_data(item) | {"replayed": replayed})
            if operation == "prepare":
                item, _ = prepare_document_signing_pdf(**args)
                return Response({"artifact_id": item.pk, "scan_status": item.attachment.scan_status})
            service = start_synthetic_signing if operation == "start" else advance_synthetic_signing
            item, replayed = service(**args, idempotency_key=request.headers.get("Idempotency-Key"))
            return Response(signing_session_data(item) | {"replayed": replayed})
        except (NotFound, PermissionDenied):
            record_denied_document_access(actor=request.user, business_id=serializer.validated_data["business_id"])
            raise

    @action(detail=False, methods=["get"], url_path=r"versions/(?P<version_id>[0-9]+)/signing")
    def signing(self, request, version_id=None):
        return self._signing(request, version_id, "read")

    @action(detail=False, methods=["get"], url_path=r"versions/(?P<version_id>[0-9]+)/signing-pdf")
    def signing_pdf(self, request, version_id=None):
        return self._signing(request, version_id, "pdf")

    @action(detail=False, methods=["post"], url_path=r"versions/(?P<version_id>[0-9]+)/finalize")
    def finalize_document(self, request, version_id=None):
        return self._signing(request, version_id, "finalize")

    @action(detail=False, methods=["post"], url_path=r"versions/(?P<version_id>[0-9]+)/prepare-signing")
    def prepare_signing(self, request, version_id=None):
        return self._signing(request, version_id, "prepare")

    @action(detail=False, methods=["post"], url_path=r"versions/(?P<version_id>[0-9]+)/start-signing")
    def start_signing(self, request, version_id=None):
        return self._signing(request, version_id, "start")

    @action(detail=False, methods=["post"], url_path=r"versions/(?P<version_id>[0-9]+)/advance-signing")
    def advance_signing(self, request, version_id=None):
        return self._signing(request, version_id, "advance")

    def _egov(self, request, version_id, service, **command):
        serializer = self.get_serializer(data=request.data)
        serializer.is_valid(raise_exception=True)
        try:
            return Response(service(actor=request.user, version_id=int(version_id),
                                    **serializer.validated_data, **command))
        except (NotFound, PermissionDenied):
            record_denied_document_access(actor=request.user, business_id=serializer.validated_data["business_id"])
            raise

    @action(detail=False, methods=["post"], url_path=r"versions/(?P<version_id>[0-9]+)/egov-invite")
    def egov_invite(self, request, version_id=None):
        return self._egov(request, version_id, invite_egov_signing,
                          idempotency_key=request.headers.get("Idempotency-Key"))

    @action(detail=False, methods=["post"], url_path=r"versions/(?P<version_id>[0-9]+)/egov-revoke")
    def egov_revoke(self, request, version_id=None):
        return self._egov(request, version_id, revoke_egov_invite)

    @action(detail=False, methods=["post"], url_path=r"versions/(?P<version_id>[0-9]+)/egov-refresh")
    def egov_refresh(self, request, version_id=None):
        return self._egov(request, version_id, refresh_egov_invite)

    @action(detail=False, methods=["post"], url_path=r"versions/(?P<version_id>[0-9]+)/egov-send")
    def egov_send(self, request, version_id=None):
        return self._egov(request, version_id, send_egov_invite)

    @action(detail=False, methods=["get"], url_path="workspace-access")
    def workspace_access(self, request):
        return self._read(request, document_workspace_access)

    @action(detail=False, methods=["get"])
    def preview(self, request):
        return self._read(request, preview_document_template)

    @action(detail=True, methods=["post"])
    def draft(self, request, pk=None):
        return self._command(request, document_id=int(pk))

    @action(detail=True, methods=["get"])
    def revisions(self, request, pk=None):
        return self._read(request, list_document_revisions, document_id=int(pk))

    @action(detail=False, methods=["get"], url_path=r"versions/(?P<version_id>[0-9]+)")
    def version(self, request, version_id=None):
        return self._read(request, read_document_for_treating_clinician, version_id=int(version_id))

    @action(detail=False, methods=["get"], url_path=r"versions/(?P<version_id>[0-9]+)/requirements")
    def requirements(self, request, version_id=None):
        serializer = self.get_serializer(data=request.query_params)
        serializer.is_valid(raise_exception=True)
        try:
            return Response(read_document_requirements(actor=request.user, version_id=int(version_id),
                **serializer.validated_data))
        except (NotFound, PermissionDenied):
            record_denied_document_access(actor=request.user, business_id=serializer.validated_data["business_id"])
            raise

    def _artifact(self, request, version_id, *, prepare, purpose="preview", format="pdf"):
        serializer = self.get_serializer(data=request.data if request.method == "POST" else request.query_params)
        serializer.is_valid(raise_exception=True)
        scope = serializer.validated_data
        try:
            if prepare:
                prepare_file = prepare_document_draft_docx if format == "docx" else prepare_document_draft_pdf
                item, replayed = prepare_file(actor=request.user, version_id=int(version_id), **scope)
                from .document_artifact_access import document_artifact_can_export
                access_scope = {key: value for key, value in scope.items() if key != "language"}
                access_scope.update(actor=request.user, version_id=int(version_id))
                can_export = document_artifact_can_export(**access_scope)
                return Response({"artifact_id": item.pk, "version_id": item.version_id, "language": item.language,
                    "scan_status": item.attachment.scan_status, "replayed": replayed,
                    "can_export": can_export,
                    "can_print": format == "pdf" and (can_export or (
                        item.version.document.template_code == FORM_058_CODE
                        and document_artifact_can_export(for_print=True, **access_scope))),
                    "can_docx": document_artifact_can_docx(**access_scope)}, status=200 if replayed else 201)
            if format == "docx":
                content = read_document_draft_docx(actor=request.user, version_id=int(version_id), **scope)
            else:
                content = read_document_draft_pdf(actor=request.user, version_id=int(version_id), purpose=purpose, **scope)
        except (NotFound, PermissionDenied):
            record_denied_document_access(actor=request.user, business_id=scope["business_id"])
            raise
        response = HttpResponse(content, content_type=DOCX_CONTENT_TYPE if format == "docx" else "application/pdf")
        disposition = "attachment" if purpose == "download" else "inline"
        response["Content-Disposition"] = f'{disposition}; filename="document.{format}"'
        response["X-Content-Type-Options"] = "nosniff"
        response["Content-Security-Policy"] = "default-src 'none'; sandbox"
        return response

    @action(detail=False, methods=["post"], url_path=r"versions/(?P<version_id>[0-9]+)/pdf-prepare")
    def prepare_pdf(self, request, version_id=None):
        return self._artifact(request, version_id, prepare=True)

    @action(detail=False, methods=["get"], url_path=r"versions/(?P<version_id>[0-9]+)/pdf")
    def pdf(self, request, version_id=None):
        return self._artifact(request, version_id, prepare=False)

    @action(detail=False, methods=["post"], url_path=r"versions/(?P<version_id>[0-9]+)/pdf-download")
    def export_pdf(self, request, version_id=None):
        return self._artifact(request, version_id, prepare=False, purpose="download")

    @action(detail=False, methods=["post"], url_path=r"versions/(?P<version_id>[0-9]+)/pdf-print")
    def print_pdf(self, request, version_id=None):
        return self._artifact(request, version_id, prepare=False, purpose="print")

    @action(detail=False, methods=["post"], url_path=r"versions/(?P<version_id>[0-9]+)/docx-prepare")
    def prepare_docx(self, request, version_id=None):
        return self._artifact(request, version_id, prepare=True, format="docx")

    @action(detail=False, methods=["post"], url_path=r"versions/(?P<version_id>[0-9]+)/docx-download")
    def export_docx(self, request, version_id=None):
        return self._artifact(request, version_id, prepare=False, purpose="download", format="docx")

    @action(detail=False, methods=["get"], url_path=r"versions/(?P<version_id>[0-9]+)/export-history")
    def export_history(self, request, version_id=None):
        serializer = self.get_serializer(data=request.query_params)
        serializer.is_valid(raise_exception=True)
        try:
            return Response(list_document_export_history(actor=request.user, version_id=int(version_id),
                **serializer.validated_data))
        except (NotFound, PermissionDenied):
            record_denied_document_access(actor=request.user, business_id=serializer.validated_data["business_id"])
            raise
