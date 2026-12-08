from urllib.parse import urlparse

from django.conf import settings
from django.db import transaction
from django.utils import timezone
from rest_framework import serializers

from apps.businesses.models import Business
from apps.bots.models import BotChannel
from apps.integrations.connectors import available_connector_capabilities, create_or_update_credential, defaults_for_provider
from apps.integrations.channel_boundary import assert_generic_credential_write_allowed, lock_channel_business, validate_connector_public_write
from apps.integrations.models import (
    ApiToken,
    BusinessConnector,
    BusinessEvent,
    ConnectorCredential,
    ConnectorSyncRun,
    IntegrationEventLog,
    WebhookDeliveryLog,
    WebhookEndpoint,
)
from apps.integrations.moysklad.inventory import OWNED_CONFIG_KEYS
from apps.integrations.sanitization import sanitize_config, sanitize_error_text, sensitive_config_paths
from apps.integrations.webhooks import validate_outbound_webhook_url
from apps.integrations.whatsapp.base import build_whatsapp_provider_decision


API_TOKEN_ALLOWED_SCOPES = {"clients:read"}
API_TOKEN_DEFAULT_LIFETIME_DAYS = 90
API_TOKEN_MAX_LIFETIME_DAYS = 90


def _url_origin(value):
    parsed = urlparse(str(value or "").strip())
    if parsed.scheme not in {"http", "https"} or not parsed.hostname:
        return ""
    port = f":{parsed.port}" if parsed.port else ""
    return f"{parsed.scheme}://{parsed.hostname.lower()}{port}"


def _allowed_redirect_origins():
    return {
        origin.rstrip("/")
        for origin in [*getattr(settings, "CORS_ALLOWED_ORIGINS", []), *getattr(settings, "CSRF_TRUSTED_ORIGINS", [])]
        if origin
    }


def validate_oauth_redirect_uri(value):
    parsed = urlparse(str(value or "").strip())
    if parsed.scheme not in {"http", "https"} or not parsed.hostname:
        raise serializers.ValidationError("OAuth redirect_uri must be an absolute http or https URL.")
    hostname = parsed.hostname.lower()
    if parsed.username or parsed.password or parsed.fragment:
        raise serializers.ValidationError("OAuth redirect_uri must not include credentials or a fragment.")
    if settings.DEBUG and parsed.scheme == "http" and hostname in {"localhost", "127.0.0.1"}:
        return str(value).strip()
    if parsed.scheme != "https":
        raise serializers.ValidationError("OAuth redirect_uri must use https outside local development.")
    if _url_origin(value) not in _allowed_redirect_origins():
        raise serializers.ValidationError("OAuth redirect_uri origin is not allowed.")
    return str(value).strip()


class IntegrationEventLogSerializer(serializers.ModelSerializer):
    business_name = serializers.CharField(source="business.name", read_only=True)

    class Meta:
        model = IntegrationEventLog
        fields = [
            "id",
            "business",
            "business_name",
            "provider",
            "channel",
            "direction",
            "payload_json",
            "status",
            "error",
            "created_at",
        ]
        read_only_fields = fields

    def to_representation(self, instance):
        data = super().to_representation(instance)
        data["payload_json"] = sanitize_config(data.get("payload_json") or {})
        data["error"] = sanitize_error_text(data.get("error"))
        return data


class BusinessConnectorSerializer(serializers.ModelSerializer):
    business_name = serializers.CharField(source="business.name", read_only=True)
    created_by_email = serializers.EmailField(source="created_by.email", read_only=True)
    credentials_count = serializers.SerializerMethodField()

    class Meta:
        model = BusinessConnector
        fields = [
            "id",
            "business",
            "business_name",
            "provider",
            "capability",
            "name",
            "status",
            "auth_type",
            "config_json",
            "scopes_json",
            "last_sync_at",
            "next_sync_at",
            "last_error",
            "connected_at",
            "created_by",
            "created_by_email",
            "credentials_count",
            "created_at",
            "updated_at",
        ]
        read_only_fields = [
            "status",
            "last_sync_at",
            "next_sync_at",
            "last_error",
            "connected_at",
            "created_by",
            "created_by_email",
            "credentials_count",
            "created_at",
            "updated_at",
        ]

    def validate_scopes_json(self, value):
        if value in (None, ""):
            return []
        if not isinstance(value, list):
            raise serializers.ValidationError("Scopes must be a list.")
        return value

    def get_credentials_count(self, obj):
        value = getattr(obj, "credentials_count", None)
        if value is not None:
            return value
        return obj.credentials.count()

    def to_representation(self, instance):
        data = super().to_representation(instance)
        data["config_json"] = sanitize_config(data.get("config_json") or {})
        if instance.provider == BusinessConnector.Providers.MOYSKLAD:
            for key in OWNED_CONFIG_KEYS:
                data["config_json"].pop(key, None)
        data["last_error"] = sanitize_error_text(data.get("last_error"))
        return data

    def validate_config_json(self, value):
        if value in (None, ""):
            return {}
        if not isinstance(value, dict):
            raise serializers.ValidationError("Connector config must be an object.")
        if sensitive_config_paths(value):
            raise serializers.ValidationError(
                "Credentials are not allowed in connector config. Store them through the encrypted credentials endpoint."
            )
        return value

    def validate(self, attrs):
        provider = attrs.get("provider") or getattr(self.instance, "provider", None)
        if provider == BusinessConnector.Providers.MOYSKLAD and OWNED_CONFIG_KEYS.intersection(attrs.get("config_json") or {}):
            raise serializers.ValidationError({"config_json": "Inventory snapshots are managed by the integration."})
        attrs = validate_connector_public_write(attrs, self.instance)
        defaults = defaults_for_provider(provider)
        if self.instance is None:
            attrs.setdefault("capability", defaults["capability"])
            attrs.setdefault("auth_type", defaults["auth_type"])
        return attrs

    @transaction.atomic
    def update(self, instance, validated_data):
        lock_channel_business(instance.business_id)
        instance = BusinessConnector.objects.select_for_update().get(pk=instance.pk)
        validated_data = validate_connector_public_write(dict(validated_data), instance)
        if instance.provider == BusinessConnector.Providers.MOYSKLAD and "config_json" in validated_data:
            current = instance.config_json or {}
            validated_data["config_json"].update({key: current[key] for key in OWNED_CONFIG_KEYS if key in current})
        # Do not overwrite server-owned setup fields from a stale GET/PUT echo.
        for field, value in validated_data.items():
            setattr(instance, field, value)
        if validated_data:
            instance.save(update_fields=[*validated_data, "updated_at"])
        return instance


class WhatsAppConnectionRequestSerializer(serializers.Serializer):
    business = serializers.PrimaryKeyRelatedField(queryset=Business.objects.all())
    company_name = serializers.CharField(max_length=160, allow_blank=False)
    phone_number = serializers.CharField(max_length=48, allow_blank=False)
    contact_person = serializers.CharField(max_length=120, allow_blank=True, required=False)
    preferred_method = serializers.ChoiceField(
        choices=["not_sure", "meta_cloud", "360dialog", "twilio"],
        default="not_sure",
    )
    monthly_messages = serializers.IntegerField(min_value=0, max_value=500000, required=False, default=0)
    has_meta_assets = serializers.BooleanField(required=False, default=False)
    internal_notes = serializers.CharField(max_length=1000, allow_blank=True, required=False)
    comment = serializers.CharField(max_length=1000, allow_blank=True, required=False)

    def validate_phone_number(self, value):
        clean = value.strip()
        if len(clean) < 7:
            raise serializers.ValidationError("WhatsApp number is too short.")
        return clean

    def validate(self, attrs):
        forbidden = ("token", "secret", "password", "webhook", "verify_token", "access_token", "client_secret")
        combined = " ".join(str(value).lower() for value in attrs.values())
        if any(word in combined for word in forbidden):
            raise serializers.ValidationError("Do not send provider secrets in merchant connection requests.")
        return attrs

    def build_config(self):
        decision = build_whatsapp_provider_decision(
            self.validated_data.get("preferred_method"),
            self.validated_data.get("monthly_messages"),
            self.validated_data.get("has_meta_assets"),
        )
        return {
            "request_type": "whatsapp_connection_request",
            "request_status": decision.status,
            "requested_from_ui": True,
            "provider_ready": [
                "meta_cloud_placeholder",
                "twilio_placeholder",
                "360dialog_placeholder",
            ],
            "provider_decision": decision.__dict__,
            "form": {
                "company_name": self.validated_data["company_name"],
                "phone_number": self.validated_data["phone_number"],
                "contact_person": self.validated_data.get("contact_person", ""),
                "preferred_method": self.validated_data.get("preferred_method", "not_sure"),
                "monthly_messages": self.validated_data.get("monthly_messages", 0),
                "has_meta_assets": self.validated_data.get("has_meta_assets", False),
                "comment": self.validated_data.get("comment", ""),
            },
            "support": {
                "internal_notes": self.validated_data.get("internal_notes", ""),
                "next_step": decision.next_step,
            },
        }


class WhatsAppEmbeddedSignupStartSerializer(serializers.Serializer):
    business = serializers.PrimaryKeyRelatedField(queryset=Business.objects.all())
    bot_channel = serializers.PrimaryKeyRelatedField(queryset=BotChannel.objects.select_related("bot", "bot__business"), required=False, allow_null=True)
    redirect_uri = serializers.URLField(required=False, allow_blank=True)
    onboarding_mode = serializers.ChoiceField(choices=("cloud", "coexistence"), default="cloud")
    expected_phone = serializers.RegexField(r"^\+[1-9][0-9]{7,14}$", required=False)
    contacts_confirmed = serializers.BooleanField(default=False)

    def validate(self, attrs):
        if attrs["onboarding_mode"] == "coexistence" and not attrs.get("expected_phone"):
            raise serializers.ValidationError({"expected_phone": "Enter the WhatsApp Business number in international format."})
        return attrs

    def validate_redirect_uri(self, value):
        if not value:
            return value
        return validate_oauth_redirect_uri(value)


class WhatsAppEmbeddedSignupCompleteSerializer(serializers.Serializer):
    business = serializers.PrimaryKeyRelatedField(queryset=Business.objects.all())
    code = serializers.CharField(required=True, allow_blank=False, trim_whitespace=True)
    state = serializers.CharField(required=True, allow_blank=False, trim_whitespace=True)
    redirect_uri = serializers.URLField(required=False, allow_blank=True)
    phone_number_id = serializers.CharField(required=False, default="", allow_blank=True, trim_whitespace=True)
    waba_id = serializers.CharField(required=True, allow_blank=False, trim_whitespace=True)
    registration_pin = serializers.RegexField(r"^[0-9]{6}$", required=False, write_only=True, trim_whitespace=False)
    display_phone_number = serializers.CharField(required=False, allow_blank=True, trim_whitespace=True)

    def validate_redirect_uri(self, value):
        if not value:
            return value
        return validate_oauth_redirect_uri(value)


class InstagramOAuthStartSerializer(serializers.Serializer):
    business = serializers.PrimaryKeyRelatedField(queryset=Business.objects.all())
    bot_channel = serializers.PrimaryKeyRelatedField(queryset=BotChannel.objects.select_related("bot", "bot__business"), required=False, allow_null=True)
    redirect_uri = serializers.URLField(required=False, allow_blank=True)

    def validate_redirect_uri(self, value):
        if not value:
            return value
        return validate_oauth_redirect_uri(value)


class InstagramOAuthCompleteSerializer(serializers.Serializer):
    business = serializers.PrimaryKeyRelatedField(queryset=Business.objects.all())
    code = serializers.CharField(required=True, allow_blank=False, trim_whitespace=True)
    state = serializers.CharField(required=True, allow_blank=False, trim_whitespace=True)
    redirect_uri = serializers.URLField(required=False, allow_blank=True)
    page_id = serializers.CharField(required=False, allow_blank=True, trim_whitespace=True)

    def validate_redirect_uri(self, value):
        if not value:
            return value
        return validate_oauth_redirect_uri(value)


class KaspiConnectorConfigSerializer(serializers.Serializer):
    business = serializers.PrimaryKeyRelatedField(queryset=Business.objects.all())
    api_token = serializers.CharField(required=False, allow_blank=True, trim_whitespace=True)
    merchant_id = serializers.CharField(required=False, allow_blank=True, trim_whitespace=True)
    order_state = serializers.ChoiceField(
        choices=["NEW", "ARCHIVE", "KASPI_DELIVERY", "PICKUP", "SIGN_REQUIRED"],
        required=False,
        default="ARCHIVE",
    )
    sync_days = serializers.IntegerField(required=False, min_value=1, max_value=90, default=14)
    page_size = serializers.IntegerField(required=False, min_value=1, max_value=100, default=20)


class MoySkladConnectorConfigSerializer(serializers.Serializer):
    business = serializers.PrimaryKeyRelatedField(queryset=Business.objects.all())
    access_token = serializers.CharField(required=False, allow_blank=True, trim_whitespace=True, max_length=2048, write_only=True)
    entities = serializers.ListField(
        child=serializers.ChoiceField(choices=["products", "stock", "sales", "clients"]),
        required=False,
        allow_empty=False,
        default=["products", "stock", "sales", "clients"],
    )
    page_size = serializers.IntegerField(required=False, min_value=1, max_value=100, default=50)


class WildberriesConnectorConfigSerializer(serializers.Serializer):
    business = serializers.PrimaryKeyRelatedField(queryset=Business.objects.all())
    api_token = serializers.CharField(required=False, allow_blank=True, trim_whitespace=True)
    entities = serializers.ListField(
        child=serializers.ChoiceField(choices=["orders", "sales", "stocks"]),
        required=False,
        default=["orders", "sales"],
    )
    sync_days = serializers.IntegerField(required=False, min_value=1, max_value=90, default=7)


class OzonConnectorConfigSerializer(serializers.Serializer):
    business = serializers.PrimaryKeyRelatedField(queryset=Business.objects.all())
    client_id = serializers.CharField(required=False, allow_blank=True, trim_whitespace=True)
    api_key = serializers.CharField(required=False, allow_blank=True, trim_whitespace=True)
    entities = serializers.ListField(
        child=serializers.ChoiceField(choices=["fbs_postings", "fbo_postings", "stocks"]),
        required=False,
        default=["fbs_postings", "fbo_postings", "stocks"],
    )
    sync_days = serializers.IntegerField(required=False, min_value=1, max_value=90, default=7)
    limit = serializers.IntegerField(required=False, min_value=1, max_value=1000, default=50)


class ConnectorCapabilitySerializer(serializers.Serializer):
    provider = serializers.CharField()
    label = serializers.CharField()
    capability = serializers.CharField()
    auth_type = serializers.CharField()
    description = serializers.CharField()
    launch_status = serializers.CharField()
    cta_label = serializers.CharField()
    next_step = serializers.CharField()
    pilot_note = serializers.CharField()
    setup_priority = serializers.IntegerField()
    is_pilot_safe = serializers.BooleanField()
    availability = serializers.CharField()
    required_plan = serializers.CharField()
    setup_state = serializers.CharField()
    action_behavior = serializers.CharField()
    primary_action_label = serializers.CharField()

    @classmethod
    def data_list(cls):
        return cls(available_connector_capabilities(), many=True).data


class ConnectorCredentialSerializer(serializers.ModelSerializer):
    value = serializers.CharField(write_only=True, required=True, allow_blank=False)
    connector_name = serializers.CharField(source="connector.name", read_only=True)
    provider = serializers.CharField(source="connector.provider", read_only=True)

    class Meta:
        model = ConnectorCredential
        fields = [
            "id",
            "business",
            "connector",
            "connector_name",
            "provider",
            "key",
            "value",
            "masked_value",
            "expires_at",
            "rotated_at",
            "created_at",
            "updated_at",
        ]
        read_only_fields = ["business", "connector_name", "provider", "masked_value", "rotated_at", "created_at", "updated_at"]

    def validate(self, attrs):
        connector = attrs.get("connector") or getattr(self.instance, "connector", None)
        if connector is None:
            raise serializers.ValidationError({"connector": "Connector is required."})
        assert_generic_credential_write_allowed(connector)
        if self.instance is not None:
            assert_generic_credential_write_allowed(self.instance.connector)
        attrs["business"] = connector.business
        return attrs

    @transaction.atomic
    def create(self, validated_data):
        value = validated_data.pop("value")
        lock_channel_business(validated_data["connector"].business_id)
        connector = BusinessConnector.objects.select_for_update().get(pk=validated_data["connector"].pk)
        assert_generic_credential_write_allowed(connector)
        key = validated_data["key"]
        expires_at = validated_data.get("expires_at")
        return create_or_update_credential(connector, key, value, expires_at=expires_at)

    @transaction.atomic
    def update(self, instance, validated_data):
        lock_channel_business(instance.business_id)
        connector = BusinessConnector.objects.select_for_update().get(pk=instance.connector_id)
        assert_generic_credential_write_allowed(connector)
        instance.refresh_from_db()
        value = validated_data.pop("value", None)
        expires_at = validated_data.get("expires_at", instance.expires_at)
        if value:
            return create_or_update_credential(connector, instance.key, value, expires_at=expires_at)
        instance.expires_at = expires_at
        instance.save(update_fields=["expires_at", "updated_at"])
        return instance


class BusinessEventSerializer(serializers.ModelSerializer):
    connector_name = serializers.CharField(source="connector.name", read_only=True)

    class Meta:
        model = BusinessEvent
        fields = [
            "id",
            "business",
            "connector",
            "connector_name",
            "event_type",
            "source",
            "external_id",
            "deduplication_key",
            "occurred_at",
            "processed_at",
            "payload_json",
            "status",
            "error",
            "created_at",
        ]
        read_only_fields = fields

    def to_representation(self, instance):
        data = super().to_representation(instance)
        data["payload_json"] = sanitize_config(data.get("payload_json") or {})
        data["error"] = sanitize_error_text(data.get("error"))
        return data


class ConnectorSyncRunSerializer(serializers.ModelSerializer):
    connector_name = serializers.CharField(source="connector.name", read_only=True)

    class Meta:
        model = ConnectorSyncRun
        fields = [
            "id",
            "business",
            "connector",
            "connector_name",
            "mode",
            "status",
            "started_at",
            "finished_at",
            "events_received",
            "events_processed",
            "error",
            "created_at",
        ]
        read_only_fields = fields

    def to_representation(self, instance):
        data = super().to_representation(instance)
        data["error"] = sanitize_error_text(data.get("error"))
        return data


class ApiTokenSerializer(serializers.ModelSerializer):
    created_by_email = serializers.EmailField(source="created_by.email", read_only=True)

    class Meta:
        model = ApiToken
        fields = [
            "id",
            "business",
            "name",
            "token_prefix",
            "scopes_json",
            "is_active",
            "expires_at",
            "last_used_at",
            "created_by",
            "created_by_email",
            "created_at",
            "updated_at",
        ]
        read_only_fields = ["token_prefix", "is_active", "last_used_at", "created_by", "created_at", "updated_at"]

    def validate_scopes_json(self, value):
        if not isinstance(value, list) or not value:
            raise serializers.ValidationError("At least one API token scope is required.")
        if any(not isinstance(scope, str) or not scope.strip() for scope in value):
            raise serializers.ValidationError("API token scopes must be non-empty strings.")
        scopes = sorted({scope.strip() for scope in value})
        unknown_scopes = [scope for scope in scopes if scope not in API_TOKEN_ALLOWED_SCOPES]
        if unknown_scopes:
            raise serializers.ValidationError(f"Unsupported API token scopes: {', '.join(unknown_scopes)}.")
        return scopes

    def validate_expires_at(self, value):
        if value is None:
            return value
        now = timezone.now()
        if value <= now:
            raise serializers.ValidationError("API token expiration must be in the future.")
        max_expires_at = now + timezone.timedelta(days=API_TOKEN_MAX_LIFETIME_DAYS)
        if value > max_expires_at:
            raise serializers.ValidationError(f"API token expiration cannot exceed {API_TOKEN_MAX_LIFETIME_DAYS} days.")
        return value

    def create(self, validated_data):
        validated_data.setdefault("expires_at", timezone.now() + timezone.timedelta(days=API_TOKEN_DEFAULT_LIFETIME_DAYS))
        return super().create(validated_data)


class WebhookEndpointSerializer(serializers.ModelSerializer):
    created_by_email = serializers.EmailField(source="created_by.email", read_only=True)
    url = serializers.CharField(max_length=512)

    class Meta:
        model = WebhookEndpoint
        fields = [
            "id",
            "business",
            "name",
            "url",
            "secret",
            "events_json",
            "is_active",
            "created_by",
            "created_by_email",
            "created_at",
            "updated_at",
        ]
        read_only_fields = ["created_by", "created_at", "updated_at"]
        extra_kwargs = {"secret": {"write_only": True, "required": False, "allow_blank": True}}

    def validate_url(self, value):
        try:
            return validate_outbound_webhook_url(value, allow_mock=True)
        except ValueError as exc:
            raise serializers.ValidationError("The webhook URL must use public HTTPS and must not contain credentials.") from exc


class WebhookDeliveryLogSerializer(serializers.ModelSerializer):
    endpoint_name = serializers.CharField(source="endpoint.name", read_only=True)

    class Meta:
        model = WebhookDeliveryLog
        fields = [
            "id",
            "business",
            "endpoint",
            "endpoint_name",
            "event_type",
            "idempotency_key",
            "payload_json",
            "response_status",
            "response_body",
            "status",
            "error",
            "attempts",
            "next_retry_at",
            "delivered_at",
            "created_at",
        ]
        read_only_fields = fields

    def to_representation(self, instance):
        data = super().to_representation(instance)
        data["payload_json"] = sanitize_config(data.get("payload_json") or {})
        data["response_body"] = sanitize_error_text(data.get("response_body"), max_length=2000)
        data["error"] = sanitize_error_text(data.get("error"))
        return data
