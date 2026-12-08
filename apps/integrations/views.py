from datetime import timedelta

from rest_framework import status
from rest_framework.decorators import action
from rest_framework.exceptions import AuthenticationFailed, NotFound, PermissionDenied, ValidationError
from rest_framework.permissions import AllowAny
from rest_framework.response import Response
from rest_framework.throttling import ScopedRateThrottle
from rest_framework.viewsets import ReadOnlyModelViewSet
from rest_framework.views import APIView
from django.conf import settings
from django.db.models import Count
from django.db import transaction
from django.http import HttpResponse
from django.shortcuts import get_object_or_404
from django.utils import timezone
from apps.core.security_config import has_strong_shared_secret

from apps.businesses.access import Actions, Resources, assert_can, can
from apps.businesses.models import RolePermission
from apps.bots.models import BotChannel
from apps.clients.models import Client
from apps.clients.serializers import ClientSerializer
from apps.core.audit import write_audit_log
from apps.core.exceptions import api_exception_handler
from apps.core.models import AuditLog
from apps.core.permissions import accessible_businesses, platform_admin_has_global_access
from apps.core.viewsets import TenantModelViewSet
from apps.integrations.connectors import update_connector_health
from apps.integrations.moysklad.inventory import inventory_connection, inventory_rows, inventory_state
from apps.integrations.channel_boundary import assert_generic_credential_write_allowed, lock_channel_business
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
from apps.integrations.public_api import authenticate_api_token
from apps.integrations.serializers import (
    API_TOKEN_DEFAULT_LIFETIME_DAYS,
    ApiTokenSerializer,
    BusinessConnectorSerializer,
    BusinessEventSerializer,
    ConnectorCapabilitySerializer,
    ConnectorCredentialSerializer,
    ConnectorSyncRunSerializer,
    InstagramOAuthCompleteSerializer,
    InstagramOAuthStartSerializer,
    IntegrationEventLogSerializer,
    WhatsAppConnectionRequestSerializer,
    WhatsAppEmbeddedSignupCompleteSerializer,
    WhatsAppEmbeddedSignupStartSerializer,
    WebhookDeliveryLogSerializer,
    WebhookEndpointSerializer,
)
from apps.integrations.services import (
    complete_instagram_connection,
    complete_whatsapp_embedded_signup,
    connect_business_connector,
    connector_healthcheck,
    disconnect_business_connector,
    ingest_connector_business_event,
    mock_sync_connector,
    save_whatsapp_connection_request,
    start_instagram_oauth,
    start_whatsapp_embedded_signup,
)
from apps.integrations.sync_service import retry_connector_sync_run
from apps.integrations.telegram import save_telegram_inbound_message, verify_telegram_secret
from apps.integrations.view_actions import (
    provider_status_action,
    provider_sync_action,
    provider_test_connection_action,
    save_provider_config_action,
    sync_response,
)
from apps.integrations.webhooks import deliver_webhook_event
from apps.integrations.instagram import save_instagram_inbound_message, verify_instagram_secret
from apps.integrations.whatsapp import verify_whatsapp_secret


class IntegrationEventLogViewSet(ReadOnlyModelViewSet):
    serializer_class = IntegrationEventLogSerializer

    def get_queryset(self):
        queryset = IntegrationEventLog.objects.select_related("business")
        user = self.request.user
        if platform_admin_has_global_access(user):
            return queryset

        scoped = queryset.none()
        for business in accessible_businesses(user):
            if can(user, business, Resources.INTEGRATIONS, Actions.VIEW).allowed:
                scoped = scoped | queryset.filter(business=business)
        provider = self.request.query_params.get("provider")
        channel = self.request.query_params.get("channel")
        status = self.request.query_params.get("status")
        direction = self.request.query_params.get("direction")
        if provider:
            scoped = scoped.filter(provider=provider)
        if channel:
            scoped = scoped.filter(channel=channel)
        if status:
            scoped = scoped.filter(status=status)
        if direction:
            scoped = scoped.filter(direction=direction)
        return scoped.distinct()


class BusinessConnectorViewSet(TenantModelViewSet):
    queryset = BusinessConnector.objects.select_related("business", "created_by").annotate(credentials_count=Count("credentials", distinct=True))
    serializer_class = BusinessConnectorSerializer
    access_resource = Resources.INTEGRATIONS

    def get_queryset(self):
        queryset = super().get_queryset()
        business = self.request.query_params.get("business")
        if business is not None:
            ids = self.parse_query_id_list("business")
            queryset = queryset.filter(business_id__in=ids)
        return queryset.order_by("provider", "name", "id")

    def _assert_manage_business_or_not_found(self, business, obj=None):
        if not can(self.request.user, business, Resources.INTEGRATIONS, Actions.MANAGE, obj=obj).allowed:
            raise NotFound()

    def perform_create(self, serializer):
        business = self._business_from_serializer(serializer)
        self._assert_manage_business_or_not_found(business)
        connector = serializer.save(created_by=self.request.user)
        update_connector_health(connector)
        write_audit_log(self.request, AuditLog.Actions.CREATE, connector, business=connector.business, metadata={"kind": "business_connector_created"})

    def perform_update(self, serializer):
        self._enforce_business_access(serializer)
        connector = serializer.save()
        update_connector_health(connector)
        write_audit_log(self.request, AuditLog.Actions.UPDATE, connector, business=connector.business, metadata={"kind": "business_connector_updated"})

    @action(detail=False, methods=["get"])
    def capabilities(self, request):
        return Response(ConnectorCapabilitySerializer.data_list())

    @action(detail=False, methods=["post"], url_path="kaspi-config")
    def kaspi_config(self, request):
        return save_provider_config_action(self, request, BusinessConnector.Providers.KASPI)

    @action(detail=False, methods=["post"], url_path="moysklad-config")
    def moysklad_config(self, request):
        return save_provider_config_action(self, request, BusinessConnector.Providers.MOYSKLAD)

    @action(detail=False, methods=["post"], url_path="wildberries-config")
    def wildberries_config(self, request):
        return save_provider_config_action(self, request, BusinessConnector.Providers.WILDBERRIES)

    @action(detail=False, methods=["post"], url_path="ozon-config")
    def ozon_config(self, request):
        return save_provider_config_action(self, request, BusinessConnector.Providers.OZON)

    @action(detail=False, methods=["post"], url_path="whatsapp-request")
    def whatsapp_request(self, request):
        serializer = WhatsAppConnectionRequestSerializer(data=request.data)
        serializer.is_valid(raise_exception=True)
        business = serializer.validated_data["business"]
        self._assert_manage_business_or_not_found(business)
        config = serializer.build_config()
        connector, created = save_whatsapp_connection_request(
            business=business,
            user=request.user,
            config=config,
            request=request,
        )
        response_status = status.HTTP_201_CREATED if created else status.HTTP_200_OK
        return Response(self.get_serializer(connector).data, status=response_status)

    @action(detail=False, methods=["post"], url_path="whatsapp-embedded-signup/start")
    def whatsapp_embedded_signup_start(self, request):
        serializer = WhatsAppEmbeddedSignupStartSerializer(data=request.data)
        serializer.is_valid(raise_exception=True)
        business = serializer.validated_data["business"]
        assert_can(request.user, business, Resources.INTEGRATIONS, Actions.MANAGE)
        bot_channel = serializer.validated_data.get("bot_channel")
        if bot_channel and (bot_channel.bot.business_id != business.id or bot_channel.channel != BotChannel.Channels.WHATSAPP):
            raise ValidationError({"bot_channel": "Select a WhatsApp channel from the current business."})
        redirect_uri = serializer.validated_data.get("redirect_uri") or request.build_absolute_uri("/app/integrations")
        return Response(start_whatsapp_embedded_signup(business=business, user=request.user, redirect_uri=redirect_uri, bot_channel=bot_channel,
            onboarding_mode=serializer.validated_data["onboarding_mode"], expected_phone=serializer.validated_data.get("expected_phone", ""),
            contacts_confirmed=serializer.validated_data["contacts_confirmed"]))

    @action(detail=False, methods=["post"], url_path="whatsapp-embedded-signup/complete")
    def whatsapp_embedded_signup_complete(self, request):
        serializer = WhatsAppEmbeddedSignupCompleteSerializer(data=request.data)
        serializer.is_valid(raise_exception=True)
        business = serializer.validated_data["business"]
        assert_can(request.user, business, Resources.INTEGRATIONS, Actions.MANAGE)
        redirect_uri = serializer.validated_data.get("redirect_uri") or request.build_absolute_uri("/app/integrations")
        try:
            channel, connector = complete_whatsapp_embedded_signup(
                business=business,
                user=request.user,
                code=serializer.validated_data["code"],
                state=serializer.validated_data["state"],
                redirect_uri=redirect_uri,
                phone_number_id=serializer.validated_data["phone_number_id"],
                waba_id=serializer.validated_data.get("waba_id", ""),
                registration_pin=serializer.validated_data.get("registration_pin", ""),
                display_phone_number=serializer.validated_data.get("display_phone_number", ""),
                request=request,
            )
        except ValueError as exc:
            raise ValidationError({"oauth": "WhatsApp connection could not be completed. Restart setup and try again."}) from exc
        return Response(
            {
                "ok": True,
                "channel_id": channel.id,
                "connector": self.get_serializer(connector).data,
            }
        )

    @action(detail=False, methods=["post"], url_path="instagram-oauth/start")
    def instagram_oauth_start(self, request):
        serializer = InstagramOAuthStartSerializer(data=request.data)
        serializer.is_valid(raise_exception=True)
        business = serializer.validated_data["business"]
        assert_can(request.user, business, Resources.INTEGRATIONS, Actions.MANAGE)
        bot_channel = serializer.validated_data.get("bot_channel")
        if bot_channel and (bot_channel.bot.business_id != business.id or bot_channel.channel != BotChannel.Channels.INSTAGRAM):
            raise ValidationError({"bot_channel": "Select an Instagram channel from the current business."})
        redirect_uri = serializer.validated_data.get("redirect_uri") or request.build_absolute_uri("/app/integrations")
        return Response(start_instagram_oauth(business=business, user=request.user, redirect_uri=redirect_uri, bot_channel=bot_channel))

    @action(detail=False, methods=["post"], url_path="instagram-oauth/complete")
    def instagram_oauth_complete(self, request):
        serializer = InstagramOAuthCompleteSerializer(data=request.data)
        serializer.is_valid(raise_exception=True)
        business = serializer.validated_data["business"]
        assert_can(request.user, business, Resources.INTEGRATIONS, Actions.MANAGE)
        redirect_uri = serializer.validated_data.get("redirect_uri") or request.build_absolute_uri("/app/integrations")
        try:
            channel, connector = complete_instagram_connection(
                business=business,
                user=request.user,
                code=serializer.validated_data["code"],
                state=serializer.validated_data["state"],
                redirect_uri=redirect_uri,
                page_id=serializer.validated_data.get("page_id", ""),
                request=request,
            )
        except ValueError as exc:
            raise ValidationError({"oauth": "Instagram connection could not be completed. Restart setup and try again."}) from exc
        return Response({"ok": True, "channel_id": channel.id, "connector": self.get_serializer(connector).data})

    @action(detail=True, methods=["post"])
    def connect(self, request, pk=None):
        connector = self.get_object()
        assert_can(request.user, connector.business, Resources.INTEGRATIONS, Actions.MANAGE, obj=connector)
        connector = connect_business_connector(connector=connector, request=request)
        return Response(self.get_serializer(connector).data)

    @action(detail=True, methods=["post"])
    def disconnect(self, request, pk=None):
        connector = self.get_object()
        assert_can(request.user, connector.business, Resources.INTEGRATIONS, Actions.MANAGE, obj=connector)
        connector = disconnect_business_connector(connector=connector, request=request)
        return Response(self.get_serializer(connector).data)

    @action(detail=True, methods=["post"], url_path="health-check")
    def health_check(self, request, pk=None):
        connector = self.get_object()
        assert_can(request.user, connector.business, Resources.INTEGRATIONS, Actions.MANAGE, obj=connector)
        run = connector_healthcheck(connector)
        return Response(ConnectorSyncRunSerializer(run).data)

    @action(detail=True, methods=["get"], url_path="kaspi-status")
    def kaspi_status(self, request, pk=None):
        return provider_status_action(self, request, BusinessConnector.Providers.KASPI)

    @action(detail=True, methods=["get"], url_path="moysklad-status")
    def moysklad_status(self, request, pk=None):
        return provider_status_action(self, request, BusinessConnector.Providers.MOYSKLAD)

    @action(detail=False, methods=["get"], url_path="moysklad-inventory")
    def moysklad_inventory(self, request):
        business_ids = self.parse_query_id_list("business")
        if len(business_ids) != 1:
            raise ValidationError({"business": "Select one business."})
        business = get_object_or_404(accessible_businesses(request.user), pk=business_ids[0])
        if can(request.user, business, Resources.INTEGRATIONS, Actions.VIEW).scope != RolePermission.Scopes.BUSINESS:
            raise PermissionDenied()
        connector = inventory_connection(business)
        connection = inventory_state(connector)
        if connector is None:
            return Response({"connection": None, "count": 0, "next": None, "previous": None, "results": []})
        rows = inventory_rows(connector, request.query_params.get("search", "").strip()[:128])
        response = self.get_paginated_response(self.paginate_queryset(rows))
        response.data["connection"] = connection
        return response

    @action(detail=True, methods=["get"], url_path="wildberries-status")
    def wildberries_status(self, request, pk=None):
        return provider_status_action(self, request, BusinessConnector.Providers.WILDBERRIES)

    @action(detail=True, methods=["get"], url_path="ozon-status")
    def ozon_status(self, request, pk=None):
        return provider_status_action(self, request, BusinessConnector.Providers.OZON)

    @action(detail=True, methods=["post"], url_path="kaspi-test-connection")
    def kaspi_test_connection(self, request, pk=None):
        return provider_test_connection_action(self, request, BusinessConnector.Providers.KASPI)

    @action(detail=True, methods=["post"], url_path="moysklad-test-connection")
    def moysklad_test_connection(self, request, pk=None):
        return provider_test_connection_action(self, request, BusinessConnector.Providers.MOYSKLAD)

    @action(detail=True, methods=["post"], url_path="wildberries-test-connection")
    def wildberries_test_connection(self, request, pk=None):
        return provider_test_connection_action(self, request, BusinessConnector.Providers.WILDBERRIES)

    @action(detail=True, methods=["post"], url_path="ozon-test-connection")
    def ozon_test_connection(self, request, pk=None):
        return provider_test_connection_action(self, request, BusinessConnector.Providers.OZON)

    @action(detail=True, methods=["post"], url_path="kaspi-sync-orders")
    def kaspi_sync_orders(self, request, pk=None):
        return provider_sync_action(self, request, BusinessConnector.Providers.KASPI)

    @action(detail=True, methods=["post"], url_path="moysklad-sync")
    def moysklad_sync(self, request, pk=None):
        return provider_sync_action(self, request, BusinessConnector.Providers.MOYSKLAD)

    @action(detail=True, methods=["post"], url_path="wildberries-sync")
    def wildberries_sync(self, request, pk=None):
        return provider_sync_action(self, request, BusinessConnector.Providers.WILDBERRIES)

    @action(detail=True, methods=["post"], url_path="ozon-sync")
    def ozon_sync(self, request, pk=None):
        return provider_sync_action(self, request, BusinessConnector.Providers.OZON)

    @action(detail=True, methods=["post"], url_path="events")
    def ingest_event(self, request, pk=None):
        connector = self.get_object()
        assert_can(request.user, connector.business, Resources.INTEGRATIONS, Actions.MANAGE, obj=connector)
        event, created = ingest_connector_business_event(connector=connector, data=request.data)
        status_code = status.HTTP_201_CREATED if created else status.HTTP_200_OK
        return Response(BusinessEventSerializer(event).data, status=status_code)

    @action(detail=True, methods=["post"], url_path="mock-sync")
    def mock_sync(self, request, pk=None):
        if not getattr(settings, "ALLOW_DEMO_MERCHANT_FLOWS", False):
            raise PermissionDenied("Mock connector sync is disabled in this environment.")
        connector = self.get_object()
        assert_can(request.user, connector.business, Resources.INTEGRATIONS, Actions.MANAGE, obj=connector)
        events = mock_sync_connector(connector, request=request)
        return Response(BusinessEventSerializer(events, many=True).data, status=status.HTTP_201_CREATED)


class ConnectorCredentialViewSet(TenantModelViewSet):
    queryset = ConnectorCredential.objects.select_related("business", "connector")
    serializer_class = ConnectorCredentialSerializer
    access_resource = Resources.INTEGRATIONS

    @transaction.atomic
    def destroy(self, request, *args, **kwargs):
        credential = self.get_object()
        lock_channel_business(credential.business_id)
        connector = BusinessConnector.objects.select_for_update().get(pk=credential.connector_id)
        assert_generic_credential_write_allowed(connector)
        return super().destroy(request, *args, **kwargs)

    def perform_create(self, serializer):
        self._enforce_business_access(serializer)
        credential = serializer.save()
        update_connector_health(credential.connector)
        write_audit_log(self.request, AuditLog.Actions.CREATE, credential.connector, business=credential.business, metadata={"kind": "connector_credential_saved", "key": credential.key})

    def perform_update(self, serializer):
        self._enforce_business_access(serializer)
        credential = serializer.save()
        update_connector_health(credential.connector)
        write_audit_log(self.request, AuditLog.Actions.UPDATE, credential.connector, business=credential.business, metadata={"kind": "connector_credential_rotated", "key": credential.key})


class BusinessEventViewSet(ReadOnlyModelViewSet):
    serializer_class = BusinessEventSerializer

    def get_queryset(self):
        queryset = BusinessEvent.objects.select_related("business", "connector")
        user = self.request.user
        if platform_admin_has_global_access(user):
            filtered = queryset
        else:
            filtered = queryset.none()
            for business in accessible_businesses(user):
                if can(user, business, Resources.INTEGRATIONS, Actions.VIEW).allowed:
                    filtered = filtered | queryset.filter(business=business)
        source = self.request.query_params.get("source")
        event_type = self.request.query_params.get("event_type")
        status_filter = self.request.query_params.get("status")
        if source:
            filtered = filtered.filter(source=source)
        if event_type:
            filtered = filtered.filter(event_type=event_type)
        if status_filter:
            filtered = filtered.filter(status=status_filter)
        return filtered.distinct()


class ConnectorSyncRunViewSet(ReadOnlyModelViewSet):
    serializer_class = ConnectorSyncRunSerializer

    def get_queryset(self):
        queryset = ConnectorSyncRun.objects.select_related("business", "connector")
        user = self.request.user
        if platform_admin_has_global_access(user):
            filtered = queryset
        else:
            filtered = queryset.none()
            for business in accessible_businesses(user):
                if can(user, business, Resources.INTEGRATIONS, Actions.VIEW).allowed:
                    filtered = filtered | queryset.filter(business=business)
        connector = self.request.query_params.get("connector")
        status_filter = self.request.query_params.get("status")
        if connector:
            filtered = filtered.filter(connector_id=connector)
        if status_filter:
            filtered = filtered.filter(status=status_filter)
        return filtered.distinct()

    @action(detail=True, methods=["post"])
    def retry(self, request, pk=None):
        run = self.get_object()
        assert_can(request.user, run.business, Resources.INTEGRATIONS, Actions.MANAGE, obj=run.connector)
        result = retry_connector_sync_run(run)
        write_audit_log(
            request,
            AuditLog.Actions.UPDATE,
            run.connector,
            business=run.business,
            metadata={
                "kind": "connector_sync_retry",
                "retry_kind": result["audit_kind"],
                "original_run_id": run.id,
                "new_run_id": result["sync_run"].id,
                "events": len(result["events"]),
            },
        )
        return sync_response(result)


class ApiTokenViewSet(TenantModelViewSet):
    queryset = ApiToken.objects.select_related("business", "created_by")
    serializer_class = ApiTokenSerializer
    access_resource = Resources.INTEGRATIONS

    def create(self, request, *args, **kwargs):
        serializer = self.get_serializer(data=request.data)
        serializer.is_valid(raise_exception=True)
        self._enforce_business_access(serializer)
        raw_token = ApiToken.generate_raw_token()
        token = serializer.save(created_by=request.user)
        token.set_raw_token(raw_token)
        token.save(update_fields=["token_prefix", "token_hash", "updated_at"])
        write_audit_log(request, AuditLog.Actions.CREATE, token, business=token.business, metadata={"kind": "api_token_created"})
        data = self.get_serializer(token).data
        data["token"] = raw_token
        return Response(data, status=status.HTTP_201_CREATED)

    @action(detail=True, methods=["post"])
    def rotate(self, request, pk=None):
        token = self.get_object()
        assert_can(request.user, token.business, Resources.INTEGRATIONS, Actions.MANAGE, obj=token)
        raw_token = ApiToken.generate_raw_token()
        token.set_raw_token(raw_token)
        token.is_active = True
        token.expires_at = timezone.now() + timedelta(days=API_TOKEN_DEFAULT_LIFETIME_DAYS)
        token.save(update_fields=["token_prefix", "token_hash", "is_active", "expires_at", "updated_at"])
        write_audit_log(request, AuditLog.Actions.UPDATE, token, business=token.business, metadata={"kind": "api_token_rotated"})
        data = self.get_serializer(token).data
        data["token"] = raw_token
        return Response(data)

    @action(detail=True, methods=["post"])
    def revoke(self, request, pk=None):
        token = self.get_object()
        assert_can(request.user, token.business, Resources.INTEGRATIONS, Actions.MANAGE, obj=token)
        token.is_active = False
        token.save(update_fields=["is_active", "updated_at"])
        write_audit_log(request, AuditLog.Actions.UPDATE, token, business=token.business, metadata={"kind": "api_token_revoked"})
        return Response(self.get_serializer(token).data)


class WebhookEndpointViewSet(TenantModelViewSet):
    queryset = WebhookEndpoint.objects.select_related("business", "created_by")
    serializer_class = WebhookEndpointSerializer
    access_resource = Resources.INTEGRATIONS

    def perform_create(self, serializer):
        self._enforce_business_access(serializer)
        endpoint = serializer.save(created_by=self.request.user)
        write_audit_log(self.request, AuditLog.Actions.CREATE, endpoint, business=endpoint.business, metadata={"kind": "webhook_endpoint_created"})

    @action(detail=True, methods=["post"], url_path="test-delivery")
    def test_delivery(self, request, pk=None):
        endpoint = self.get_object()
        assert_can(request.user, endpoint.business, Resources.INTEGRATIONS, Actions.MANAGE, obj=endpoint)
        log = deliver_webhook_event(
            endpoint,
            "system.test",
            {"message": "PlatformaCRM webhook test", "endpoint_id": endpoint.id},
            f"test-{endpoint.id}-{request.user.id}",
        )
        return Response(WebhookDeliveryLogSerializer(log).data)


class WebhookDeliveryLogViewSet(ReadOnlyModelViewSet):
    serializer_class = WebhookDeliveryLogSerializer

    def get_queryset(self):
        queryset = WebhookDeliveryLog.objects.select_related("business", "endpoint")
        user = self.request.user
        if platform_admin_has_global_access(user):
            filtered = queryset
        else:
            filtered = queryset.none()
            for business in accessible_businesses(user):
                if can(user, business, Resources.INTEGRATIONS, Actions.VIEW).allowed:
                    filtered = filtered | queryset.filter(business=business)
        endpoint = self.request.query_params.get("endpoint")
        status_filter = self.request.query_params.get("status")
        if endpoint:
            filtered = filtered.filter(endpoint_id=endpoint)
        if status_filter:
            filtered = filtered.filter(status=status_filter)
        return filtered.distinct()

    @action(detail=True, methods=["post"])
    def retry(self, request, pk=None):
        log = self.get_object()
        if not can(request.user, log.business, Resources.INTEGRATIONS, Actions.MANAGE).allowed:
            return Response({"detail": "Permission denied."}, status=status.HTTP_403_FORBIDDEN)
        retried = deliver_webhook_event(log.endpoint, log.event_type, log.payload_json, log.idempotency_key)
        return Response(self.get_serializer(retried).data)


class PublicApiClientsView(APIView):
    permission_classes = [AllowAny]
    authentication_classes = []
    throttle_classes = [ScopedRateThrottle]
    throttle_scope = "public_api"

    def get(self, request):
        try:
            token = authenticate_api_token(request, "clients:read")
        except AuthenticationFailed:
            return api_exception_handler(AuthenticationFailed(), {"request": request})
        clients = Client.objects.filter(business=token.business, is_archived=False)[:100]
        return Response(ClientSerializer(clients, many=True).data)


class TelegramWebhookView(APIView):
    permission_classes = [AllowAny]
    authentication_classes = []
    throttle_classes = [ScopedRateThrottle]
    throttle_scope = "integration_webhook"

    def post(self, request):
        provided_secret = verify_telegram_secret(request)
        conversation, message = save_telegram_inbound_message(request.data, provided_secret)
        return Response(
            {
                "ok": True,
                "conversation_id": conversation.id,
                "message_id": message.id,
            },
            status=200,
        )


class WhatsAppWebhookView(APIView):
    permission_classes = [AllowAny]
    authentication_classes = []
    throttle_classes = [ScopedRateThrottle]
    throttle_scope = "integration_webhook"

    def get(self, request):
        mode = request.query_params.get("hub.mode")
        token = request.query_params.get("hub.verify_token")
        challenge = request.query_params.get("hub.challenge")
        if settings.WHATSAPP_ENABLED and not has_strong_shared_secret(settings.WHATSAPP_VERIFY_TOKEN):
            return Response({"detail": "WhatsApp verify token is not production-ready."}, status=status.HTTP_403_FORBIDDEN)
        if mode == "subscribe" and token and token == settings.WHATSAPP_VERIFY_TOKEN and challenge:
            return HttpResponse(challenge, status=200, content_type="text/plain")
        return Response({"detail": "Invalid WhatsApp verification token."}, status=status.HTTP_403_FORBIDDEN)

    def post(self, request):
        auth_context = verify_whatsapp_secret(request)
        from apps.integrations.whatsapp.batches import process_whatsapp_webhook

        result = process_whatsapp_webhook(
            request.data,
            auth_context,
            headers={key: value for key, value in request.META.items() if key.startswith("HTTP_")},
        )
        return Response({"ok": True, **result}, status=200)


class InstagramWebhookView(APIView):
    permission_classes = [AllowAny]
    authentication_classes = []
    throttle_classes = [ScopedRateThrottle]
    throttle_scope = "integration_webhook"

    def get(self, request):
        mode = request.query_params.get("hub.mode")
        token = request.query_params.get("hub.verify_token")
        challenge = request.query_params.get("hub.challenge")
        if settings.INSTAGRAM_ENABLED and not has_strong_shared_secret(settings.INSTAGRAM_VERIFY_TOKEN):
            return Response({"detail": "Instagram verify token is not production-ready."}, status=status.HTTP_403_FORBIDDEN)
        if mode == "subscribe" and token and token == settings.INSTAGRAM_VERIFY_TOKEN and challenge:
            return HttpResponse(challenge, status=200, content_type="text/plain")
        return Response({"detail": "Invalid Instagram verification token."}, status=status.HTTP_403_FORBIDDEN)

    def post(self, request):
        verify_instagram_secret(request)
        conversation, message = save_instagram_inbound_message(
            request.data,
            headers={key: value for key, value in request.META.items() if key.startswith("HTTP_")},
        )
        return Response(
            {
                "ok": True,
                "conversation_id": conversation.id,
                "message_id": message.id,
            },
            status=200,
        )
