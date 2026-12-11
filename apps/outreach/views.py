from apps.core.client_projection import client_relation_q
from django.db.models import Count, Q
from django.utils import timezone
from rest_framework.parsers import FormParser, JSONParser, MultiPartParser
from rest_framework.decorators import action
from rest_framework.exceptions import PermissionDenied, ValidationError
from rest_framework.response import Response
from rest_framework import serializers

from apps.businesses.access import Actions, Resources, assert_can
from apps.businesses.capabilities import assert_resource_enabled
from apps.businesses.models import BusinessMember
from apps.clients.models import Client
from apps.core.file_validation import validate_file_upload
from apps.core.permissions import accessible_businesses
from apps.core.sanitization import sanitize_error_text
from apps.core.viewsets import TenantModelViewSet
from apps.outreach.imports import read_consent_upload
from apps.outreach import workspace
from apps.outreach.audience_history import restrict_campaigns_for_branch_access
from apps.outreach.contact_import import preview_contact_import
from apps.outreach.whatsapp_contacts import list_whatsapp_contacts
from apps.outreach.models import OutreachCampaign, OutreachConsent, OutreachRecipient, OutreachTemplate
from apps.outreach.serializers import (
    OutreachCampaignSerializer, OutreachConsentSerializer, OutreachRecipientSerializer,
    OutreachTemplateSerializer, ServiceCampaignSerializer,
)
from apps.outreach.services import appointment_automation_status, campaign_launch_checklist, campaign_stats, cancel_campaign, launch_campaign, prepare_campaign_recipients, preview_campaign_audience, refresh_campaign_status, retry_failed_recipients




class WhatsAppContactsQuery(serializers.Serializer):
    q = serializers.CharField(max_length=150, allow_blank=True, default="")
    page = serializers.IntegerField(min_value=1, max_value=100000, default=1)


class OutreachTemplateViewSet(TenantModelViewSet):
    queryset = OutreachTemplate.objects.select_related("business", "created_by")
    serializer_class = OutreachTemplateSerializer
    access_resource = "notifications"

    def perform_create(self, serializer):
        serializer.validated_data["created_by"] = self.request.user
        _assert_outreach_access(self.request.user, serializer.validated_data.get("business"),
                              action=self.get_access_action(), obj=self._scope_candidate_from_serializer(serializer))
        serializer.save()

    def perform_update(self, serializer):
        _assert_outreach_access(self.request.user, serializer.validated_data.get("business") or serializer.instance.business,
                              action=self.get_access_action(), obj=self._scope_candidate_from_serializer(serializer))
        serializer.save()


class OutreachCampaignViewSet(TenantModelViewSet):
    queryset = OutreachCampaign.objects.select_related("business", "segment", "template", "created_by").annotate(
        recipients_total=Count("recipients", distinct=True),
        recipients_pending=Count("recipients", filter=Q(recipients__status__in=[OutreachRecipient.Statuses.QUEUED, OutreachRecipient.Statuses.PENDING]), distinct=True),
        recipients_sent=Count("recipients", filter=Q(recipients__status=OutreachRecipient.Statuses.SENT), distinct=True),
        recipients_failed=Count("recipients", filter=Q(recipients__status=OutreachRecipient.Statuses.FAILED), distinct=True),
        recipients_skipped=Count("recipients", filter=Q(recipients__status=OutreachRecipient.Statuses.SKIPPED), distinct=True),
    )
    serializer_class = OutreachCampaignSerializer
    access_resource = "notifications"
    action_permission_map = {
        **TenantModelViewSet.action_permission_map,
        "preview_audience": Actions.VIEW,
        "prepare": Actions.MANAGE,
        "launch": Actions.MANAGE,
        "refresh_status": Actions.VIEW,
        "stats": Actions.VIEW,
        "launch_checklist": Actions.VIEW,
        "appointment_automation_status": Actions.VIEW,
        "retry_failed": Actions.MANAGE,
        "cancel": Actions.MANAGE,
    }

    def get_serializer_class(self):
        if self.action in {"list", "retrieve"} and self.request.query_params.get("workspace") == "service":
            return ServiceCampaignSerializer
        return super().get_serializer_class()

    def perform_create(self, serializer):
        serializer.validated_data["created_by"] = self.request.user
        _assert_outreach_access(self.request.user, serializer.validated_data.get("business"),
                              action=self.get_access_action(), obj=self._scope_candidate_from_serializer(serializer))
        serializer.save()

    def perform_update(self, serializer):
        _assert_outreach_access(self.request.user, serializer.validated_data.get("business") or serializer.instance.business,
                              action=self.get_access_action(), obj=self._scope_candidate_from_serializer(serializer))
        self._legacy_only(serializer.instance)
        serializer.save()

    def perform_destroy(self, instance):
        self._legacy_only(instance)
        super().perform_destroy(instance)

    def get_queryset(self):
        queryset = super().get_queryset()
        limited = workspace.limited_branch_businesses(accessible_businesses(self.request.user), self.request.user)
        queryset = restrict_campaigns_for_branch_access(queryset, self.request.user, limited)
        if self.request.query_params.get("workspace") == "service":
            business = _resolve_accessible_business(self.request)
            _assert_outreach_access(self.request.user, business, obj=None, action=Actions.VIEW)
            queryset = queryset.filter(business=business, channel=workspace.WORKSPACE_CHANNEL,
                campaign_type=OutreachCampaign.CampaignTypes.SERVICE)
            if search := self.request.query_params.get("q", "").strip():
                queryset = queryset.filter(name__icontains=search[:150])
            if status_filter := self.request.query_params.get("status"):
                queryset = queryset.filter(status=status_filter)
        return queryset

    @staticmethod
    def _legacy_only(campaign):
        if campaign.workspace is not None:
            raise ValidationError({"campaign": "Use the service campaign workspace for this campaign."})

    @action(detail=False, methods=["get"], url_path="workspace-choices")
    def workspace_choices(self, request):
        business = _resolve_accessible_business(request)
        _assert_outreach_access(request.user, business, obj=None, action=Actions.VIEW)
        return Response(workspace.choices(business, request.user))

    @action(detail=False, methods=["post"], url_path="workspace-audience")
    def workspace_audience(self, request):
        business = _resolve_accessible_business(request)
        _assert_outreach_access(request.user, business, obj=None, action=Actions.VIEW)
        serializer = workspace.AudienceInput(data=request.data)
        serializer.is_valid(raise_exception=True)
        return Response(workspace.audience(business, request.user, serializer.validated_data))

    @action(detail=False, methods=["post"], url_path="workspace-whatsapp-contacts")
    def workspace_whatsapp_contacts(self, request):
        business = _resolve_accessible_business(request)
        _assert_outreach_access(request.user, business, obj=None, action=Actions.VIEW)
        query = WhatsAppContactsQuery(data=request.data)
        query.is_valid(raise_exception=True)
        result = list_whatsapp_contacts(business, request.user, term=query.validated_data["q"],
                                        page=query.validated_data["page"])
        return Response(result, headers={"Cache-Control": "private, no-store"})

    @action(detail=False, methods=["post"], url_path="workspace-contact-import-preview",
            parser_classes=[MultiPartParser])
    def workspace_contact_import_preview(self, request):
        business = _resolve_accessible_business(request)
        _assert_outreach_access(request.user, business, obj=None, action=Actions.VIEW)
        assert_resource_enabled(business, Resources.CLIENTS)
        assert_can(request.user, business, Resources.CLIENTS, Actions.VIEW)
        assert_can(request.user, business, Resources.CLIENTS, Actions.CREATE)
        upload = request.FILES.get("file")
        if upload is None:
            raise ValidationError({"file": "Select a CSV or XLSX file."})
        return Response(preview_contact_import(business, request.user, upload),
                        headers={"Cache-Control": "private, no-store"})

    @action(detail=False, methods=["post"], url_path="workspace-message-preview")
    def workspace_message_preview(self, request):
        business = _resolve_accessible_business(request)
        _assert_outreach_access(request.user, business, obj=None, action=Actions.VIEW)
        serializer = workspace.MessagePreviewInput(data=request.data)
        serializer.is_valid(raise_exception=True)
        return Response(workspace.message_preview(business, request.user, serializer.validated_data),
            headers={"Cache-Control": "private, no-store"})

    @action(detail=False, methods=["post"], url_path="workspace-draft")
    def create_workspace_draft(self, request):
        business = _resolve_accessible_business(request)
        _assert_outreach_access(request.user, business, obj=None)
        return self._save_workspace_draft(request, business)

    @action(detail=True, methods=["patch"], url_path="workspace-draft")
    def update_workspace_draft(self, request, pk=None):
        campaign = self.get_object()
        _assert_outreach_access(request.user, campaign.business, obj=campaign)
        return self._save_workspace_draft(request, campaign.business, campaign)

    def _save_workspace_draft(self, request, business, campaign=None):
        serializer = workspace.DraftInput(data=request.data)
        serializer.is_valid(raise_exception=True)
        saved = workspace.save_draft(business, request.user, serializer.validated_data, campaign=campaign)
        return Response(ServiceCampaignSerializer(saved, context=self.get_serializer_context()).data,
                        status=200 if campaign else 201)

    @action(detail=True, methods=["post"], url_path="workspace-launch")
    def workspace_launch(self, request, pk=None):
        campaign = self.get_object()
        _assert_outreach_access(request.user, campaign.business, obj=campaign)
        serializer = workspace.LaunchInput(data=request.data)
        serializer.is_valid(raise_exception=True)
        try:
            result = workspace.launch_draft(campaign, request.user, serializer.validated_data)
        except ValueError as exc:
            raise ValidationError({"campaign": sanitize_error_text(exc)}) from exc
        return Response(result)

    @action(detail=True, methods=["get"], url_path="preview-audience")
    def preview_audience(self, request, pk=None):
        campaign = self.get_object()
        return Response(preview_campaign_audience(campaign, actor=request.user))

    @action(detail=True, methods=["post"])
    def prepare(self, request, pk=None):
        campaign = self.get_object()
        _assert_outreach_access(request.user, campaign.business, obj=campaign)
        self._legacy_only(campaign)
        try:
            result = prepare_campaign_recipients(campaign, client_ids=request.data.get("client_ids"))
        except ValueError as exc:
            raise ValidationError({"campaign": sanitize_error_text(exc)}) from exc
        return Response({"campaign": OutreachCampaignSerializer(campaign, context={"request": request}).data, **result})

    @action(detail=True, methods=["post"])
    def launch(self, request, pk=None):
        campaign = self.get_object()
        _assert_outreach_access(request.user, campaign.business, obj=campaign)
        self._legacy_only(campaign)
        try:
            result = launch_campaign(campaign)
        except ValueError as exc:
            raise ValidationError({"campaign": sanitize_error_text(exc)}) from exc
        return Response({"campaign": OutreachCampaignSerializer(campaign, context={"request": request}).data, **result})

    @action(detail=True, methods=["post"], url_path="refresh-status")
    def refresh_status(self, request, pk=None):
        campaign = self.get_object()
        counts = refresh_campaign_status(campaign)
        return Response({"campaign": OutreachCampaignSerializer(campaign, context={"request": request}).data, "counts": counts})

    @action(detail=True, methods=["get"])
    def stats(self, request, pk=None):
        campaign = self.get_object()
        return Response(campaign_stats(campaign))

    @action(detail=True, methods=["get"], url_path="launch-checklist")
    def launch_checklist(self, request, pk=None):
        campaign = self.get_object()
        return Response(campaign_launch_checklist(campaign))

    @action(detail=False, methods=["get"], url_path="appointment-automation-status")
    def appointment_automation_status(self, request):
        business = _resolve_accessible_business(request)
        assert_resource_enabled(business, Resources.NOTIFICATIONS)
        assert_can(request.user, business, Resources.NOTIFICATIONS, Actions.VIEW)
        return Response(appointment_automation_status(business, actor=request.user))

    @action(detail=True, methods=["post"], url_path="retry-failed")
    def retry_failed(self, request, pk=None):
        campaign = self.get_object()
        _assert_outreach_access(request.user, campaign.business, obj=campaign)
        self._legacy_only(campaign)
        try:
            result = retry_failed_recipients(
                campaign,
                retryable_only=str(request.data.get("retryable_only", "")).lower() in {"1", "true", "yes"},
                delay_minutes=int(request.data.get("delay_minutes") or 0),
            )
        except ValueError as exc:
            raise ValidationError({"campaign": sanitize_error_text(exc)}) from exc
        return Response({"campaign": OutreachCampaignSerializer(campaign, context={"request": request}).data, **result})

    @action(detail=True, methods=["post"])
    def cancel(self, request, pk=None):
        campaign = self.get_object()
        _assert_outreach_access(request.user, campaign.business, obj=campaign)
        try:
            result = cancel_campaign(campaign, request=request, reason=str(request.data.get("reason") or ""))
        except ValueError as exc:
            raise ValidationError({"campaign": sanitize_error_text(exc)}) from exc
        return Response({"campaign": OutreachCampaignSerializer(campaign, context={"request": request}).data, **result})


class OutreachRecipientViewSet(TenantModelViewSet):
    queryset = OutreachRecipient.objects.select_related("business", "campaign", "client", "notification")
    serializer_class = OutreachRecipientSerializer
    access_resource = "notifications"

    def perform_destroy(self, instance):
        OutreachCampaignViewSet._legacy_only(instance.campaign)
        super().perform_destroy(instance)

    def get_queryset(self):
        queryset = super().get_queryset()
        limited = workspace.limited_branch_businesses(accessible_businesses(self.request.user), self.request.user)
        queryset = queryset.exclude(Q(business_id__in=limited, campaign__workspace__isnull=False) & ~Q(campaign__created_by=self.request.user))
        campaign_id = self.request.query_params.get("campaign")
        status_filter = self.request.query_params.get("status")
        if campaign_id:
            queryset = queryset.filter(campaign_id=campaign_id)
        if status_filter:
            queryset = queryset.filter(status=status_filter)
        return queryset


class OutreachConsentViewSet(TenantModelViewSet):
    queryset = OutreachConsent.objects.select_related("business", "client")
    serializer_class = OutreachConsentSerializer
    access_resource = "notifications"
    action_permission_map = {
        **TenantModelViewSet.action_permission_map,
        "bulk_import": Actions.MANAGE,
        "bulk_import_file": Actions.MANAGE,
    }

    def get_queryset(self):
        queryset = super().get_queryset()
        client_id = self.request.query_params.get("client")
        channel = self.request.query_params.get("channel")
        status_filter = self.request.query_params.get("status")
        if client_id:
            queryset = queryset.filter(client_relation_q(self.request.user), client_id=client_id)
        if channel:
            queryset = queryset.filter(channel=channel)
        if status_filter:
            queryset = queryset.filter(status=status_filter)
        return queryset

    def get_parser_classes(self):
        if getattr(self, "action", "") == "bulk_import_file":
            return [MultiPartParser, FormParser]
        return [JSONParser]

    def perform_create(self, serializer):
        _assert_outreach_access(self.request.user, serializer.validated_data.get("business"),
                              action=self.get_access_action(), obj=self._scope_candidate_from_serializer(serializer))
        serializer.save()

    def perform_update(self, serializer):
        _assert_outreach_access(self.request.user, serializer.validated_data.get("business") or serializer.instance.business,
                              action=self.get_access_action(), obj=self._scope_candidate_from_serializer(serializer))
        serializer.save()

    @action(detail=False, methods=["post"], url_path="bulk-import")
    def bulk_import(self, request):
        business_id = request.data.get("business")
        channel = request.data.get("channel")
        status_value = request.data.get("status") or OutreachConsent.Statuses.OPTED_IN
        source = request.data.get("source") or "manual_import"
        rows = request.data.get("rows") or []
        if not isinstance(rows, list):
            raise ValidationError({"rows": "Rows must be a list."})

        business = self._resolve_business_for_import(business_id)
        _assert_outreach_access(request.user, business, obj=OutreachConsent(business=business))
        result = self._import_rows(business=business, rows=rows, default_channel=channel, default_status=status_value, default_source=source)
        return Response(result)

    @action(detail=False, methods=["post"], url_path="bulk-import-file")
    def bulk_import_file(self, request):
        upload = request.FILES.get("file")
        if not upload:
            raise ValidationError({"file": "File is required."})
        validate_file_upload(
            upload,
            allowed_extensions=["csv", "xlsx"],
            allowed_content_types=[
                "text/csv",
                "application/csv",
                "application/vnd.ms-excel",
                "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet",
            ],
        )
        business = self._resolve_business_for_import(request.data.get("business"))
        _assert_outreach_access(request.user, business, obj=OutreachConsent(business=business))
        rows = read_consent_upload(upload)
        result = self._import_rows(
            business=business,
            rows=rows,
            default_channel=request.data.get("channel"),
            default_status=request.data.get("status") or OutreachConsent.Statuses.OPTED_IN,
            default_source=request.data.get("source") or "file_import",
            filename=getattr(upload, "name", ""),
        )
        return Response(result)

    def _import_rows(self, *, business, rows, default_channel, default_status, default_source, filename=""):
        if default_channel and default_channel not in OutreachConsent.Channels.values:
            raise ValidationError({"channel": "Unsupported channel."})
        if default_status and default_status not in OutreachConsent.Statuses.values:
            raise ValidationError({"status": "Unsupported status."})
        imported = 0
        skipped = []
        now = timezone.now()
        for index, row in enumerate(rows):
            if not isinstance(row, dict):
                skipped.append({"index": index, "reason": "Row must be an object."})
                continue
            channel = row.get("channel") or default_channel
            status_value = row.get("status") or default_status
            source = row.get("source") or default_source
            if channel not in OutreachConsent.Channels.values:
                skipped.append({"index": index, "reason": "Unsupported channel.", "row": row})
                continue
            if status_value not in OutreachConsent.Statuses.values:
                skipped.append({"index": index, "reason": "Unsupported status.", "row": row})
                continue
            client = self._find_client(business, row)
            if client is None:
                skipped.append({"index": index, "reason": "Client was not found.", "row": row})
                continue
            defaults = {
                "status": status_value,
                "source": str(source or ""),
                "note": str(row.get("note") or ""),
                "evidence_json": {"import_row": row, "imported_by": self.request.user.id, "filename": filename},
            }
            if status_value == OutreachConsent.Statuses.OPTED_IN:
                defaults["opted_in_at"] = now
                defaults["opted_out_at"] = None
            if status_value == OutreachConsent.Statuses.OPTED_OUT:
                defaults["opted_out_at"] = now
            OutreachConsent.objects.update_or_create(
                business=business,
                client=client,
                channel=channel,
                defaults=defaults,
            )
            imported += 1
        return {"imported": imported, "skipped": skipped, "total_rows": len(rows)}

    def _resolve_business_for_import(self, business_id):
        businesses = accessible_businesses(self.request.user)
        if business_id:
            business = businesses.filter(id=business_id).first()
            if business is None:
                raise ValidationError({"business": "Business was not found."})
            return business
        business = businesses.order_by("id").first()
        if business is None:
            raise ValidationError({"business": "Business is required."})
        return business

    def _find_client(self, business, row):
        client_id = row.get("client") or row.get("client_id")
        if client_id:
            return Client.objects.filter(business=business, id=client_id, is_archived=False).first()
        phone = str(row.get("phone") or "").strip()
        email = str(row.get("email") or "").strip()
        if phone:
            client = Client.objects.filter(business=business, phone=phone, is_archived=False).first()
            if client:
                return client
        if email:
            return Client.objects.filter(business=business, email=email, is_archived=False).first()
        return None


def _assert_outreach_access(user, business, *, obj, action=Actions.MANAGE):
    if business is None:
        raise ValidationError({"business": "Business is required."})
    assert_resource_enabled(business, Resources.NOTIFICATIONS)
    assert_can(user, business, Resources.NOTIFICATIONS, action, obj=obj)
    if business.owner_id == getattr(user, "id", None):
        return
    if not BusinessMember.objects.filter(business=business, user=user, is_active=True,
                                         crm_access__notifications__outreach="business").exists():
        raise PermissionDenied("Campaign access is required.")


def _resolve_accessible_business(request):
    businesses = accessible_businesses(request.user)
    business_id = request.query_params.get("business")
    if business_id:
        business = businesses.filter(id=business_id).first()
        if business is None:
            raise ValidationError({"business": "Business was not found."})
        return business
    business = businesses.order_by("id").first()
    if business is None:
        raise ValidationError({"business": "Business is required."})
    return business
