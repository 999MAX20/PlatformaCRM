from django.utils import timezone
from rest_framework import serializers

from apps.core.custom_fields import validate_custom_field_value
from apps.core.custom_field_definitions import create_custom_field_definition, generate_custom_field_key, validate_definition_key
from apps.core.file_validation import validate_file_upload
from apps.core.models import (
    AuditLog,
    CustomFieldDefinition,
    CustomFieldValue,
    FileAttachment,
    ExportJob,
    ImportJob,
    LoginHistory,
    SupportAccessGrant,
    safe_original_filename,
)
from apps.integrations.sanitization import sanitize_error_payload, sanitize_error_text
from apps.clients.duplicate_visibility import project_duplicate_rows
from apps.core.client_projection import reader_actor


class CustomFieldDefinitionSerializer(serializers.ModelSerializer):
    key = serializers.SlugField(max_length=64, default=serializers.CreateOnlyDefault(generate_custom_field_key))

    class Meta:
        model = CustomFieldDefinition
        fields = [
            "id",
            "business",
            "entity_type",
            "key",
            "label",
            "field_type",
            "options_json",
            "permissions_json",
            "is_required",
            "is_active",
            "sort_order",
            "created_at",
            "updated_at",
        ]
        read_only_fields = ["created_at", "updated_at"]
        validators = []

    def create(self, validated_data):
        return create_custom_field_definition(**validated_data)

    def validate_permissions_json(self, value):
        keys = {"view_member_ids", "edit_member_ids"}
        if not isinstance(value, dict) or value.keys() - keys:
            raise serializers.ValidationError("Use individual members for field permissions.")
        for key, ids in value.items():
            if ids is not None and (not isinstance(ids, list) or any(type(pk) is not int or pk < 1 for pk in ids)):
                raise serializers.ValidationError(f"{key} must be null or a list of member IDs.")
        return value

    def _apply_member_access(self, attrs):
        permissions = attrs.get("permissions_json")
        if permissions is not None:
            business = attrs.get("business") or self.instance.business
            state = dict(getattr(self.instance, "permissions_json", {}) or {})
            for key, ids in permissions.items():
                from apps.businesses.models import BusinessMember
                if ids and BusinessMember.objects.filter(business=business, pk__in=set(ids)).count() != len(set(ids)):
                    raise serializers.ValidationError({"permissions_json": "All members must belong to the same business."})
                action = key.removesuffix("_member_ids")
                if state.get(key) != ids:
                    state.pop(f"{action}_invitation_ids", None)
                state.pop(f"{action}_roles", None)
                state[key] = sorted(set(ids)) if ids is not None else None
            attrs["permissions_json"] = state
        return attrs

    def validate_options_json(self, value):
        if not isinstance(value, dict) or not isinstance(value.get("options", []), list):
            raise serializers.ValidationError("Options must be an object containing an options list.")
        if "display" in value:
            display = value["display"]
            allowed = {"in_card", "in_table", "in_filters", "in_calendar"}
            if not isinstance(display, dict) or set(display) - allowed or any(type(item) is not bool for item in display.values()):
                raise serializers.ValidationError("Display settings must contain supported boolean flags.")
        seen = set()
        for option in value.get("options", []):
            key = option.get("value", option.get("key", option.get("label"))) if isinstance(option, dict) else option
            if not isinstance(key, str) or not key.strip() or key in seen:
                raise serializers.ValidationError("Options must have unique, non-empty string values.")
            seen.add(key)
        return value

    def validate(self, attrs):
        attrs = self._apply_member_access(attrs)
        validate_definition_key(
            business=attrs.get("business", getattr(self.instance, "business", None)),
            entity_type=attrs.get("entity_type", getattr(self.instance, "entity_type", None)),
            key=attrs.get("key", getattr(self.instance, "key", None)), instance=self.instance,
        )
        if self.instance and self.instance.values.exists():
            for key in ("entity_type", "key", "field_type"):
                if key in attrs and attrs[key] != getattr(self.instance, key):
                    raise serializers.ValidationError({key: "Cannot change this property after values have been saved."})
            if "options_json" in attrs:
                from copy import copy
                candidate = copy(self.instance)
                candidate.options_json = attrs["options_json"]
                for saved in self.instance.values.all():
                    validate_custom_field_value(definition=candidate, value_json=saved.value_json)
        return attrs


class CustomFieldValueSerializer(serializers.ModelSerializer):
    class Meta:
        model = CustomFieldValue
        fields = [
            "id",
            "business",
            "definition",
            "entity_type",
            "entity_id",
            "value_json",
            "created_at",
            "updated_at",
        ]
        read_only_fields = ["created_at", "updated_at"]

    def validate(self, attrs):
        business = attrs.get("business") or getattr(self.instance, "business", None)
        definition = attrs.get("definition") or getattr(self.instance, "definition", None)
        entity_type = attrs.get("entity_type") or getattr(self.instance, "entity_type", None)
        if definition and business and definition.business_id != business.id:
            raise serializers.ValidationError("Definition must belong to the selected business.")
        if definition and entity_type and definition.entity_type != entity_type:
            raise serializers.ValidationError("Definition entity_type must match value entity_type.")
        if self.instance:
            for key in ("definition", "entity_type", "entity_id"):
                if key in attrs and attrs[key] != getattr(self.instance, key):
                    raise serializers.ValidationError({key: "Value identity cannot be changed."})
        if definition and "value_json" in attrs:
            attrs["value_json"] = validate_custom_field_value(definition=definition, value_json=attrs.get("value_json"))
        return attrs


class BulkCustomFieldValueItemSerializer(serializers.Serializer):
    definition = serializers.PrimaryKeyRelatedField(queryset=CustomFieldDefinition.objects.all())
    value_json = serializers.JSONField(required=False)


class BulkCustomFieldValueSerializer(serializers.Serializer):
    business = serializers.IntegerField()
    entity_type = serializers.ChoiceField(choices=CustomFieldDefinition.EntityTypes.choices)
    entity_id = serializers.CharField(max_length=64)
    values = BulkCustomFieldValueItemSerializer(many=True)


class ImportJobSerializer(serializers.ModelSerializer):
    source_file = serializers.FileField(write_only=True)
    actor_email = serializers.EmailField(source="actor.email", read_only=True)
    summary_json = serializers.SerializerMethodField()
    mapping_fields = serializers.SerializerMethodField()
    errors_json = serializers.SerializerMethodField()

    def get_mapping_fields(self, obj):
        from apps.core.import_export import FIELDS_BY_ENTITY

        return FIELDS_BY_ENTITY.get(obj.entity_type, [])

    def get_errors_json(self, obj):
        rows = (obj.errors_json or {}).get("rows") or []
        return {"rows": rows[:50], "count": len(rows)}

    def to_representation(self, instance):
        data = super().to_representation(instance)
        duplicates = data.get("duplicates_json") or {}
        # Project a new structure; never rewrite stored duplicate/audit evidence.
        data["duplicates_json"] = {
            **duplicates,
            "rows": [{**row, "duplicates": project_duplicate_rows(
                row.get("duplicates", []), actor=reader_actor(self.context), business=instance.business,
            )} for row in duplicates.get("rows", [])],
        }
        return data

    def to_internal_value(self, data):
        if not isinstance(data, dict):
            return super().to_internal_value(data)
        unexpected = set(data) - {"business", "entity_type", "source_file"}
        if unexpected:
            raise serializers.ValidationError({field: "This field is managed by the server." for field in sorted(unexpected)})
        return super().to_internal_value(data)

    class Meta:
        model = ImportJob
        fields = [
            "id",
            "business",
            "actor",
            "actor_email",
            "entity_type",
            "source_file",
            "original_filename",
            "status",
            "mapping_json",
            "mapping_fields",
            "preview_json",
            "duplicates_json",
            "errors_json",
            "summary_json",
            "total_rows",
            "imported_count",
            "error",
            "created_at",
            "updated_at",
            "imported_at",
        ]
        read_only_fields = [
            "actor", "original_filename", "status", "mapping_json", "preview_json",
            "duplicates_json", "errors_json", "total_rows", "imported_count", "error", "imported_at",
        ]

    def get_summary_json(self, obj):
        summary = ((obj.preview_json or {}).get("import_summary") or {}).copy()
        summary.setdefault("total_rows", obj.total_rows)
        summary.setdefault("imported", obj.imported_count)
        summary.setdefault("errors", len((obj.errors_json or {}).get("rows") or []))
        summary.setdefault("duplicates", len((obj.duplicates_json or {}).get("rows") or []))
        summary.setdefault("created", 0)
        summary.setdefault("updated", 0)
        summary.setdefault("skipped", 0)
        summary["status"] = obj.status
        return summary


class ExportJobSerializer(serializers.ModelSerializer):
    actor_email = serializers.EmailField(source="actor.email", read_only=True)
    download_url = serializers.SerializerMethodField()

    class Meta:
        model = ExportJob
        fields = [
            "id",
            "business",
            "actor",
            "actor_email",
            "kind",
            "export_key",
            "parameters_json",
            "status",
            "row_count",
            "error",
            "download_url",
            "started_at",
            "completed_at",
            "created_at",
            "updated_at",
        ]
        read_only_fields = fields

    def get_download_url(self, obj):
        if obj.status != ExportJob.Statuses.SUCCEEDED or not obj.result_file:
            return None
        request = self.context.get("request")
        url = f"/api/export-jobs/{obj.id}/download/"
        return request.build_absolute_uri(url) if request else url


class AuditLogSerializer(serializers.ModelSerializer):
    actor_email = serializers.EmailField(source="actor.email", read_only=True)
    business_name = serializers.CharField(source="business.name", read_only=True)

    class Meta:
        model = AuditLog
        fields = [
            "id",
            "business",
            "business_name",
            "actor",
            "actor_email",
            "action",
            "category",
            "risk_level",
            "entity_type",
            "entity_id",
            "metadata",
            "ip_address",
            "user_agent",
            "created_at",
        ]
        read_only_fields = ["business_name", "actor_email", "created_at"]

    def to_representation(self, instance):
        data = super().to_representation(instance)
        data["metadata"] = sanitize_error_payload(data.get("metadata") or {})
        data["user_agent"] = sanitize_error_text(data.get("user_agent") or "")
        return data


class LoginHistorySerializer(serializers.ModelSerializer):
    user_email = serializers.EmailField(source="user.email", read_only=True)
    business_name = serializers.CharField(source="business.name", read_only=True)

    class Meta:
        model = LoginHistory
        fields = [
            "id",
            "business",
            "business_name",
            "user",
            "user_email",
            "email",
            "status",
            "ip_address",
            "user_agent",
            "metadata",
            "created_at",
        ]
        read_only_fields = ["business_name", "user_email", "created_at"]

    def to_representation(self, instance):
        data = super().to_representation(instance)
        data["metadata"] = sanitize_error_payload(data.get("metadata") or {})
        data["user_agent"] = sanitize_error_text(data.get("user_agent") or "")
        return data


class SupportAccessGrantSerializer(serializers.ModelSerializer):
    user_email = serializers.EmailField(source="user.email", read_only=True)
    created_by_email = serializers.EmailField(source="created_by.email", read_only=True)
    is_valid_now = serializers.SerializerMethodField()

    class Meta:
        model = SupportAccessGrant
        fields = [
            "id",
            "business",
            "user",
            "user_email",
            "reason",
            "is_active",
            "expires_at",
            "created_at",
            "created_by",
            "created_by_email",
            "is_valid_now",
        ]
        read_only_fields = ["user_email", "created_at", "created_by", "created_by_email", "is_valid_now"]

    def get_is_valid_now(self, obj):
        return obj.is_valid()

    def validate_reason(self, value):
        return sanitize_error_text(value, max_length=1000)

    def validate(self, attrs):
        errors = {}
        user = attrs.get("user") or getattr(self.instance, "user", None)
        expires_at = attrs.get("expires_at") or getattr(self.instance, "expires_at", None)

        if user is not None and not getattr(user, "is_platform_user", False):
            errors["user"] = "Support access can only be granted to a platform support account."
        if expires_at is not None and expires_at <= timezone.now():
            errors["expires_at"] = "Support access must expire in the future."

        if self.instance is not None:
            business = attrs.get("business")
            if business is not None and business.id != self.instance.business_id:
                errors["business"] = "The business of an existing support grant cannot be changed."
            proposed_user = attrs.get("user")
            if proposed_user is not None and proposed_user.id != self.instance.user_id:
                errors["user"] = "The recipient of an existing support grant cannot be changed."

        if errors:
            raise serializers.ValidationError(errors)
        return attrs

    def to_representation(self, instance):
        data = super().to_representation(instance)
        data["reason"] = sanitize_error_text(data.get("reason") or "")
        return data


class FileAttachmentSerializer(serializers.ModelSerializer):
    file = serializers.FileField(write_only=True)
    download_url = serializers.SerializerMethodField()
    uploaded_by_email = serializers.EmailField(source="uploaded_by.email", read_only=True)

    class Meta:
        model = FileAttachment
        fields = [
            "id",
            "business",
            "uploaded_by",
            "uploaded_by_email",
            "file",
            "original_name",
            "content_type",
            "size",
            "entity_type",
            "entity_id",
            "visibility",
            "scan_status",
            "scanned_at",
            "download_url",
            "created_at",
        ]
        read_only_fields = ["uploaded_by", "original_name", "content_type", "size", "visibility", "download_url", "created_at", "scan_status", "scanned_at"]

    def validate_file(self, uploaded_file):
        return validate_file_upload(uploaded_file)

    def create(self, validated_data):
        uploaded_file = validated_data["file"]
        validated_data["original_name"] = safe_original_filename(getattr(uploaded_file, "name", ""))
        validated_data["content_type"] = getattr(uploaded_file, "content_type", "")
        validated_data["size"] = getattr(uploaded_file, "size", 0) or 0
        validated_data["visibility"] = FileAttachment.Visibility.PRIVATE
        return super().create(validated_data)

    def get_download_url(self, obj):
        if obj.scan_status != "clean" or not obj.scan_sha256:
            return ""
        request = self.context.get("request")
        url = f"/api/file-attachments/{obj.id}/download/"
        return request.build_absolute_uri(url) if request else url
        read_only_fields = [
            "actor",
            "actor_email",
            "original_filename",
            "status",
            "mapping_json",
            "preview_json",
            "duplicates_json",
            "total_rows",
            "imported_count",
            "error",
            "created_at",
            "updated_at",
            "imported_at",
        ]
