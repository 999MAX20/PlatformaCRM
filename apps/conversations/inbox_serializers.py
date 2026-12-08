from rest_framework import serializers

from apps.bots.models import BotConversation, BotMessage
from apps.core.models import FileAttachment
from apps.core.serializers import FileAttachmentSerializer
from apps.integrations.sanitization import sanitize_config


def _attachments_for(serializer, obj, entity_type):
    cache_key = f"attachment_map:{entity_type}"
    attachment_map = serializer.context.get(cache_key)
    if attachment_map is None:
        parent_instance = getattr(serializer.parent, "instance", None)
        instances = list(parent_instance) if parent_instance is not None and not isinstance(parent_instance, (str, bytes)) else [obj]
        entity_ids = [str(instance.id) for instance in instances]
        business_ids = {
            getattr(instance, "business_id", None) or getattr(getattr(instance, "conversation", None), "business_id", None)
            for instance in instances
        }
        attachments = FileAttachment.objects.filter(
            business_id__in={business_id for business_id in business_ids if business_id},
            entity_type=entity_type,
            entity_id__in=entity_ids,
        )
        attachment_map = {}
        for attachment in attachments:
            attachment_map.setdefault((attachment.business_id, attachment.entity_id), []).append(attachment)
        serializer.context[cache_key] = attachment_map
    business_id = getattr(obj, "business_id", None) or obj.conversation.business_id
    return attachment_map.get((business_id, str(obj.id)), [])


class InboxMessageSerializer(serializers.ModelSerializer):
    attachments = serializers.SerializerMethodField()
    inbound_media = serializers.SerializerMethodField()

    class Meta:
        model = BotMessage
        fields = [
            "id",
            "conversation",
            "direction",
            "sender_type",
            "text",
            "external_message_id",
            "payload_json",
            "error_text",
            "status",
            "delivery_attempts",
            "delivery_max_attempts",
            "delivery_next_retry_at",
            "sent_at",
            "delivered_at",
            "read_at",
            "created_at",
            "attachments",
            "inbound_media",
        ]
        read_only_fields = fields

    def get_attachments(self, obj):
        attachments = _attachments_for(self, obj, "bot_message")
        return FileAttachmentSerializer(attachments, many=True, context=self.context).data

    def get_inbound_media(self, obj):
        media = (obj.payload_json or {}).get("inbound_media")
        if not isinstance(media, dict):
            return None
        return {key: media[key] for key in ("kind", "status", "text") if key in media}

    def to_representation(self, instance):
        data = super().to_representation(instance)
        data["payload_json"] = sanitize_config(data.get("payload_json") or {})
        data["payload_json"].pop("booking_contact_encrypted", None)
        data["payload_json"].pop("inbound_media", None)
        return data


class InboxConversationSerializer(serializers.ModelSerializer):
    ai_safety = serializers.SerializerMethodField()
    business_name = serializers.CharField(source="business.name", read_only=True)
    bot_name = serializers.CharField(source="bot.name", read_only=True)
    client_name = serializers.CharField(source="client.full_name", read_only=True)
    client_phone = serializers.CharField(source="client.phone", read_only=True)
    assigned_to_email = serializers.CharField(source="assigned_to.email", read_only=True)
    last_message = serializers.SerializerMethodField()
    attachments = serializers.SerializerMethodField()

    class Meta:
        model = BotConversation
        fields = [
            "id",
            "public_id",
            "business",
            "business_name",
            "bot",
            "bot_name",
            "channel",
            "external_user_id",
            "external_thread_id",
            "client",
            "client_name",
            "client_phone",
            "lead",
            "deal",
            "assigned_to",
            "assigned_to_email",
            "status",
            "is_archived",
            "priority",
            "bot_enabled",
            "handoff_required",
            "handoff_reason",
            "handoff_resume_started_at",
            "ai_resume_at",
            "ai_safety",
            "last_message_at",
            "last_inbound_at",
            "last_outbound_at",
            "unread_count",
            "metadata_json",
            "last_message",
            "attachments",
            "created_at",
            "updated_at",
        ]
        read_only_fields = fields

    def get_ai_safety(self, obj):
        from apps.bots.safety_policy import safety_policy
        from apps.bots.safety_state import usage
        state = obj.ai_safety_state or {}
        count = state.get("off_topic_count", 0)
        return {**usage(obj), "reason": state.get("reason", ""),
                "off_topic": bool(count and count >= safety_policy(obj.bot)["off_topic_handoff_after"])}

    def get_last_message(self, obj):
        if hasattr(obj, "latest_message_id"):
            if obj.latest_message_id is None:
                return None
            return {
                "id": obj.latest_message_id,
                "direction": obj.latest_message_direction,
                "sender_type": obj.latest_message_sender_type,
                "text": obj.latest_message_text,
                "media_kind": getattr(obj, "latest_message_media_kind", None),
                "status": obj.latest_message_status,
                "created_at": obj.latest_message_created_at,
            }
        message = obj.messages.order_by("-created_at", "-id").first()
        if message is None:
            return None
        return {
            "id": message.id,
            "direction": message.direction,
            "sender_type": message.sender_type,
            "text": message.text,
            "media_kind": ((message.payload_json or {}).get("inbound_media") or {}).get("kind"),
            "status": message.status,
            "created_at": message.created_at,
        }

    def get_attachments(self, obj):
        attachments = _attachments_for(self, obj, "bot_conversation")
        return FileAttachmentSerializer(attachments, many=True, context=self.context).data

    def to_representation(self, instance):
        data = super().to_representation(instance)
        data["metadata_json"] = sanitize_config(data.get("metadata_json") or {})
        data["metadata_json"].pop("customer_appointment_change", None)
        from apps.conversations.inbox_context import inbox_list_link_visibility, readable_inbox_links
        from apps.conversations.read_results import METADATA_REFERENCES, project_inbox_metadata

        actor = getattr(self.context.get("request"), "user", None) or self.context.get("actor")
        parent_instances = getattr(self.parent, "instance", None)
        if parent_instances is not None:
            cache_key = "inbox_link_visibility"
            if cache_key not in self.context:
                self.context[cache_key] = inbox_list_link_visibility(list(parent_instances), actor=actor)
            visible = {key: getattr(instance, key) if getattr(instance, f"{key}_id") in
                       self.context[cache_key].get((instance.business_id, key), set()) else None
                       for key in ("client", "lead", "deal")}
        else:
            visible = readable_inbox_links(instance, actor)
        for relation, entity in visible.items():
            if entity is None:
                data[relation] = None
        if visible["client"] is None:
            data["client_name"] = ""
            data["client_phone"] = ""
        if any(section in data["metadata_json"] for section in METADATA_REFERENCES):
            visibility = self.context.get("inbox_link_visibility")
            if visibility is None:
                visibility = inbox_list_link_visibility([instance], actor=actor)
            data["metadata_json"] = project_inbox_metadata(data["metadata_json"], business_id=instance.business_id, visibility=visibility)
        return data


class InboxAssignSerializer(serializers.Serializer):
    user_id = serializers.IntegerField(required=False, allow_null=True)


class InboxHandoffSerializer(serializers.Serializer):
    reason = serializers.CharField(required=False, allow_blank=True)


class InboxAIStateSerializer(serializers.Serializer):
    bot_enabled = serializers.BooleanField()


class InboxCloseSerializer(serializers.Serializer):
    reason = serializers.CharField(required=False, allow_blank=True)


class InboxPrioritySerializer(serializers.Serializer):
    priority = serializers.ChoiceField(choices=["low", "normal", "high", "urgent"])


class InboxRetryMessageSerializer(serializers.Serializer):
    message_id = serializers.IntegerField()


class InboxOutboundMessageSerializer(serializers.Serializer):
    text = serializers.CharField(required=True, allow_blank=False, trim_whitespace=True)
    sender_type = serializers.ChoiceField(choices=["manager"], default="manager")


class InboxCreateTaskSerializer(serializers.Serializer):
    title = serializers.CharField(required=False, allow_blank=True, max_length=255)
    description = serializers.CharField(required=False, allow_blank=True)
    priority = serializers.ChoiceField(choices=["low", "normal", "high", "urgent"], default="normal")
    due_at = serializers.DateTimeField(required=False, allow_null=True)


class InboxCreateAppointmentSerializer(serializers.Serializer):
    branch_id = serializers.IntegerField(required=False, allow_null=True)
    service_id = serializers.IntegerField(required=True)
    resource_id = serializers.IntegerField(required=False, allow_null=True)
    start_at = serializers.DateTimeField(required=True)
    notes = serializers.CharField(required=False, allow_blank=True)


class InboxLinkLeadSerializer(serializers.Serializer):
    lead_id = serializers.IntegerField(required=True)


class InboxLinkClientSerializer(serializers.Serializer):
    client_id = serializers.IntegerField(required=True)
    confirmation_token = serializers.CharField(required=False, allow_blank=True, max_length=512)


class InboxLinkDealSerializer(serializers.Serializer):
    deal_id = serializers.IntegerField(required=True)


class InboxCreateClientSerializer(serializers.Serializer):
    full_name = serializers.CharField(required=False, allow_blank=True, max_length=255)
    phone = serializers.CharField(required=False, allow_blank=True, max_length=64)
    email = serializers.EmailField(required=False, allow_blank=True)
    notes = serializers.CharField(required=False, allow_blank=True, max_length=2000)
    force_create = serializers.BooleanField(required=False, default=False)


class InboxCreateLeadSerializer(serializers.Serializer):
    message = serializers.CharField(required=False, allow_blank=True)


class InboxCreateDealSerializer(serializers.Serializer):
    title = serializers.CharField(required=False, allow_blank=True, max_length=255)
    amount = serializers.DecimalField(required=False, max_digits=12, decimal_places=2)
    currency = serializers.CharField(required=False, allow_blank=True, max_length=8, default="KZT")


class InboxRunPipelineSerializer(serializers.Serializer):
    confirmed_actions = serializers.ListField(child=serializers.ChoiceField(choices=["create_lead", "create_deal", "create_task"]), allow_empty=False)
    preview_id = serializers.CharField(required=False)
    use_ai_qualification = serializers.BooleanField(required=False, default=True)
    apply_ai_decisions = serializers.BooleanField(required=False, default=True)
    create_lead = serializers.BooleanField(required=False, default=True)
    create_deal = serializers.BooleanField(required=False, default=True)
    create_task = serializers.BooleanField(required=False, default=True)
    lead_message = serializers.CharField(required=False, allow_blank=True)
    deal_title = serializers.CharField(required=False, allow_blank=True, max_length=255)
    deal_amount = serializers.DecimalField(required=False, max_digits=12, decimal_places=2, default=0)
    deal_currency = serializers.CharField(required=False, allow_blank=True, max_length=8, default="KZT")
    task_title = serializers.CharField(required=False, allow_blank=True, max_length=255)
    task_description = serializers.CharField(required=False, allow_blank=True)
    task_priority = serializers.ChoiceField(choices=["low", "normal", "high", "urgent"], default="normal")
    task_due_at = serializers.DateTimeField(required=False, allow_null=True)

    def validate(self, attrs):
        selected = {action for action in ("create_lead", "create_deal", "create_task") if attrs[action]}
        if selected != set(attrs["confirmed_actions"]):
            raise serializers.ValidationError({"confirmed_actions": "Confirm exactly the selected CRM actions."})
        if attrs["use_ai_qualification"] and not attrs.get("preview_id"):
            raise serializers.ValidationError({"preview_id": "Review the AI proposal before confirming."})
        return attrs
