from rest_framework import serializers
from django.db import transaction

from apps.core.security_config import has_strong_shared_secret
from apps.bots.models import Bot, BotChannel, BotConversation, BotMessage
from apps.bots.lifecycle import create_bot_channel, get_bot_readiness
from apps.bots.inbox_service import register_bot_message
from apps.billing.models import UsageCounter
from apps.billing.entitlements import EntitlementMetrics, assert_entitlement_allows
from apps.billing.usage import increment_usage
from apps.clients.models import Client
from apps.conversations.auto_pipeline import maybe_run_auto_pipeline
from apps.conversations.message_history import InboundMessageSerializerMixin
from apps.outreach.consent import payload_has_explicit_consent
from apps.outreach.models import OutreachCampaign
from apps.outreach.services import record_explicit_consent
from apps.integrations.sanitization import sanitize_config, sensitive_config_paths
from apps.integrations.channel_boundary import validate_channel_public_write
from apps.integrations.crm_mapping import record_message_received_event
from apps.leads.models import Lead


class StarterProfileSerializer(serializers.Serializer):
    role_description = serializers.CharField(max_length=6000)
    system_prompt = serializers.CharField(max_length=6000)
    rules = serializers.ListField(child=serializers.CharField(max_length=6000), allow_empty=False, max_length=30)
    handoff = serializers.ListField(child=serializers.CharField(max_length=6000), allow_empty=False, max_length=30)


class BotSerializer(serializers.ModelSerializer):
    readiness = serializers.SerializerMethodField()
    scenario = serializers.ChoiceField(choices=Bot.Scenarios.choices, required=False)
    starter_profile = StarterProfileSerializer(required=False, write_only=True)

    def validate(self, attrs):
        if "starter_profile" in attrs and (self.instance is not None or attrs.get("scenario") != Bot.Scenarios.INBOX):
            raise serializers.ValidationError({"starter_profile": "Only new inbox agents accept a starter profile."})
        request = self.context.get("request")
        if request and ("settings_json" in attrs or self.instance is None):
            from apps.branches.bot_context import validate_agent_branches
            business = attrs.get("business") or getattr(self.instance, "business", None)
            if business:
                validate_agent_branches(business, attrs.get("settings_json", {}), request.user)
        return attrs

    def validate_settings_json(self, value):
        from apps.bots.ai_settings import validate_ai_settings
        value = validate_ai_settings(value)
        if self.context.get("request"):
            current = self.instance.settings_json if self.instance else {}
            if value.get("_appointment_change_actor_id") != current.get("_appointment_change_actor_id") or any(
                value.get(key) and not current.get(key) for key in ("auto_reschedule", "auto_cancel")
            ):
                raise serializers.ValidationError("Use agent configuration to authorize automatic appointment changes.")
            if (value.get("_availability_actor_id") != current.get("_availability_actor_id")
                    or value.get("view_availability") and not current.get("view_availability")):
                raise serializers.ValidationError("Use agent configuration to authorize availability.")
            if value.get("_automatic_actor_id") != current.get("_automatic_actor_id"):
                raise serializers.ValidationError("Automatic consent must be saved through agent configuration.")
            if (value.get("auto_crm_pipeline") or {}).get("creation_policy") == "automatic" and (current.get("auto_crm_pipeline") or {}).get("creation_policy") != "automatic":
                raise serializers.ValidationError("Use agent configuration to enable automatic creation.")
            incoming = value.get("auto_crm_pipeline") or {}
            previous = current.get("auto_crm_pipeline") or {}
            for field in ("task_creation_policy", "appointment_creation_policy"):
                if incoming.get(field) == "automatic" and previous.get(field, previous.get("creation_policy")) != "automatic":
                    raise serializers.ValidationError("Use agent configuration to enable automatic creation.")
        return value

    class Meta:
        model = Bot
        fields = [
            "id",
            "business",
            "name",
            "scenario",
            "status",
            "default_language",
            "settings_json",
            "starter_profile",
            "readiness",
            "created_at",
            "updated_at",
        ]
        read_only_fields = ["readiness", "created_at", "updated_at"]

    def get_readiness(self, instance):
        return get_bot_readiness(instance, include_diagnostics=True,
                                 cache=self.context.setdefault("_readiness", {}) if self.parent else None)


class EnsureBotChannelSerializer(serializers.Serializer):
    channel = serializers.ChoiceField(choices=BotChannel.Channels.choices)


class AgentPreviewMessageSerializer(serializers.Serializer):
    direction = serializers.ChoiceField(choices=["inbound", "outbound"])
    # Admission enforces the same per-agent limit as Inbox (up to 8,000).
    text = serializers.CharField(max_length=8000)


class AgentPreviewSerializer(serializers.Serializer):
    messages = AgentPreviewMessageSerializer(many=True, allow_empty=False, max_length=48)
    booking_offer_token = serializers.CharField(required=False, max_length=12000)
    session_token = serializers.CharField(required=False, max_length=6000)

    def validate_messages(self, messages):
        if messages[-1]["direction"] != "inbound":
            raise serializers.ValidationError("The last message must be from the test customer.")
        return messages

    def validate(self, attrs):
        if not attrs.get("session_token") and len(attrs["messages"]) > 16:
            raise serializers.ValidationError({"messages": "Start a new test dialogue with at most 16 messages."})
        return attrs


class BotChannelSerializer(serializers.ModelSerializer):
    def create(self, validated_data):
        return create_bot_channel(validated_data=validated_data)

    class Meta:
        model = BotChannel
        fields = [
            "id",
            "bot",
            "channel",
            "status",
            "external_id",
            "public_token",
            "config_json",
            "created_at",
            "updated_at",
        ]
        read_only_fields = ["public_token", "created_at", "updated_at"]

    def to_representation(self, instance):
        data = super().to_representation(instance)
        data["config_json"] = sanitize_config(data.get("config_json") or {})
        return data

    def validate_config_json(self, value):
        if value in (None, ""):
            return {}
        if not isinstance(value, dict):
            raise serializers.ValidationError("Channel config must be an object.")
        if sensitive_config_paths(value):
            raise serializers.ValidationError(
                "Credentials are not allowed in channel config. Use the dedicated channel configuration action."
            )
        return value

    def validate(self, attrs):
        attrs = super().validate(attrs)
        attrs = validate_channel_public_write(attrs, self.instance)
        bot = attrs.get("bot") or getattr(self.instance, "bot", None)
        channel = attrs.get("channel") or getattr(self.instance, "channel", None)
        if self.instance is None and attrs.get("status") == BotChannel.Statuses.ACTIVE:
            raise serializers.ValidationError({"status": "Create the channel as a draft and validate the provider before enabling it."})
        if bot and channel in {
            BotChannel.Channels.TELEGRAM,
            BotChannel.Channels.WHATSAPP,
            BotChannel.Channels.INSTAGRAM,
        }:
            duplicate = BotChannel.objects.filter(bot__business=bot.business, channel=channel).exclude(bot__settings_json__has_key="_deleted_at")
            if self.instance is not None:
                duplicate = duplicate.exclude(pk=self.instance.pk)
            if duplicate.exists():
                raise serializers.ValidationError(
                    {"channel": "This messenger account is already assigned to another AI agent in the business."}
                )
        return attrs


class TelegramChannelConfigSerializer(serializers.Serializer):
    bot_token = serializers.CharField(required=False, allow_blank=True, trim_whitespace=True)
    webhook_secret = serializers.CharField(required=False, allow_blank=True, trim_whitespace=True)

    def validate_webhook_secret(self, value):
        if value and not has_strong_shared_secret(value):
            raise serializers.ValidationError("Telegram webhook secret must be a unique high-entropy 32+ character value.")
        return value


class TelegramSetWebhookSerializer(serializers.Serializer):
    webhook_url = serializers.URLField(required=True)


class WhatsAppChannelConfigSerializer(serializers.Serializer):
    provider_mode = serializers.ChoiceField(choices=["mock", "meta_cloud", "disabled"], required=False)
    webhook_secret = serializers.CharField(required=False, allow_blank=True, trim_whitespace=True)
    phone_number_id = serializers.CharField(required=False, allow_blank=True, trim_whitespace=True)
    access_token = serializers.CharField(required=False, allow_blank=True, trim_whitespace=True)
    business_account_id = serializers.CharField(required=False, allow_blank=True, trim_whitespace=True)
    display_phone_number = serializers.CharField(required=False, allow_blank=True, trim_whitespace=True)

    def validate_webhook_secret(self, value):
        if value and not has_strong_shared_secret(value):
            raise serializers.ValidationError("WhatsApp webhook secret must be a unique high-entropy 32+ character value.")
        return value


class InstagramChannelConfigSerializer(serializers.Serializer):
    provider_mode = serializers.ChoiceField(choices=["mock", "meta_graph", "disabled"], required=False)
    instagram_user_id = serializers.CharField(required=False, allow_blank=True, trim_whitespace=True)
    access_token = serializers.CharField(required=False, allow_blank=True, trim_whitespace=True)
    page_id = serializers.CharField(required=False, allow_blank=True, trim_whitespace=True)
    username = serializers.CharField(required=False, allow_blank=True, trim_whitespace=True)


class BotConversationSerializer(serializers.ModelSerializer):
    class Meta:
        model = BotConversation
        fields = [
            "id",
            "business",
            "bot",
            "public_id",
            "channel",
            "external_user_id",
            "external_thread_id",
            "client",
            "lead",
            "deal",
            "assigned_to",
            "status",
            "priority",
            "bot_enabled",
            "handoff_required",
            "handoff_reason",
            "close_reason",
            "last_message_at",
            "last_inbound_at",
            "last_outbound_at",
            "unread_count",
            "metadata_json",
            "is_archived",
            "archived_at",
            "archived_by",
            "archive_reason",
            "created_at",
            "updated_at",
        ]
        read_only_fields = [
            "public_id",
            "client",
            "lead",
            "deal",
            "assigned_to",
            "status",
            "priority",
            "bot_enabled",
            "handoff_required",
            "handoff_reason",
            "close_reason",
            "last_message_at",
            "last_inbound_at",
            "last_outbound_at",
            "unread_count",
            "metadata_json",
            "is_archived",
            "archived_at",
            "archived_by",
            "archive_reason",
            "created_at",
            "updated_at",
        ]

    def validate(self, attrs):
        business = attrs.get("business") or getattr(self.instance, "business", None)
        bot = attrs.get("bot") or getattr(self.instance, "bot", None)
        client = attrs.get("client") or getattr(self.instance, "client", None)
        lead = attrs.get("lead") or getattr(self.instance, "lead", None)
        deal = attrs.get("deal") or getattr(self.instance, "deal", None)
        assigned_to = attrs.get("assigned_to") or getattr(self.instance, "assigned_to", None)

        if bot and bot.scenario != "inbox":
            raise serializers.ValidationError("Customer conversations require an inbox agent.")
        if business and bot and bot.business_id != business.id:
            raise serializers.ValidationError("Bot must belong to the selected business.")
        if business and client and client.business_id != business.id:
            raise serializers.ValidationError("Client must belong to the selected business.")
        if business and lead and lead.business_id != business.id:
            raise serializers.ValidationError("Lead must belong to the selected business.")
        if business and deal and deal.business_id != business.id:
            raise serializers.ValidationError("Deal must belong to the selected business.")
        if business and assigned_to and not business.members.filter(user=assigned_to, is_active=True).exists():
            raise serializers.ValidationError("Assigned user must be an active member of the selected business.")
        return attrs

    def to_representation(self, instance):
        data = super().to_representation(instance)
        data["metadata_json"] = sanitize_config(data.get("metadata_json") or {})
        data["metadata_json"].pop("customer_appointment_change", None)
        return data

    def create(self, validated_data):
        business = validated_data["business"]
        assert_entitlement_allows(business, EntitlementMetrics.CONVERSATIONS)
        conversation = super().create(validated_data)
        increment_usage(conversation.business, UsageCounter.Metrics.CONVERSATIONS)
        return conversation


class BotMessageSerializer(InboundMessageSerializerMixin, serializers.ModelSerializer):
    input_fields = InboundMessageSerializerMixin.input_fields | {"direction"}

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
        ]
        read_only_fields = [
            "external_message_id", "payload_json", "error_text", "status",
            "sent_at", "delivered_at", "read_at",
            "created_at",
            "delivery_attempts",
            "delivery_max_attempts",
            "delivery_next_retry_at",
        ]
        extra_kwargs = {
            "external_message_id": {"required": False, "allow_blank": True},
        }
        validators = []

    @transaction.atomic
    def create(self, validated_data):
        message = super().create(validated_data)
        register_bot_message(message)
        return message

    def validate_direction(self, value):
        if value == BotMessage.Directions.OUTBOUND:
            raise serializers.ValidationError("Use the inbox send-message action for outbound delivery.")
        return value

    def to_representation(self, instance):
        data = super().to_representation(instance)
        data["payload_json"] = sanitize_config(data.get("payload_json") or {})
        data["payload_json"].pop("booking_contact_encrypted", None)
        return data


class PublicWebsiteChatChannelSerializer(serializers.Serializer):
    bot_name = serializers.CharField(source="bot.name")
    channel = serializers.CharField()
    status = serializers.CharField()
    default_language = serializers.CharField(source="bot.default_language")


class PublicWebsiteChatConversationCreateSerializer(serializers.Serializer):
    full_name = serializers.CharField(required=False, allow_blank=True, max_length=255)
    phone = serializers.CharField(required=False, allow_blank=True, max_length=32)
    email = serializers.EmailField(required=False, allow_blank=True)
    message = serializers.CharField(required=True, allow_blank=False)
    external_user_id = serializers.CharField(required=False, allow_blank=True, max_length=255)
    marketing_consent = serializers.BooleanField(required=False, default=False)
    outreach_consent = serializers.BooleanField(required=False, default=False)
    newsletter_consent = serializers.BooleanField(required=False, default=False)
    whatsapp_consent = serializers.BooleanField(required=False, default=False)

    def create(self, validated_data):
        channel = self.context["channel"]
        business = channel.bot.business
        assert_entitlement_allows(business, EntitlementMetrics.CONVERSATIONS)
        full_name = validated_data.get("full_name") or "Website visitor"
        phone = validated_data.get("phone", "")
        email = validated_data.get("email", "")
        message = validated_data["message"]
        client = None
        lead = None

        if phone or email:
            client = self._get_or_create_client(business, full_name, phone, email, bot=channel.bot)
            # A website conversation is intake, not staff confirmation of a Lead.

        conversation = BotConversation.objects.create(
            business=business,
            bot=channel.bot,
            channel=BotConversation.Channels.WEBSITE,
            external_user_id=validated_data.get("external_user_id") or "",
            client=client,
            lead=lead,
        )
        increment_usage(business, UsageCounter.Metrics.CONVERSATIONS)
        bot_message = BotMessage.objects.create(
            conversation=conversation,
            direction=BotMessage.Directions.INBOUND,
            sender_type=BotMessage.SenderTypes.CLIENT,
            text=message,
            payload_json={
                "full_name": full_name,
                "phone": phone,
                "email": email,
                "source": "website_chat",
            },
        )
        register_bot_message(bot_message)
        maybe_run_auto_pipeline(conversation=conversation, message=bot_message, channel=channel)
        conversation.refresh_from_db()
        client = conversation.client
        if client is not None and phone and payload_has_explicit_consent(validated_data, channel=OutreachCampaign.Channels.WHATSAPP):
            record_explicit_consent(
                client=client,
                channel=OutreachCampaign.Channels.WHATSAPP,
                source="website_chat",
                note="Explicit website chat consent.",
                evidence={"fields": {key: validated_data.get(key) for key in ["marketing_consent", "outreach_consent", "newsletter_consent", "whatsapp_consent"]}},
            )
        record_message_received_event(conversation=conversation, message=bot_message, provider=BotConversation.Channels.WEBSITE)
        return {"conversation": conversation, "message": bot_message, "client": conversation.client, "lead": conversation.lead}

    def _get_or_create_client(self, business, full_name, phone, email, *, bot=None):
        queryset = Client.objects.filter(business=business)
        client = None
        if email:
            client = queryset.filter(email=email).first()
        if client is None and phone:
            client = queryset.filter(phone=phone).first()
        if client:
            # Contact capture is not staff approval to alter an existing client.
            return client
        # Explicit controlled mode creates through the guarded pipeline after intake.
        # This public form must not bypass a disabled client capability or revoked actor.
        if bot and "creation_policy" in ((bot.settings_json or {}).get("auto_crm_pipeline") or {}):
            return None
        return Client.objects.create(
            business=business,
            full_name=full_name,
            phone=phone,
            email=email,
            source=Client.Sources.WEBSITE,
        )


class PublicWebsiteChatMessageCreateSerializer(serializers.Serializer):
    message = serializers.CharField(required=True, allow_blank=False)
    external_user_id = serializers.CharField(required=False, allow_blank=True, max_length=255)

    def create(self, validated_data):
        conversation = self.context["conversation"]
        assert_entitlement_allows(conversation.business, EntitlementMetrics.BOT_MESSAGES)
        if validated_data.get("external_user_id") and not conversation.external_user_id:
            conversation.external_user_id = validated_data["external_user_id"]
            conversation.save(update_fields=["external_user_id", "updated_at"])
        bot_message = BotMessage.objects.create(
            conversation=conversation,
            direction=BotMessage.Directions.INBOUND,
            sender_type=BotMessage.SenderTypes.CLIENT,
            text=validated_data["message"],
            payload_json={"source": "website_chat"},
        )
        register_bot_message(bot_message)
        channel = BotChannel.objects.filter(bot=conversation.bot, channel=BotChannel.Channels.WEBSITE).first()
        maybe_run_auto_pipeline(conversation=conversation, message=bot_message, channel=channel)
        record_message_received_event(conversation=conversation, message=bot_message, provider=BotConversation.Channels.WEBSITE)
        return bot_message
