from rest_framework import serializers
from apps.core.client_projection import ClientProjectionMixin, reader_actor

from django.utils import timezone

from apps.integrations.sanitization import sanitize_error_payload, sanitize_error_text
from apps.outreach.models import OutreachCampaign, OutreachConsent, OutreachRecipient, OutreachTemplate
from apps.outreach.services import preview_campaign_audience, unsupported_template_variables, validate_personalized_text


class OutreachTemplateSerializer(serializers.ModelSerializer):
    class Meta:
        model = OutreachTemplate
        fields = [
            "id",
            "business",
            "name",
            "channel",
            "body",
            "external_template_name",
            "language_code",
            "is_approved",
            "is_active",
            "created_by",
            "created_at",
            "updated_at",
        ]
        read_only_fields = ["created_at", "updated_at", "created_by"]

    def validate(self, attrs):
        business = attrs.get("business") or getattr(self.instance, "business", None)
        if not business:
            raise serializers.ValidationError("Business is required.")
        try:
            unsupported = unsupported_template_variables(attrs.get("body") or getattr(self.instance, "body", ""))
        except ValueError as exc:
            raise serializers.ValidationError({"body": str(exc)}) from None
        if unsupported:
            raise serializers.ValidationError({"body": f"Unsupported variables: {', '.join(unsupported)}."})
        return attrs


class OutreachCampaignSerializer(serializers.ModelSerializer):
    recipients_total = serializers.IntegerField(read_only=True)
    recipients_pending = serializers.IntegerField(read_only=True)
    recipients_sent = serializers.IntegerField(read_only=True)
    recipients_failed = serializers.IntegerField(read_only=True)
    recipients_skipped = serializers.IntegerField(read_only=True)
    audience_preview = serializers.SerializerMethodField()
    draft_client_ids = serializers.SerializerMethodField()
    selected_count = serializers.SerializerMethodField()
    protected_state_fields = {"status", "started_at", "finished_at"}

    class Meta:
        model = OutreachCampaign
        fields = [
            "id",
            "business",
            "name",
            "channel",
            "status",
            "campaign_type",
            "audience_type",
            "segment",
            "template",
            "message_text",
            "require_opt_in",
            "whatsapp_template_name",
            "whatsapp_template_language",
            "whatsapp_template_status",
            "rate_limit_per_minute",
            "batch_size",
            "scheduled_at",
            "created_by",
            "started_at",
            "finished_at",
            "recipients_total",
            "recipients_pending",
            "recipients_sent",
            "recipients_failed",
            "recipients_skipped",
            "audience_preview",
            "draft_client_ids",
            "selected_count",
            "created_at",
            "updated_at",
        ]
        read_only_fields = [
            "status",
            "created_by",
            "started_at",
            "finished_at",
            "recipients_total",
            "recipients_pending",
            "recipients_sent",
            "recipients_failed",
            "recipients_skipped",
            "audience_preview",
            "created_at",
            "updated_at",
        ]

    def get_audience_preview(self, obj):
        request = self.context.get("request")
        if not request or request.query_params.get("include_preview") not in {"1", "true", "yes"}:
            return None
        return preview_campaign_audience(obj, actor=reader_actor(self.context))

    def get_draft_client_ids(self, obj):
        if obj.workspace is None or obj.status != OutreachCampaign.Statuses.DRAFT:
            return None
        if getattr(self.context.get("view"), "action", None) == "list":
            return None
        from apps.outreach.workspace import visible_draft_ids

        return visible_draft_ids(obj, reader_actor(self.context))

    def get_selected_count(self, obj):
        if obj.workspace is not None and obj.status == OutreachCampaign.Statuses.DRAFT:
            return len(obj.workspace["client_ids"])
        return getattr(obj, "recipients_total", None)

    def validate(self, attrs):
        attempted_state_fields = sorted(self.protected_state_fields.intersection((self.initial_data or {}).keys()))
        if attempted_state_fields:
            raise serializers.ValidationError(
                {
                    "detail": "Use outreach campaign action endpoints for campaign state changes.",
                    "fields": attempted_state_fields,
                }
            )
        business = attrs.get("business") or getattr(self.instance, "business", None)
        segment = attrs.get("segment") or getattr(self.instance, "segment", None)
        template = attrs.get("template") or getattr(self.instance, "template", None)
        message_text = attrs.get("message_text") or getattr(self.instance, "message_text", "")
        if segment and business and segment.business_id != business.id:
            raise serializers.ValidationError("Segment must belong to the selected business.")
        if template and business and template.business_id != business.id:
            raise serializers.ValidationError("Template must belong to the selected business.")
        if not message_text.strip():
            raise serializers.ValidationError("Message text is required.")
        try:
            unsupported = unsupported_template_variables(message_text)
        except ValueError as exc:
            raise serializers.ValidationError({"message_text": str(exc)}) from None
        if unsupported:
            raise serializers.ValidationError({"message_text": f"Unsupported variables: {', '.join(unsupported)}."})
        channel = attrs.get("channel") or getattr(self.instance, "channel", None)
        whatsapp_template_status = attrs.get("whatsapp_template_status") or getattr(self.instance, "whatsapp_template_status", OutreachCampaign.TemplateStatuses.NOT_REQUIRED)
        if channel == OutreachCampaign.Channels.WHATSAPP and whatsapp_template_status == OutreachCampaign.TemplateStatuses.NOT_REQUIRED:
            attrs["whatsapp_template_status"] = OutreachCampaign.TemplateStatuses.DRAFT
        rate_limit = attrs.get("rate_limit_per_minute", getattr(self.instance, "rate_limit_per_minute", 60))
        batch_size = attrs.get("batch_size", getattr(self.instance, "batch_size", 100))
        if rate_limit < 1 or rate_limit > 1000:
            raise serializers.ValidationError("Rate limit must be between 1 and 1000.")
        if batch_size < 1 or batch_size > 5000:
            raise serializers.ValidationError("Batch size must be between 1 and 5000.")
        return attrs


class ServiceCampaignSerializer(OutreachCampaignSerializer):
    class Meta(OutreachCampaignSerializer.Meta):
        fields = [field for field in OutreachCampaignSerializer.Meta.fields if field != "require_opt_in"]


class OutreachRecipientSerializer(ClientProjectionMixin, serializers.ModelSerializer):
    client_private_copies = ("recipient_id", "personalized_text", "error", "provider_result", "skipped_reason")
    client_name = serializers.CharField(source="client.full_name", read_only=True)
    client_phone = serializers.CharField(source="client.phone", read_only=True)
    notification_status = serializers.CharField(source="notification.status", read_only=True)
    protected_state_fields = {"status", "error", "error_code", "provider_result", "skipped_reason", "sent_at"}

    def validate_personalized_text(self, value):
        try:
            return validate_personalized_text(value)
        except ValueError as exc:
            raise serializers.ValidationError(str(exc)) from None

    class Meta:
        model = OutreachRecipient
        fields = [
            "id",
            "campaign",
            "business",
            "client",
            "client_name",
            "client_phone",
            "notification",
            "notification_status",
            "status",
            "recipient_id",
            "personalized_text",
            "error",
            "error_code",
            "provider_result",
            "skipped_reason",
            "sent_at",
            "created_at",
            "updated_at",
        ]
        read_only_fields = [
            "status",
            "error",
            "error_code",
            "provider_result",
            "skipped_reason",
            "sent_at",
            "client_name",
            "client_phone",
            "notification_status",
            "created_at",
            "updated_at",
        ]

    def validate(self, attrs):
        attempted_state_fields = sorted(self.protected_state_fields.intersection((self.initial_data or {}).keys()))
        if attempted_state_fields:
            raise serializers.ValidationError(
                {
                    "detail": "Use outreach delivery services for recipient state changes.",
                    "fields": attempted_state_fields,
                }
            )
        business = attrs.get("business") or getattr(self.instance, "business", None)
        campaign = attrs.get("campaign") or getattr(self.instance, "campaign", None)
        client = attrs.get("client") or getattr(self.instance, "client", None)
        notification = attrs.get("notification") or getattr(self.instance, "notification", None)
        if campaign and business and campaign.business_id != business.id:
            raise serializers.ValidationError("Campaign must belong to the selected business.")
        if any(candidate and candidate.workspace is not None for candidate in (campaign, getattr(self.instance, "campaign", None))):
            raise serializers.ValidationError("Recipients of service workspace campaigns are managed by the campaign.")
        if client and business and client.business_id != business.id:
            raise serializers.ValidationError("Client must belong to the selected business.")
        if notification and business and notification.business_id != business.id:
            raise serializers.ValidationError("Notification must belong to the selected business.")
        return attrs

    def to_representation(self, instance):
        data = super().to_representation(instance)
        data["error"] = sanitize_error_text(data.get("error"))
        data["provider_result"] = sanitize_error_payload(data.get("provider_result") or {})
        return data


class OutreachConsentSerializer(ClientProjectionMixin, serializers.ModelSerializer):
    client_private_copies = ("note", "evidence_json")
    client_name = serializers.CharField(source="client.full_name", read_only=True)
    client_phone = serializers.CharField(source="client.phone", read_only=True)

    class Meta:
        model = OutreachConsent
        fields = [
            "id",
            "business",
            "client",
            "client_name",
            "client_phone",
            "channel",
            "status",
            "source",
            "note",
            "evidence_json",
            "opted_in_at",
            "opted_out_at",
            "created_at",
            "updated_at",
        ]
        read_only_fields = ["created_at", "updated_at", "opted_in_at", "opted_out_at"]

    def validate(self, attrs):
        business = attrs.get("business") or getattr(self.instance, "business", None)
        client = attrs.get("client") or getattr(self.instance, "client", None)
        if client and business and client.business_id != business.id:
            raise serializers.ValidationError("Client must belong to the selected business.")
        return attrs

    def create(self, validated_data):
        self._stamp_status(validated_data)
        return super().create(validated_data)

    def update(self, instance, validated_data):
        self._stamp_status(validated_data)
        return super().update(instance, validated_data)

    def _stamp_status(self, validated_data):
        status = validated_data.get("status")
        if status == OutreachConsent.Statuses.OPTED_IN:
            validated_data["opted_in_at"] = timezone.now()
            validated_data["opted_out_at"] = None
        if status == OutreachConsent.Statuses.OPTED_OUT:
            validated_data["opted_out_at"] = timezone.now()
