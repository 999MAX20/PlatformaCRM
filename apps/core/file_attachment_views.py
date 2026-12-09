from django.http import FileResponse
from rest_framework import serializers
from rest_framework.decorators import action
from rest_framework.exceptions import PermissionDenied, ValidationError
from rest_framework.parsers import FormParser, JSONParser, MultiPartParser
from rest_framework.response import Response
from rest_framework.viewsets import ModelViewSet

from apps.businesses.access import Actions, can, scope_queryset
from apps.billing.storage import assert_storage_quota_allows
from apps.core.audit import write_audit_log
from apps.core.file_attachments import ENTITY_CONFIG, assert_attachment_access, assert_attachment_entity_access
from apps.core.file_scanning import open_clean_attachment
from apps.core.models import AuditLog, FileAttachment, safe_original_filename
from apps.core.permissions import IsTenantMember, accessible_businesses, platform_admin_has_global_access, user_can_access_business
from apps.core.serializers import FileAttachmentSerializer
from apps.procurement import stock_receipt_files


class StockMaterialReceiptFileScope(serializers.Serializer):
    business = serializers.IntegerField(min_value=1, max_value=9223372036854775807)
    branch = serializers.IntegerField(min_value=1, max_value=9223372036854775807)
    material = serializers.IntegerField(min_value=1, max_value=9223372036854775807)


class StockMaterialReceiptFileSerializer(FileAttachmentSerializer):
    class Meta(FileAttachmentSerializer.Meta):
        fields = ["id", "entity_id", "original_name", "created_at", "scan_status", "download_url"]
        read_only_fields = fields


class FileAttachmentViewSet(ModelViewSet):
    serializer_class = FileAttachmentSerializer
    parser_classes = [MultiPartParser, FormParser, JSONParser]
    permission_classes = [IsTenantMember]
    http_method_names = ["get", "post", "head", "options"]

    def get_queryset(self):
        attachments = FileAttachment.objects.select_related("business", "uploaded_by")
        queryset = attachments.filter(entity_type__in=ENTITY_CONFIG)
        user = self.request.user
        params = self.request.query_params
        if self.action == "stock_material_receipts":
            scope = StockMaterialReceiptFileScope(data=params)
            scope.is_valid(raise_exception=True)
            data = scope.validated_data
            business = stock_receipt_files.receipt_file_business(user, str(data["business"]))
            receipts = stock_receipt_files.visible_material_receipts(user, business, data["branch"], data["material"])
            return attachments.filter(business=business, entity_type=stock_receipt_files.ENTITY_TYPE,
                entity_id__in=receipts.values("file_entity_id")).order_by("-created_at", "-pk")
        if not self.kwargs.get("pk") and params.get("entity_type") == stock_receipt_files.ENTITY_TYPE:
            if not params.get("business") or not params.get("entity_id"):
                raise ValidationError("Select the business and stock receipt.")
            business = stock_receipt_files.receipt_file_business(user, params["business"])
            stock_receipt_files.assert_receipt_file_access(user, business, params["entity_id"])
            return attachments.filter(business=business, entity_type=stock_receipt_files.ENTITY_TYPE,
                                      entity_id=params["entity_id"]).order_by("-created_at", "-pk")
        if platform_admin_has_global_access(user):
            filtered = queryset
        else:
            filtered = queryset.none()
            for business in accessible_businesses(user):
                for entity_type, resource in _attachment_resources():
                    if can(user, business, resource, Actions.VIEW).allowed:
                        filtered = filtered | scope_queryset(
                            queryset.filter(business=business, entity_type=entity_type),
                            user,
                            business,
                            resource,
                            Actions.VIEW,
                        )
        if self.kwargs.get("pk"):
            for business in accessible_businesses(user):
                entity_ids = stock_receipt_files.visible_receipts(user, business).values("file_entity_id")
                filtered = filtered | attachments.filter(
                    business=business, entity_type=stock_receipt_files.ENTITY_TYPE, entity_id__in=entity_ids,
                )
        for field in ["business", "entity_type", "entity_id"]:
            value = params.get(field)
            if value:
                filtered = filtered.filter(**{field: value})
        return filtered.distinct()

    @action(detail=False, methods=["get"], url_path="stock-material-receipts",
            serializer_class=StockMaterialReceiptFileSerializer)
    def stock_material_receipts(self, request, *args, **kwargs):
        response = self.list(request, *args, **kwargs)
        response["Cache-Control"] = "private, no-store"
        return response

    def perform_create(self, serializer):
        business = serializer.validated_data["business"]
        if not user_can_access_business(self.request.user, business):
            raise PermissionDenied("You do not have access to this business.")
        assert_attachment_entity_access(
            self.request.user, business,
            serializer.validated_data["entity_type"],
            serializer.validated_data["entity_id"], Actions.CREATE,
        )
        uploaded_file = serializer.validated_data["file"]
        assert_storage_quota_allows(business, getattr(uploaded_file, "size", 0) or 0)
        attachment = serializer.save(uploaded_by=self.request.user)
        write_audit_log(
            self.request,
            AuditLog.Actions.CREATE,
            attachment,
            business=business,
            metadata={"kind": "file_upload", "entity_type": attachment.entity_type, "entity_id": attachment.entity_id},
        )

    def retrieve(self, request, *args, **kwargs):
        attachment = self.get_object()
        assert_attachment_access(request.user, attachment, Actions.VIEW)
        return Response(self.get_serializer(attachment).data)

    @action(detail=True, methods=["get"])
    def download(self, request, pk=None):
        attachment = self.get_object()
        assert_attachment_access(request.user, attachment, Actions.VIEW)
        source = open_clean_attachment(attachment)
        write_audit_log(
            request,
            AuditLog.Actions.DOWNLOAD,
            attachment,
            business=attachment.business,
            metadata={"kind": "file_download", "entity_type": attachment.entity_type, "entity_id": attachment.entity_id},
        )
        return FileResponse(source, as_attachment=True, filename=attachment.original_name,
                            content_type=attachment.content_type or "application/octet-stream")

    @action(detail=True, methods=["post"])
    def rename(self, request, pk=None):
        attachment = self.get_object()
        assert_attachment_access(request.user, attachment, Actions.UPDATE)
        original_name = safe_original_filename(str(request.data.get("original_name") or ""))
        if not original_name:
            raise ValidationError({"original_name": "File name is required."})
        previous_name = attachment.original_name
        attachment.original_name = original_name[:255]
        attachment.save(update_fields=["original_name"])
        write_audit_log(
            request,
            AuditLog.Actions.UPDATE,
            attachment,
            business=attachment.business,
            metadata={
                "kind": "file_rename",
                "entity_type": attachment.entity_type,
                "entity_id": attachment.entity_id,
                "previous_name": previous_name,
                "original_name": attachment.original_name,
            },
        )
        return Response(self.get_serializer(attachment).data)


def _attachment_resources():
    return [
        ("client", "clients"),
        ("lead", "leads"),
        ("deal", "deals"),
        ("appointment", "appointments"),
        ("task", "tasks"),
        ("bot_conversation", "conversations"),
        ("bot_message", "conversations"),
    ]
