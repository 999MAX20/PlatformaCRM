from rest_framework import serializers
from apps.core.client_projection import ClientProjectionMixin

from apps.accounts.models import User
from apps.bots.models import BotConversation
from apps.clients.models import Client
from apps.businesses.models import Business
from apps.services.models import Service
from apps.leads.models import Lead
from apps.scheduling.models import Appointment, AppointmentMessageSetting, AppointmentResource, Resource, WorkingHours
from apps.scheduling.services import validate_appointment_availability
from apps.scheduling.resource_services import create_resource, update_resource, validate_week
from apps.scheduling.schedule_serializers import WeeklyDaySerializer
from apps.scheduling.working_hours import working_hours_write
from apps.branches.models import Branch
from apps.branches.schedule import appointment_snapshot, resolve_branch
from apps.branches.access import assert_branch_access


class ResourceSerializer(serializers.ModelSerializer):
    weekly_schedule = WeeklyDaySerializer(many=True, required=False, write_only=True)
    linked_user = serializers.PrimaryKeyRelatedField(queryset=User.objects.all(), required=False, allow_null=True)
    linked_user_name = serializers.SerializerMethodField()
    linked_user_email = serializers.EmailField(source="linked_user.email", read_only=True, allow_null=True)
    appointment_count = serializers.SerializerMethodField()
    has_individual_schedule = serializers.SerializerMethodField()

    class Meta:
        model = Resource
        fields = [
            "id",
            "business",
            "branch",
            "name",
            "resource_type",
            "linked_user",
            "linked_user_name",
            "linked_user_email",
            "is_active",
            "profession", "public_description", "contact_phone", "retired_at", "archived_at",
            "appointment_count",
            "has_individual_schedule",
            "weekly_schedule",
            "created_at",
            "updated_at",
        ]
        read_only_fields = ["created_at", "updated_at", "retired_at", "archived_at"]

    def get_linked_user_name(self, obj):
        if obj.linked_user is None:
            return ""
        return obj.linked_user.full_name or obj.linked_user.email

    def to_representation(self, instance):
        data = super().to_representation(instance)
        request = self.context.get("request")
        if request:
            from apps.businesses.access import Actions, Resources, can
            if not can(request.user, instance.business, Resources.SETTINGS, Actions.VIEW).allowed:
                data["contact_phone"] = ""
        return data

    def get_appointment_count(self, obj):
        annotated_count = getattr(obj, "appointment_count", None)
        if annotated_count is not None:
            return annotated_count
        from django.db.models import Q
        return Appointment.objects.filter(Q(resource=obj) | Q(reserved_resources__resource=obj), is_archived=False).distinct().count()

    def get_has_individual_schedule(self, obj):
        annotated_value = getattr(obj, "has_individual_schedule", None)
        if annotated_value is not None:
            return annotated_value
        return obj.working_hours.exists()

    def validate(self, attrs):
        if self.instance and self.instance.retired_at:
            raise serializers.ValidationError({"resource": "The specialist has retired; historical records are preserved."})
        if self.instance and attrs.get("resource_type", self.instance.resource_type) != self.instance.resource_type and self.instance.branch_assignments.exists():
            raise serializers.ValidationError({"resource_type": "A specialist assigned to branches cannot change resource type."})
        if "weekly_schedule" in attrs:
            if self.instance is not None:
                raise serializers.ValidationError({"weekly_schedule": "Use the working-hours editor to change an existing schedule."})
            validate_week(attrs["weekly_schedule"])
        business = attrs.get("business") or getattr(self.instance, "business", None)
        linked_user = attrs.get("linked_user", getattr(self.instance, "linked_user", None))
        # Retain an existing account link when CRM access is later disabled.
        # Only a new assignment must satisfy current account/membership rules.
        should_validate_link = (
            self.instance is None
            or getattr(linked_user, "pk", None) != self.instance.linked_user_id
            or getattr(business, "pk", None) != self.instance.business_id
        )
        if should_validate_link and linked_user is not None and business is not None:
            is_owner = business.owner_id == linked_user.id
            is_member = business.members.filter(user=linked_user, is_active=True).exists()
            if not linked_user.is_active or not (is_owner or is_member):
                raise serializers.ValidationError({"linked_user": "Linked user must be an active member of the selected business."})
        return attrs

    def create(self, validated_data):
        request = self.context.get("request")
        return create_resource(actor=request.user if request else None, **validated_data)

    def update(self, instance, validated_data):
        request = self.context.get("request")
        return update_resource(resource=instance, attributes=validated_data, actor=request.user if request else None)


class WorkingHoursSerializer(serializers.ModelSerializer):
    def create(self, validated_data):
        with working_hours_write(validated_data):
            return super().create(validated_data)

    def update(self, instance, validated_data):
        with working_hours_write(validated_data, instance):
            return super().update(instance, validated_data)

    class Meta:
        model = WorkingHours
        fields = [
            "id",
            "business",
            "resource",
            "weekday",
            "start_time",
            "end_time",
            "is_day_off",
        ]

    def validate(self, attrs):
        business = attrs.get("business") or getattr(self.instance, "business", None)
        resource = attrs.get("resource") or getattr(self.instance, "resource", None)
        start_time = attrs.get("start_time") or getattr(self.instance, "start_time", None)
        end_time = attrs.get("end_time") or getattr(self.instance, "end_time", None)
        if resource and business and resource.business_id != business.id:
            raise serializers.ValidationError("Resource must belong to the selected business.")
        weekday = attrs.get("weekday", getattr(self.instance, "weekday", None))
        if weekday is not None and not 0 <= weekday <= 6:
            raise serializers.ValidationError("weekday must be between 0 and 6.")
        if start_time and end_time and start_time >= end_time:
            raise serializers.ValidationError("start_time must be before end_time.")
        if business is not None and weekday is not None:
            duplicate_query = WorkingHours.objects.filter(business=business, resource=resource, weekday=weekday)
            if self.instance is not None:
                duplicate_query = duplicate_query.exclude(pk=self.instance.pk)
            if duplicate_query.exists():
                target = "resource" if resource else "business"
                raise serializers.ValidationError(f"Working hours for this {target} and weekday already exist.")
        return attrs


class ReservedResourceSerializer(serializers.ModelSerializer):
    class Meta:
        model = AppointmentResource
        fields = ["resource", "resource_name"]


class AppointmentListSerializer(serializers.ListSerializer):
    def to_representation(self, data):
        from django.db.models import Manager, prefetch_related_objects
        items = list(data.all() if isinstance(data, Manager) else data)
        prefetch_related_objects(items, "reserved_resources")
        return super().to_representation(items)


class AppointmentSerializer(ClientProjectionMixin, serializers.ModelSerializer):
    reserved_resources = ReservedResourceSerializer(many=True, read_only=True)
    client_name = serializers.CharField(source="client.full_name", read_only=True)
    client_phone = serializers.CharField(source="client.phone", read_only=True)
    service_name = serializers.CharField(source="service.name", read_only=True)
    service_duration_minutes = serializers.SerializerMethodField()
    resource_name = serializers.CharField(source="resource.name", read_only=True, allow_null=True)
    resource_type = serializers.CharField(source="resource.resource_type", read_only=True, allow_null=True)
    lead_title = serializers.SerializerMethodField()
    responsible_user_name = serializers.SerializerMethodField()
    source_conversation = serializers.SerializerMethodField()

    lifecycle_update_fields = {"status"}
    schedule_update_fields = {"client", "lead", "service", "resource", "start_at", "end_at", "branch"}
    archive_update_fields = {"is_archived", "archive_reason", "archived_at", "archived_by"}

    class Meta:
        model = Appointment
        list_serializer_class = AppointmentListSerializer
        fields = [
            "id",
            "business",
            "client",
            "client_name",
            "client_phone",
            "lead",
            "lead_title",
            "responsible_user", "responsible_user_name", "source_conversation",
            "service",
            "service_name",
            "service_duration_minutes",
            "branch", "branch_name", "branch_address", "booked_price", "booked_duration_minutes",
            "resource",
            "resource_name",
            "resource_type",
            "reserved_resources",
            "start_at",
            "end_at",
            "status",
            "source",
            "notes",
            "is_archived",
            "archived_at",
            "archived_by",
            "archive_reason",
            "created_at",
            "updated_at",
        ]
        read_only_fields = ["created_at", "updated_at", "branch_name", "branch_address", "booked_price", "booked_duration_minutes", "responsible_user", "source_conversation"]
        extra_kwargs = {"end_at": {"required": False}}

    def get_service_duration_minutes(self, obj):
        return obj.booked_duration_minutes or obj.service.duration_minutes

    def get_responsible_user_name(self, obj):
        user = obj.responsible_user
        return (user.full_name or user.email) if user else ""

    def get_source_conversation(self, obj):
        from apps.businesses.access import Actions, Resources, can
        request = self.context.get("request")
        actor = getattr(request, "user", None) or self.context.get("actor")
        conversation = obj.source_conversation
        if actor and conversation and can(actor, obj.business, Resources.CONVERSATIONS, Actions.VIEW, obj=conversation).allowed:
            return conversation.pk
        return None

    def get_lead_title(self, obj):
        if not obj.lead_id:
            return ""
        return f"#{obj.lead_id}"

    def validate(self, attrs):
        attempted_archive_fields = sorted(self.archive_update_fields.intersection((self.initial_data or {}).keys()))
        if attempted_archive_fields:
            raise serializers.ValidationError(
                {
                    "detail": "Use appointment archive action endpoints for archive state changes.",
                    "fields": attempted_archive_fields,
                }
            )
        if self.instance is not None:
            attempted_lifecycle_fields = sorted(self.lifecycle_update_fields.intersection((self.initial_data or {}).keys()))
            if attempted_lifecycle_fields:
                raise serializers.ValidationError(
                    {
                        "detail": "Use appointment lifecycle action endpoints for protected state changes.",
                        "fields": attempted_lifecycle_fields,
                    }
                )
            attempted_schedule_fields = sorted(self.schedule_update_fields.intersection((self.initial_data or {}).keys()))
            if attempted_schedule_fields:
                raise serializers.ValidationError(
                    {
                        "detail": "Use appointment reschedule action endpoint for schedule changes.",
                        "fields": attempted_schedule_fields,
                    }
                )
        business = attrs.get("business") or getattr(self.instance, "business", None)
        client = attrs.get("client") or getattr(self.instance, "client", None)
        lead = attrs.get("lead") or getattr(self.instance, "lead", None)
        service = attrs.get("service") or getattr(self.instance, "service", None)
        resource = attrs.get("resource") or getattr(self.instance, "resource", None)
        start_at = attrs.get("start_at") or getattr(self.instance, "start_at", None)
        end_at = attrs.get("end_at") or getattr(self.instance, "end_at", None)

        related = [client, lead, service, resource]
        if any(obj and obj.business_id != business.id for obj in related):
            raise serializers.ValidationError("All related objects must belong to the selected business.")
        if (
            service
            and (self.instance is None or "service" in attrs)
            and (not service.is_active or service.is_archived)
        ):
            raise serializers.ValidationError(
                {"service": "Select an active service that is not archived."}
            )
        if start_at and end_at and start_at >= end_at:
            raise serializers.ValidationError("start_at must be before end_at.")
        # Historical/disabled specialists do not prevent editing notes. Schedule
        # changes have a separate service and always revalidate the new specialist.
        if self.instance is None and start_at and service and business:
            branch = resolve_branch(business, attrs.get("branch"))
            if branch is not None and self.context.get("request"):
                assert_branch_access(self.context["request"].user, business, branch, active=True)
            try:
                calculated_end = validate_appointment_availability(
                    business,
                    service,
                    start_at,
                    resource=resource,
                    exclude_appointment=self.instance,
                    branch=branch,
                )
            except ValueError as exc:
                raise serializers.ValidationError("The appointment time is not available.") from exc
            attrs["end_at"] = calculated_end
            attrs.update(appointment_snapshot(business, service, resource, branch))
        return attrs


class RecordCreateSerializer(serializers.Serializer):
    business = serializers.PrimaryKeyRelatedField(queryset=Business.objects.all())
    client = serializers.PrimaryKeyRelatedField(queryset=Client.objects.all())
    service = serializers.PrimaryKeyRelatedField(queryset=Service.objects.all())
    resource = serializers.PrimaryKeyRelatedField(queryset=Resource.objects.all())
    branch = serializers.PrimaryKeyRelatedField(queryset=Branch.objects.all(), required=False, allow_null=True)
    responsible_user = serializers.PrimaryKeyRelatedField(queryset=User.objects.all(), required=False)
    source_conversation = serializers.PrimaryKeyRelatedField(queryset=BotConversation.objects.all(), required=False, allow_null=True)
    lead = serializers.PrimaryKeyRelatedField(queryset=Lead.objects.all(), required=False, allow_null=True)
    start_at = serializers.DateTimeField()
    notes = serializers.CharField(required=False, allow_blank=True)
    expected_price = serializers.DecimalField(max_digits=10, decimal_places=2, required=False, allow_null=True)
    expected_duration_minutes = serializers.IntegerField(min_value=1, required=False)


class AppointmentVersionSerializer(serializers.Serializer):
    expected_updated_at = serializers.DateTimeField(required=False)


class AppointmentCompleteSerializer(AppointmentVersionSerializer):
    reason = serializers.CharField(required=False, allow_blank=True, max_length=500, trim_whitespace=True)


class AppointmentRescheduleSerializer(AppointmentVersionSerializer):
    start_at = serializers.DateTimeField()
    resource = serializers.PrimaryKeyRelatedField(queryset=Resource.objects.all(), required=False, allow_null=True)
    branch = serializers.PrimaryKeyRelatedField(queryset=Branch.objects.all(), required=False)
    reason = serializers.CharField(required=False, allow_blank=True, max_length=500)

    def validate(self, attrs):
        appointment = self.context["appointment"]
        resource = attrs.get("resource", appointment.resource)
        if resource and resource.business_id != appointment.business_id:
            raise serializers.ValidationError("Resource must belong to the selected business.")
        if attrs.get("branch") and attrs["branch"].business_id != appointment.business_id:
            raise serializers.ValidationError({"branch": "Select a branch of this business."})
        return attrs


class AppointmentStatusReasonSerializer(AppointmentVersionSerializer):
    reason = serializers.CharField(max_length=500, trim_whitespace=True)


class AppointmentMessageSettingSerializer(serializers.ModelSerializer):
    available_channels = serializers.SerializerMethodField()

    def get_available_channels(self, obj):
        from apps.notifications.channels import available_appointment_channels
        cache = self.context.setdefault("appointment_channels", {})
        key = obj.business_id, obj.scenario
        if key not in cache:
            cache[key] = available_appointment_channels(obj.business, scenario=obj.scenario)
        return cache[key]

    class Meta:
        model = AppointmentMessageSetting
        fields = [
            "id",
            "business",
            "scenario",
            "label",
            "is_enabled",
            "offset_minutes",
            "channel_policy",
            "template_text",
            "available_channels",
            "created_at",
            "updated_at",
        ]
        read_only_fields = ["business", "scenario", "label", "created_at", "updated_at"]

    def validate_template_text(self, value):
        from string import Formatter
        allowed = {"business_name", "client_name", "service_name", "resource_name", "resource_text", "date", "time", "end_time", "address", "address_text"}
        try:
            for _, field, spec, conversion in Formatter().parse(value):
                if field is not None and (field not in allowed or spec or conversion):
                    raise ValueError()
        except ValueError:
            raise serializers.ValidationError("Use supported placeholders without formatting or attribute access.")
        return value

    def validate_channel_policy(self, value):
        if value == AppointmentMessageSetting.ChannelPolicies.SMS:
            raise serializers.ValidationError("SMS delivery is not available. Select another channel.")
        return value

    def validate(self, attrs):
        offset_minutes = attrs.get("offset_minutes", getattr(self.instance, "offset_minutes", 0))
        scenario = attrs.get("scenario", getattr(self.instance, "scenario", None))
        if scenario in {AppointmentMessageSetting.Scenarios.CONFIRMATION, AppointmentMessageSetting.Scenarios.REMINDER} and offset_minutes >= 0:
            raise serializers.ValidationError("Confirmation and reminder offsets must be before appointment start.")
        if scenario == AppointmentMessageSetting.Scenarios.THANK_YOU and offset_minutes < 0:
            raise serializers.ValidationError("Thank-you offset must be after appointment end.")
        if abs(offset_minutes) > 60 * 24 * 30:
            raise serializers.ValidationError("offset_minutes is too large.")
        policy = attrs.get("channel_policy", getattr(self.instance, "channel_policy", "auto"))
        enabled = attrs.get("is_enabled", getattr(self.instance, "is_enabled", True))
        if self.instance and enabled and policy not in self.get_available_channels(self.instance):
            raise serializers.ValidationError({"channel_policy": "This delivery channel is unavailable. Configure it or select another channel."})
        return attrs


class AvailableSlotSerializer(serializers.Serializer):
    start_at = serializers.DateTimeField()
    end_at = serializers.DateTimeField()
