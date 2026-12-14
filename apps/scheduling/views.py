from apps.core.custom_field_filters import filter_custom_field
from apps.core.client_projection import client_relation_q
from datetime import datetime, time, timedelta

from django.db import transaction
from django.db.models import Count, Exists, OuterRef, Q
from django.utils import timezone
from django.utils.dateparse import parse_date, parse_datetime
from rest_framework import status
from rest_framework.decorators import action
from rest_framework.exceptions import ValidationError
from rest_framework.pagination import PageNumberPagination
from rest_framework.response import Response

from apps.activities.serializers import NoteSerializer
from apps.branches.access import assert_all_branch_access, has_all_branch_access
from apps.businesses.access import Actions, Resources, assert_can, can
from apps.core.crm_cards import appointment_crm_card
from apps.core.domain_errors import InvalidTransition, ScheduleConflict
from apps.core.idempotency import IdempotentCRMCreateMixin, CRMCommandResult, run_idempotent_crm_command
from apps.core.permissions import user_can_access_business
from apps.core.viewsets import TenantModelViewSet
from apps.businesses.models import Business
from apps.scheduling.availability import appointment_duration_minutes
from apps.scheduling.models import Appointment, AppointmentMessageSetting, Resource, WorkingHours
from apps.scheduling.serializers import (
    AppointmentCompleteSerializer,
    AppointmentMessageSettingSerializer,
    AppointmentMessageDraftSerializer,
    AppointmentRescheduleSerializer,
    AppointmentSerializer,
    AppointmentStatusReasonSerializer,
    AppointmentVersionSerializer,
    RecordCreateSerializer,
    AvailableSlotSerializer,
    ResourceSerializer,
    WorkingHoursSerializer,
)
from apps.scheduling.services import (
    add_appointment_note,
    apply_working_hours_preset,
    cancel_appointment,
    complete_appointment,
    confirm_appointment,
    ensure_appointment_message_settings,
    get_available_slots,
    handle_appointment_created,
    mark_appointment_no_show,
    reschedule_appointment,
    sync_appointment_after_update,
    validate_appointment_availability,
)
from apps.services.models import Service


def _business_zone(business):
    try:
        from zoneinfo import ZoneInfo

        return ZoneInfo(business.timezone)
    except Exception:
        return timezone.get_current_timezone()


def _parse_range_boundary(value, *, business, end_of_date=False):
    if not value:
        return None
    parsed_datetime = parse_datetime(value)
    if parsed_datetime is not None:
        if timezone.is_naive(parsed_datetime):
            return timezone.make_aware(parsed_datetime, _business_zone(business))
        return parsed_datetime
    parsed_date = parse_date(value)
    if parsed_date is None:
        raise ValidationError("start_from and start_to must be ISO datetime or YYYY-MM-DD.")
    boundary_time = time.min
    boundary = datetime.combine(parsed_date, boundary_time)
    return timezone.make_aware(boundary, _business_zone(business))


class ResourcePagination(PageNumberPagination):
    page_size = 20
    page_size_query_param = "page_size"
    max_page_size = 100


from apps.branches.staff_views import ResourceLifecycleMixin


class ResourceViewSet(ResourceLifecycleMixin, TenantModelViewSet):
    queryset = Resource.objects.select_related("business", "linked_user")
    serializer_class = ResourceSerializer
    pagination_class = ResourcePagination

    @transaction.atomic
    def perform_create(self, serializer):
        super().perform_create(serializer)

    @transaction.atomic
    def perform_update(self, serializer):
        Business.objects.select_for_update().get(pk=serializer.instance.business_id)
        from apps.branches.staff_lifecycle import assert_staff_scope
        assert_staff_scope(self.request.user, serializer.instance)
        super().perform_update(serializer)

    def perform_destroy(self, instance):
        raise ValidationError({"resource": "Deactivate this resource to preserve its schedule and appointment history."})

    @transaction.atomic
    def destroy(self, request, *args, **kwargs):
        return super().destroy(request, *args, **kwargs)

    def get_queryset(self, apply_filters=True):
        individual_schedule = WorkingHours.objects.filter(
            business_id=OuterRef("business_id"),
            resource_id=OuterRef("pk"),
        )
        queryset = super().get_queryset().annotate(
            appointment_count=Count(
                "appointments",
                filter=Q(appointments__is_archived=False),
                distinct=True,
            ) + Count("reservations", filter=Q(reservations__appointment__is_archived=False), distinct=True),
            has_individual_schedule=Exists(individual_schedule),
        )
        params = self.request.query_params
        if params.get("section") == "schedule" and (self.action != "list" or not params.get("branch")):
            return queryset.none()
        business_id = params.get("business")
        if business_id:
            queryset = queryset.filter(business_id=business_id)
        if self.action == "list":
            queryset = filter_custom_field(queryset, actor=self.request.user, entity_type="specialist", params=self.request.query_params)
            group = params.get("resource_group")
            if group not in (None, "", "staff", "physical"):
                raise ValidationError({"resource_group": "Select staff or physical resources."})
            if group == "staff":
                queryset = queryset.filter(resource_type=Resource.ResourceTypes.STAFF)
            elif group == "physical":
                queryset = queryset.exclude(resource_type=Resource.ResourceTypes.STAFF)
            branch_id = params.get("branch")
            if branch_id:
                from apps.branches.access import assert_branch_access
                from apps.branches.models import Branch
                if not branch_id.isdecimal():
                    raise ValidationError({"branch": "Select a branch of this business."})
                branch = Branch.objects.select_related("business").filter(
                    pk=branch_id, business_id__in=queryset.values("business_id")
                ).first()
                if branch is None:
                    return queryset.none()
                assert_branch_access(self.request.user, branch.business, branch)
                queryset = queryset.filter(business=branch.business)
                staff_scope = Q(branch_assignments__branch=branch)
                if branch.uses_business_defaults:
                    staff_scope = Q(resource_type=Resource.ResourceTypes.STAFF) | Q(branch__isnull=True)
                queryset = queryset.filter(Q(branch=branch) | staff_scope).distinct()
        if not apply_filters:
            return queryset

        search = (params.get("search") or "").strip()
        resource_type = params.get("resource_type")
        resource_status = params.get("status")
        if search:
            queryset = queryset.filter(
                Q(name__icontains=search)
                | Q(linked_user__full_name__icontains=search)
                | Q(linked_user__email__icontains=search)
            )
        if resource_type in Resource.ResourceTypes.values:
            queryset = queryset.filter(resource_type=resource_type)
        if resource_status == "active":
            queryset = queryset.filter(is_active=True)
        elif resource_status == "inactive":
            queryset = queryset.filter(is_active=False)
        return queryset

    def list(self, request, *args, **kwargs):
        summary_queryset = self.get_queryset(apply_filters=False)
        summary = {
            "active": summary_queryset.filter(is_active=True).count(),
            "staff": summary_queryset.filter(
                is_active=True,
                resource_type=Resource.ResourceTypes.STAFF,
            ).count(),
            "with_individual_schedule": summary_queryset.filter(
                is_active=True,
                has_individual_schedule=True,
            ).count(),
        }
        response = super().list(request, *args, **kwargs)
        if isinstance(response.data, dict):
            response.data["summary"] = summary
        return response

    def get_access_resource(self):
        if self.action in {"list", "retrieve", "options"}:
            return Resources.CLINIC_SCHEDULE if self.request.query_params.get("section") == "schedule" else Resources.APPOINTMENTS
        return Resources.SETTINGS

    def get_access_action(self):
        if self.action in {"list", "retrieve", "options"}:
            return Actions.VIEW
        return Actions.UPDATE

    @action(detail=False, methods=["get"], url_path="options")
    def options(self, request):
        """Return the complete tenant-scoped resource set for form selectors."""
        queryset = self.filter_queryset(self.get_queryset()).order_by("name", "id")
        return Response(self.get_serializer(queryset, many=True).data)


class WorkingHoursViewSet(TenantModelViewSet):
    queryset = WorkingHours.objects.select_related("business", "resource")
    serializer_class = WorkingHoursSerializer

    @transaction.atomic
    def perform_create(self, serializer):
        business = Business.objects.select_for_update().get(pk=serializer.validated_data["business"].pk)
        assert_all_branch_access(self.request.user, business)
        super().perform_create(serializer)

    @transaction.atomic
    def perform_update(self, serializer):
        business = Business.objects.select_for_update().get(pk=serializer.instance.business_id)
        assert_all_branch_access(self.request.user, business)
        super().perform_update(serializer)

    @transaction.atomic
    def destroy(self, request, *args, **kwargs):
        business = Business.objects.select_for_update().get(pk=self.get_object().business_id)
        assert_all_branch_access(request.user, business)
        return super().destroy(request, *args, **kwargs)

    def get_queryset(self):
        queryset = super().get_queryset()
        business_id = self.request.query_params.get("business")
        resource_id = self.request.query_params.get("resource")
        if business_id:
            queryset = queryset.filter(business_id=business_id)
        if resource_id:
            queryset = queryset.filter(resource_id=resource_id)
        return queryset

    def get_access_resource(self):
        if self.action in {"list", "retrieve"}:
            return Resources.CLINIC_SCHEDULE if self.request.query_params.get("section") == "schedule" else Resources.APPOINTMENTS
        return Resources.CLINIC_SCHEDULE

    def get_access_action(self):
        if self.action in {"list", "retrieve"}:
            return Actions.VIEW
        return Actions.UPDATE

    @action(detail=False, methods=["post"], url_path="apply-preset")
    def apply_preset(self, request):
        business_id = request.data.get("business")
        preset = request.data.get("preset")
        resource_id = request.data.get("resource")

        if not business_id or not preset:
            raise ValidationError("business and preset are required.")

        business = Business.objects.filter(id=business_id).first()
        if not business or not user_can_access_business(request.user, business):
            raise ValidationError("Business is not available.")
        assert_can(request.user, business, Resources.CLINIC_SCHEDULE, Actions.UPDATE)
        assert_all_branch_access(request.user, business)

        resource = None
        if resource_id:
            resource = Resource.objects.filter(id=resource_id, business=business).first()
            if not resource:
                raise ValidationError("Resource is not available.")

        try:
            working_hours = apply_working_hours_preset(business, preset, resource=resource)
        except ValueError as exc:
            raise ValidationError({"preset": "The selected working-hours preset is not valid."}) from exc

        serializer = self.get_serializer(working_hours, many=True)
        return Response({"preset": preset, "count": len(working_hours), "results": serializer.data})

    @action(detail=False, methods=["post"], url_path="bulk-upsert-week")
    def bulk_upsert_week(self, request):
        business_id = request.data.get("business")
        resource_id = request.data.get("resource")
        days = request.data.get("days")

        if not business_id or not isinstance(days, list):
            raise ValidationError("business and days are required.")

        business = Business.objects.filter(id=business_id).first()
        if not business or not user_can_access_business(request.user, business):
            raise ValidationError("Business is not available.")
        assert_can(request.user, business, Resources.CLINIC_SCHEDULE, Actions.UPDATE)
        assert_all_branch_access(request.user, business)

        resource = None
        if resource_id:
            resource = Resource.objects.filter(id=resource_id, business=business).first()
            if not resource:
                raise ValidationError("Resource is not available.")

        weekdays = [day.get("weekday") for day in days if isinstance(day, dict)]
        if len(days) != len(weekdays):
            raise ValidationError("Each day must be an object.")
        if len(set(weekdays)) != len(weekdays):
            raise ValidationError("Duplicate weekdays are not allowed.")

        serializers = []
        for day in days:
            existing = WorkingHours.objects.filter(
                business=business,
                resource=resource,
                weekday=day.get("weekday"),
            ).first()
            payload = {
                "business": business.id,
                "resource": resource.id if resource else None,
                "weekday": day.get("weekday"),
                "start_time": day.get("start_time"),
                "end_time": day.get("end_time"),
                "is_day_off": day.get("is_day_off", False),
            }
            serializer = self.get_serializer(existing, data=payload)
            serializer.is_valid(raise_exception=True)
            serializers.append(serializer)

        with transaction.atomic():
            Business.objects.select_for_update().get(pk=business.pk)
            working_hours = [serializer.save() for serializer in serializers]

        serializer = self.get_serializer(working_hours, many=True)
        return Response({"count": len(working_hours), "results": serializer.data})


class AppointmentMessageSettingViewSet(TenantModelViewSet):
    queryset = AppointmentMessageSetting.objects.select_related("business")
    serializer_class = AppointmentMessageSettingSerializer
    access_resource = Resources.CLINIC_MESSAGES
    http_method_names = ["get", "post", "patch", "head", "options"]

    action_permission_map = {**TenantModelViewSet.action_permission_map, "create": Actions.UPDATE}

    def create(self, request, *args, **kwargs):
        serializer = AppointmentMessageDraftSerializer(data=request.data, context=self.get_serializer_context())
        serializer.is_valid(raise_exception=True)
        self._enforce_business_access(serializer)
        draft = serializer.save()
        return Response(self.get_serializer(draft).data, status=201)

    def perform_update(self, serializer):
        from apps.scheduling.message_settings import update_appointment_message_setting
        self._enforce_business_access(serializer)
        serializer.instance = update_appointment_message_setting(request=self.request, setting=serializer.instance, changes=serializer.validated_data)

    def list(self, request, *args, **kwargs):
        business_id = request.query_params.get("business")
        business = Business.objects.filter(id=business_id).first() if business_id else Business.objects.filter(owner=request.user).first()
        if not business or not user_can_access_business(request.user, business):
            raise ValidationError("Business is not available.")
        assert_can(request.user, business, Resources.CLINIC_MESSAGES, Actions.VIEW)
        settings = ensure_appointment_message_settings(business)
        serializer = self.get_serializer([*settings, *self.get_queryset().filter(business=business, is_custom=True).order_by("pk")], many=True)
        if request.query_params.get("include_access") == "1":
            can_edit = (can(request.user, business, Resources.CLINIC_MESSAGES, Actions.UPDATE).allowed
                        and has_all_branch_access(request.user, business))
            return Response({"results": serializer.data, "can_edit": can_edit})
        return Response(serializer.data)


class AppointmentViewSet(IdempotentCRMCreateMixin, TenantModelViewSet):
    queryset = Appointment.objects.select_related("business", "client", "lead", "lead__responsible_user", "service", "resource", "resource__linked_user", "responsible_user", "source_conversation", "second_resource", "second_room", "booking_assistant__user", "booking_curator__user", "booking_inviter")
    serializer_class = AppointmentSerializer

    @action(detail=False, methods=["get", "post"], url_path="dental-booking-catalog")
    def dental_booking_catalog(self, request):
        from .dental_booking_catalog import DentalBookingCatalogRequest, booking_catalog

        creating = request.method == "POST"
        query = DentalBookingCatalogRequest(data=request.data if creating else request.query_params)
        query.is_valid(raise_exception=True)
        values = query.validated_data
        if creating and ("label" not in values or "kind" not in values):
            raise ValidationError("Provide an option type and label.")
        return Response(booking_catalog(actor=request.user, business_id=values["business"],
            kind=values.get("kind"), label=values["label"] if creating else None))

    @action(detail=False, methods=["get"], url_path="calendar-summary")
    def calendar_summary(self, request):
        from apps.businesses.capabilities import assert_resource_enabled
        from apps.scheduling.calendar_summary import CalendarSummaryQuery, calendar_summary

        query = CalendarSummaryQuery(data={key: value for key, value in request.query_params.items() if value != ""})
        query.is_valid(raise_exception=True)
        queryset = self.get_queryset()
        business = Business.objects.get(pk=query.validated_data["business"])
        assert_resource_enabled(business, Resources.APPOINTMENTS)
        assert_can(request.user, business, Resources.APPOINTMENTS, Actions.VIEW)
        return Response(calendar_summary(queryset, filters=query.validated_data, zone=_business_zone(business)))

    @action(detail=False, methods=["get"], url_path="legacy-links")
    def legacy_links(self, request):
        from apps.scheduling.legacy_record_links import LegacyRecordQuery, legacy_record_links
        from apps.scheduling.record_workspace import RecordWorkspacePagination

        query = LegacyRecordQuery(data=request.query_params)
        query.is_valid(raise_exception=True)
        scoped = self.get_queryset()
        business = Business.objects.get(pk=query.validated_data["business"])
        linked, source = legacy_record_links(scoped, actor=request.user, business=business,
            kind=query.validated_data["kind"], object_id=query.validated_data["object_id"])
        paginator = RecordWorkspacePagination()
        page = paginator.paginate_queryset(linked, request, view=self)
        response = paginator.get_paginated_response(self.get_serializer(page, many=True).data)
        response.data["source"] = source
        return response

    @action(detail=False, methods=["get"], url_path="workspace")
    def workspace(self, request):
        from apps.scheduling.record_workspace import (
            RecordWorkspacePagination, RecordWorkspaceQuery, record_workspace,
        )

        query = RecordWorkspaceQuery(data={key: value for key, value in request.query_params.items() if value != ""})
        query.is_valid(raise_exception=True)
        scoped = self.get_queryset()
        filters = query.validated_data
        zone = None
        if "from_time" in filters:
            from apps.businesses.profiles import profile_spec

            business = Business.objects.get(pk=filters["business"])
            profile = profile_spec(business)
            if profile is None or profile.key != "dentistry":
                raise ValidationError({"from_time": "Time windows require the dentistry profile."})
            zone = _business_zone(business)
        queryset, summary = record_workspace(scoped, actor=request.user, filters=filters, zone=zone)
        paginator = RecordWorkspacePagination()
        page = paginator.paginate_queryset(queryset, request, view=self)
        response = paginator.get_paginated_response(self.get_serializer(page, many=True).data)
        response.data["summary"] = summary
        return response

    @action(detail=False, methods=["post"], url_path="create-record")
    def create_record(self, request):
        return self._create_record(request)

    @action(detail=False, methods=["post"], url_path="create-record-with-preparation")
    def create_record_with_preparation(self, request):
        return self._create_record(request, require_preparation=True)

    def _create_record(self, request, *, require_preparation=False):
        from apps.businesses.capabilities import assert_resource_enabled
        from apps.scheduling.record_commands import create_record

        serializer = RecordCreateSerializer(data=request.data)
        serializer.is_valid(raise_exception=True)
        values = serializer.validated_data
        if require_preparation and not values.get("booking_preparation"):
            raise ValidationError({"booking_preparation": "Provide the visit preparation."})
        business = values["business"]
        assert_resource_enabled(business, Resources.APPOINTMENTS)
        assert_can(request.user, business, Resources.APPOINTMENTS, Actions.CREATE)
        if values["client"].business_id != business.pk:
            raise ValidationError("Client must belong to the selected business.")
        assert_resource_enabled(business, Resources.CLIENTS)
        assert_can(request.user, business, Resources.CLIENTS, Actions.VIEW, obj=values["client"])
        conversation = values.get("source_conversation")
        if conversation:
            if conversation.business_id != business.pk or conversation.client_id != values["client"].pk:
                raise ValidationError("Conversation must match the selected client and business.")
            assert_resource_enabled(business, Resources.CONVERSATIONS)
            assert_can(request.user, business, Resources.CONVERSATIONS, Actions.VIEW, obj=conversation)
            assert_can(request.user, business, Resources.CONVERSATIONS, Actions.UPDATE, obj=conversation)

        def operation():
            appointment = create_record(actor=request.user, **values)
            return CRMCommandResult(data={"id": appointment.pk}, status_code=201, resource=appointment)

        payload = request.data
        if "booking_allergy_probe" in values:
            from apps.medical.identity_crypto import medical_request_digest

            payload = {**payload, "booking_allergy_probe": medical_request_digest(
                payload["booking_allergy_probe"], business_id=business.pk)}
        command = run_idempotent_crm_command(business=business, actor=request.user,
            action="appointment.create_record", idempotency_key=request.headers.get("Idempotency-Key", ""),
            payload=payload, operation=operation)
        appointment = self.queryset.filter(business=business, pk=command.data["id"]).first()
        data = (self.get_serializer(appointment).data if appointment and
                can(request.user, business, Resources.APPOINTMENTS, Actions.VIEW, obj=appointment).allowed
                else {"read_restricted": True})
        return Response(data, status=command.status_code)

    @action(detail=False, methods=["get"], url_path="booking-preparation-access")
    def booking_preparation_access(self, request):
        from django.shortcuts import get_object_or_404
        from apps.businesses.capabilities import assert_resource_enabled
        from .booking_preparation_serializers import BookingPreparationAccessInput
        from .models import AppointmentBookingPreparation

        query = BookingPreparationAccessInput(data=request.query_params)
        query.is_valid(raise_exception=True)
        business = get_object_or_404(Business, pk=query.validated_data["business"], business_type=Business.BusinessTypes.DENTISTRY)
        assert_resource_enabled(business, Resources.APPOINTMENTS)
        assert_can(request.user, business, Resources.APPOINTMENTS, Actions.CREATE)
        # Readiness includes the additive table. An older or partially migrated server cannot accept preparations.
        AppointmentBookingPreparation.objects.filter(appointment__business=business).exists()
        return Response({"enabled": True})

    @action(detail=False, methods=["get"], url_path="booking-preparation-templates")
    def booking_preparation_templates(self, request):
        from .booking_preparation import list_booking_templates
        from .booking_preparation_serializers import BookingTemplateListInput

        query = BookingTemplateListInput(data=request.query_params)
        query.is_valid(raise_exception=True)
        return Response(list_booking_templates(actor=request.user, business_id=query.validated_data["business"],
            branch_id=query.validated_data["branch"], before_id=query.validated_data.get("before_id")),
            headers={"Cache-Control": "no-store, private"})

    @action(detail=True, methods=["get"], url_path="booking-preparation")
    def booking_preparation(self, request, pk=None):
        from .booking_preparation import read_booking_preparation

        return Response(read_booking_preparation(actor=request.user, appointment=self.get_object()))

    @action(detail=True, methods=["post"], url_path="booking-preparation/discard")
    def discard_preparation(self, request, pk=None):
        from .booking_preparation import discard_booking_preparation
        from .booking_preparation_serializers import DiscardBookingPreparationInput

        serializer = DiscardBookingPreparationInput(data=request.data)
        serializer.is_valid(raise_exception=True)
        discard_booking_preparation(actor=request.user, appointment=self.get_object(), **serializer.validated_data)
        return Response(status=status.HTTP_204_NO_CONTENT)

    def get_queryset(self):
        queryset = super().get_queryset()
        if self.action in {"list", "workspace"}:
            queryset = filter_custom_field(queryset, actor=self.request.user, entity_type="appointment", params=self.request.query_params)
        business_id = self.request.query_params.get("business")
        business = None
        if business_id:
            business = Business.objects.filter(id=business_id).first()
            if not business or not user_can_access_business(self.request.user, business):
                raise ValidationError("Business is not available.")
            queryset = queryset.filter(business=business)

        service_id = self.request.query_params.get("service")
        branch_id = self.request.query_params.get("branch")
        if branch_id:
            queryset = queryset.filter(branch_id=branch_id)
        resource_id = self.request.query_params.get("resource")
        status = self.request.query_params.get("status")
        if service_id:
            queryset = queryset.filter(service_id=service_id)
        if resource_id:
            queryset = queryset.filter(Q(resource_id=resource_id) | Q(second_resource_id=resource_id) |
                                       Q(reserved_resources__resource_id=resource_id)).distinct()
        if status:
            queryset = queryset.filter(status=status)

        start_from = self.request.query_params.get("start_from")
        start_to = self.request.query_params.get("start_to")
        if start_from or start_to:
            if business is None:
                raise ValidationError("business is required when filtering appointments by date range.")
            from_boundary = _parse_range_boundary(start_from, business=business) if start_from else None
            to_boundary = _parse_range_boundary(start_to, business=business) if start_to else None
            if from_boundary:
                queryset = queryset.filter(end_at__gt=from_boundary)
            if to_boundary:
                queryset = queryset.filter(start_at__lt=to_boundary)

        client_ids = self.parse_query_id_list("client_ids")
        if client_ids:
            queryset = queryset.filter(client_relation_q(self.request.user), client_id__in=client_ids)
        lead_ids = self.parse_query_id_list("lead_ids")
        if lead_ids:
            queryset = queryset.filter(lead_id__in=lead_ids)
        return queryset

    def perform_create(self, serializer):
        business = serializer.validated_data["business"]
        with transaction.atomic():
            Business.objects.select_for_update().get(pk=business.pk)
            from apps.branches.schedule import appointment_snapshot
            from apps.branches.access import assert_branch_access
            snapshot = appointment_snapshot(business, serializer.validated_data["service"],
                serializer.validated_data.get("resource"), serializer.validated_data.get("branch"))
            if snapshot["branch"]:
                assert_branch_access(self.request.user, business, snapshot["branch"], active=True)
            serializer.validated_data.update(snapshot)
            try:
                serializer.validated_data["end_at"] = validate_appointment_availability(
                    business,
                    serializer.validated_data["service"],
                    serializer.validated_data["start_at"],
                    resource=serializer.validated_data.get("resource"),
                    branch=serializer.validated_data.get("branch"),
                )
            except ValueError as exc:
                raise ScheduleConflict(errors={"start_at": "Choose another available time."}) from exc
            super().perform_create(serializer)
            handle_appointment_created(serializer.instance)

    def perform_update(self, serializer):
        previous_status = serializer.instance.status
        previous_start_at = serializer.instance.start_at
        previous_service_id = serializer.instance.service_id
        previous_resource_id = serializer.instance.resource_id
        super().perform_update(serializer)
        sync_appointment_after_update(
            appointment=serializer.instance,
            actor=self.request.user,
            previous_status=previous_status,
            previous_start_at=previous_start_at,
            previous_service_id=previous_service_id,
            previous_resource_id=previous_resource_id,
        )

    @action(detail=True, methods=["post"])
    def confirm(self, request, pk=None):
        appointment = self.get_object()
        assert_can(request.user, appointment.business, Resources.APPOINTMENTS, Actions.UPDATE, obj=appointment)
        serializer = AppointmentVersionSerializer(data=request.data)
        serializer.is_valid(raise_exception=True)
        try:
            appointment = confirm_appointment(appointment=appointment, actor=request.user, **serializer.validated_data)
        except ValueError as exc:
            raise InvalidTransition() from exc
        return Response(self.get_serializer(appointment).data)

    @action(detail=True, methods=["post"])
    def cancel(self, request, pk=None):
        appointment = self.get_object()
        assert_can(request.user, appointment.business, Resources.APPOINTMENTS, Actions.CANCEL, obj=appointment)
        serializer = AppointmentStatusReasonSerializer(data=request.data)
        serializer.is_valid(raise_exception=True)
        try:
            appointment = cancel_appointment(
                appointment=appointment,
                actor=request.user,
                reason=serializer.validated_data["reason"],
                request=request,
                expected_updated_at=serializer.validated_data.get("expected_updated_at"),
            )
        except ValueError as exc:
            raise InvalidTransition() from exc
        return Response(self.get_serializer(appointment).data)

    @action(detail=True, methods=["post"])
    def complete(self, request, pk=None):
        appointment = self.get_object()
        assert_can(request.user, appointment.business, Resources.APPOINTMENTS, Actions.UPDATE, obj=appointment)
        serializer = AppointmentCompleteSerializer(data=request.data)
        serializer.is_valid(raise_exception=True)
        try:
            appointment = complete_appointment(appointment=appointment, actor=request.user, request=request, **serializer.validated_data)
        except ValueError as exc:
            raise InvalidTransition() from exc
        return Response(self.get_serializer(appointment).data)

    @action(detail=True, methods=["post"], url_path="no-show")
    def no_show(self, request, pk=None):
        appointment = self.get_object()
        assert_can(request.user, appointment.business, Resources.APPOINTMENTS, Actions.UPDATE, obj=appointment)
        serializer = AppointmentStatusReasonSerializer(data=request.data)
        serializer.is_valid(raise_exception=True)
        try:
            appointment = mark_appointment_no_show(
                appointment=appointment,
                actor=request.user,
                reason=serializer.validated_data["reason"],
                request=request,
                expected_updated_at=serializer.validated_data.get("expected_updated_at"),
            )
        except ValueError as exc:
            raise InvalidTransition() from exc
        return Response(self.get_serializer(appointment).data)

    @action(detail=True, methods=["post"], url_path="add-note")
    def add_note(self, request, pk=None):
        appointment = self.get_object()
        assert_can(request.user, appointment.business, Resources.APPOINTMENTS, Actions.UPDATE, obj=appointment)
        text = str(request.data.get("text") or "").strip()
        if not text:
            raise ValidationError({"text": "This field is required."})
        note = add_appointment_note(
            appointment=appointment,
            actor=request.user,
            text=text,
            request=request,
        )
        return Response(NoteSerializer(note).data, status=status.HTTP_201_CREATED)

    @action(detail=True, methods=["post"])
    def reschedule(self, request, pk=None):
        appointment = self.get_object()
        assert_can(request.user, appointment.business, Resources.APPOINTMENTS, Actions.RESCHEDULE, obj=appointment)
        serializer = AppointmentRescheduleSerializer(data=request.data, context={"appointment": appointment})
        serializer.is_valid(raise_exception=True)
        try:
            appointment = reschedule_appointment(
                appointment=appointment,
                actor=request.user,
                start_at=serializer.validated_data["start_at"],
                resource=serializer.validated_data.get("resource", appointment.resource),
                branch=serializer.validated_data.get("branch", appointment.branch),
                reason=serializer.validated_data.get("reason", ""),
                request=request,
                expected_updated_at=serializer.validated_data.get("expected_updated_at"),
                expected_end_at=serializer.validated_data.get("expected_end_at"),
                use_service_duration=serializer.validated_data.get("use_service_duration", False),
                duration_minutes=serializer.validated_data.get("duration_minutes"),
                room_id=serializer.validated_data.get("room"),
            )
        except ValueError as exc:
            raise ScheduleConflict(errors={"start_at": "Choose another available time."}) from exc
        return Response(self.get_serializer(appointment).data)

    @action(detail=False, methods=["get"], url_path="available-slots")
    def available_slots(self, request):
        business_id = request.query_params.get("business_id")
        service_id = request.query_params.get("service_id")
        resource_id = request.query_params.get("resource_id")
        exclude_appointment_id = request.query_params.get("exclude_appointment_id")
        date_value = request.query_params.get("date")

        if not business_id or not date_value:
            raise ValidationError("business_id and date are required.")

        business = Business.objects.filter(id=business_id).first()
        if not business or not user_can_access_business(request.user, business):
            raise ValidationError("Business is not available.")

        service = Service.objects.filter(id=service_id, business=business).first() if service_id else None
        if service is None and (service_id or business.business_type != Business.BusinessTypes.DENTISTRY):
            raise ValidationError("Service is not available.")

        resource = None
        if resource_id:
            resource = Resource.objects.filter(id=resource_id, business=business).first()
            if not resource:
                raise ValidationError("Resource is not available.")

        exclude_appointment = None
        if exclude_appointment_id:
            exclude_appointment = Appointment.objects.filter(id=exclude_appointment_id, business=business).first()
            if not exclude_appointment:
                raise ValidationError("Appointment to exclude is not available.")

        service_is_current_for_reschedule = bool(
            exclude_appointment and exclude_appointment.service_id == getattr(service, "pk", None)
        )
        duration_mode = request.query_params.get("duration_mode", "preserve")
        if duration_mode not in ("preserve", "service"):
            raise ValidationError({"duration_mode": "Select preserve or service."})
        if service is not None and (not service.is_active or service.is_archived) and not service_is_current_for_reschedule:
            raise ValidationError("Service is not available for new bookings.")

        try:
            slot_date = datetime.strptime(date_value, "%Y-%m-%d").date()
        except ValueError as exc:
            raise ValidationError("date must be YYYY-MM-DD.") from exc

        from apps.branches.models import Branch
        from apps.branches.schedule import resolve_branch, booking_terms
        from apps.branches.access import assert_branch_access
        branch = None
        branch_id = request.query_params.get("branch_id")
        if branch_id:
            branch = Branch.objects.filter(pk=branch_id, business=business).first()
            if branch is None:
                raise ValidationError({"branch_id": "Branch is not available."})
        branch = resolve_branch(business, branch)
        if branch is not None:
            assert_branch_access(request.user, business, branch, active=True)
        if exclude_appointment:
            assert_can(request.user, business, Resources.APPOINTMENTS, Actions.UPDATE, obj=exclude_appointment)
        assert_can(request.user, business, Resources.APPOINTMENTS, Actions.VIEW)
        if "duration_minutes" in request.query_params:
            from .dental_reschedule import editable_slots

            if not service_is_current_for_reschedule or not resource or duration_mode != "preserve":
                raise ValidationError({"duration_minutes": "Select the current visit and a specialist."})
            assert_can(request.user, business, Resources.APPOINTMENTS, Actions.RESCHEDULE, obj=exclude_appointment)
            options = editable_slots(appointment=exclude_appointment, branch=branch, resource=resource,
                                     day=slot_date, minutes=request.query_params["duration_minutes"])
            return Response(AvailableSlotSerializer(options, many=True).data)
        _, duration, _ = booking_terms(business, service, resource, branch,
                                      appointment=exclude_appointment if duration_mode == "preserve" else None)
        if service_is_current_for_reschedule and duration_mode == "preserve":
            duration = appointment_duration_minutes(exclude_appointment)
        slots = get_available_slots(business, service, slot_date, resource=resource, exclude_appointment=exclude_appointment,
                                    branch=branch, duration_minutes=duration)
        if service is None:
            from .availability import dental_booking_slot_options

            payload = dental_booking_slot_options(business, branch, resource, slots, duration, exclude=exclude_appointment)
            return Response(AvailableSlotSerializer(payload, many=True).data)
        payload = [
            {"start_at": slot, "end_at": slot + timedelta(minutes=duration)}
            for slot in slots
        ]
        return Response(AvailableSlotSerializer(payload, many=True).data)

    @action(detail=True, methods=["get"], url_path="crm-card")
    def crm_card(self, request, pk=None):
        appointment = self.get_object()
        return Response(appointment_crm_card(appointment, actor=request.user))
