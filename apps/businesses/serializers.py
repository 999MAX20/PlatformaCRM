from django.utils import timezone
from django.conf import settings
from django.db import transaction
from zoneinfo import ZoneInfo, ZoneInfoNotFoundError
from rest_framework import serializers

from apps.accounts.models import User
from apps.accounts.passwords import enforce_password_policy
from apps.businesses.access import Actions, DENTAL_DETAIL_PARENTS, PERMISSION_CATALOG, Resources, can
from apps.businesses.individual_crm_access import EmployeeAccessCell, access_cells, validate_access_cells
from .colleague_access import ColleagueAccessField
from apps.businesses.invitation_errors import PendingInvitationExists
from apps.businesses.profiles import (
    PROFILE_FIELDS, reject_profile_input, assert_business_type_change_allowed,
    update_business_capability,
    create_profiled_business,
)
from apps.businesses.models import (
    Business,
    BusinessCapability,
    BusinessInvitation,
    BusinessMember,
    BusinessRole,
    RolePermission,
    RolePreset,
    RoutingPolicy,
    Team,
    TeamMember,
)


class BusinessSerializer(serializers.ModelSerializer):
    cash_shifts_enabled = serializers.SerializerMethodField()
    ai_booking_responsible_user = serializers.PrimaryKeyRelatedField(
        queryset=User.objects.all(), required=False, allow_null=True,
        error_messages={"does_not_exist": "Select an available member of this business.",
                        "incorrect_type": "Select an available member of this business."})
    class Meta:
        model = Business
        fields = "__all__"
        read_only_fields = ["owner", "created_at", "updated_at", *PROFILE_FIELDS]
    read_only_fields = ["owner", "created_at", "updated_at", *PROFILE_FIELDS]

    def get_cash_shifts_enabled(self, business):
        return (settings.DENTAL_FINANCIAL_EVENTS_ENABLED
                and business.business_type == Business.BusinessTypes.DENTISTRY and business.currency == "KZT")

    def to_internal_value(self, data):
        reject_profile_input(data)
        return super().to_internal_value(data)

    def create(self, validated_data):
        owner = validated_data.pop("owner")
        request = self.context.get("request")
        return create_profiled_business(owner=owner, actor=getattr(request, "user", owner), **validated_data)

    def validate_timezone(self, value):
        try:
            ZoneInfo(value)
        except (ZoneInfoNotFoundError, ValueError):
            raise serializers.ValidationError("Select a valid IANA time zone.")
        return value

    def validate(self, attrs):
        if "ai_booking_responsible_user" in attrs:
            from .booking_settings import validate_booking_responsible
            attrs["ai_booking_responsible_user"] = validate_booking_responsible(self.instance, attrs["ai_booking_responsible_user"])
        connector = attrs.get("financial_connector", getattr(self.instance, "financial_connector", None))
        mode = attrs.get("financial_source_mode", getattr(self.instance, "financial_source_mode", "external"))
        if connector and (self.instance is None or connector.business_id != self.instance.pk):
            raise serializers.ValidationError({"financial_connector": "Select an integration belonging to this business."})
        if connector and connector.capability != "finance":
            raise serializers.ValidationError({"financial_connector": "Select an accounting integration."})
        if mode == "manual":
            attrs["financial_connector"] = None
        return attrs

    @transaction.atomic
    def update(self, instance, validated_data):
        instance = Business.objects.select_for_update().get(pk=instance.pk)
        assert_business_type_change_allowed(instance, validated_data.get("business_type", instance.business_type))
        if "ai_booking_responsible_user" in validated_data:
            from .booking_settings import validate_booking_responsible
            validated_data["ai_booking_responsible_user"] = validate_booking_responsible(instance, validated_data["ai_booking_responsible_user"])
        return super().update(instance, validated_data)


class BusinessCapabilitySerializer(serializers.ModelSerializer):
    class Meta:
        model = BusinessCapability
        fields = ["id", "business", "module_key", "is_enabled", "configured_by", "created_at", "updated_at"]
        read_only_fields = ["business", "module_key", "configured_by", "created_at", "updated_at"]

    def to_internal_value(self, data):
        protected = set(data).intersection({"business", "module_key"})
        if protected:
            raise serializers.ValidationError({key: "This field cannot be changed." for key in sorted(protected)})
        return super().to_internal_value(data)

    def update(self, instance, validated_data):
        return update_business_capability(
            capability=instance, actor=validated_data.get("configured_by"),
            is_enabled=validated_data.get("is_enabled"),
        )


class RoutingPolicySerializer(serializers.ModelSerializer):
    team_name = serializers.CharField(source="team.name", read_only=True)
    last_assigned_user_id = serializers.IntegerField(source="last_assigned_member.user_id", read_only=True)

    class Meta:
        model = RoutingPolicy
        fields = [
            "id",
            "business",
            "resource",
            "mode",
            "team",
            "team_name",
            "unavailable_strategy",
            "eligible_member_ids",
            "sla_minutes",
            "last_assigned_member",
            "last_assigned_user_id",
            "is_active",
            "created_at",
            "updated_at",
        ]
        read_only_fields = [
            "last_assigned_member",
            "last_assigned_user_id",
            "created_at",
            "updated_at",
        ]

    def validate(self, attrs):
        business = attrs.get("business") or getattr(self.instance, "business", None)
        team = attrs.get("team") if "team" in attrs else getattr(self.instance, "team", None)
        if self.instance is not None and business and business.id != self.instance.business_id:
            raise serializers.ValidationError({"business": "Routing policy business cannot be changed."})
        if team and business and team.business_id != business.id:
            raise serializers.ValidationError({"team": "Routing team must belong to the selected business."})
        if team and not team.is_active:
            raise serializers.ValidationError({"team": "Routing team must be active."})
        if "eligible_roles" in self.initial_data:
            raise serializers.ValidationError({"eligible_member_ids": "Select employees instead of roles."})
        if "eligible_member_ids" in attrs or "resource" in attrs or "team" in attrs:
            attrs["eligible_roles"] = []
        member_ids = attrs.get("eligible_member_ids")
        if member_ids is not None:
            if not isinstance(member_ids, list) or any(type(pk) is not int or pk < 1 for pk in member_ids):
                raise serializers.ValidationError({"eligible_member_ids": "Use a list of employee IDs."})
            ids = sorted(set(member_ids))
            if BusinessMember.objects.filter(business=business, pk__in=ids).count() != len(ids):
                raise serializers.ValidationError({"eligible_member_ids": "Select employees of this business."})
            attrs["eligible_member_ids"] = ids
        return attrs


class BusinessMemberSerializer(serializers.ModelSerializer):
    user_email = serializers.EmailField(source="user.email", read_only=True)
    user_full_name = serializers.CharField(source="user.full_name", read_only=True)

    class Meta:
        model = BusinessMember
        exclude = ["crm_access", "business_role", "colleague_access"]
        read_only_fields = ["role", "staff_position", "created_at", "updated_at"]

    def validate(self, attrs):
        retired = {"role", "business_role", "crm_access", "access_cells", "staff_position", "colleague_access"} & self.initial_data.keys()
        if retired:
            raise serializers.ValidationError("Use the individual access action to grant permissions.")
        business = attrs.get("business") or getattr(self.instance, "business", None)
        user = attrs.get("user") or getattr(self.instance, "user", None)
        fallback = attrs.get("fallback_member") if "fallback_member" in attrs else getattr(self.instance, "fallback_member", None)
        if self.instance:
            if business.id != self.instance.business_id or user.id != self.instance.user_id:
                raise serializers.ValidationError("Membership business and account cannot change.")
            if self.instance.user_id == business.owner_id and attrs.get("is_active") is False:
                raise serializers.ValidationError("The business owner cannot be deactivated.")
        if fallback and (fallback.business_id != business.id or not fallback.is_active
                         or self.instance and fallback.pk == self.instance.pk):
            raise serializers.ValidationError({"fallback_member": "Choose another active member of this business."})
        return attrs


class TeamUserSerializer(serializers.ModelSerializer):
    class Meta:
        model = User
        fields = ["id", "email", "full_name", "phone", "role"]


class RolePermissionSerializer(serializers.ModelSerializer):
    def validate(self, attrs):
        existing_role = getattr(self.instance, "business_role", None)
        proposed_role = attrs.get("business_role")
        if any(role and role.preset_key == "settings-role" for role in (existing_role, proposed_role)):
            raise serializers.ValidationError({"business_role": "Edit the role through settings."})
        resources = (attrs.get("resource", ""), getattr(self.instance, "resource", ""))
        if any(resource.startswith("medical_") for resource in resources):
            raise serializers.ValidationError({"resource": "Use the medical role assignment process."})
        current = (getattr(self.instance, "resource", ""), getattr(self.instance, "action", ""))
        proposed = (attrs.get("resource", current[0]), attrs.get("action", current[1]))
        if current in DENTAL_DETAIL_PARENTS or proposed in DENTAL_DETAIL_PARENTS:
            raise serializers.ValidationError({"action": "Use the individual access matrix or invitation."})
        return attrs

    @transaction.atomic
    def update(self, instance, validated_data):
        current = RolePermission.objects.select_for_update().get(pk=instance.pk)
        if current.resource.startswith("medical_"):
            raise serializers.ValidationError({"resource": "Use the medical role assignment process."})
        self.validate(validated_data)
        return super().update(current, validated_data)

    class Meta:
        model = RolePermission
        fields = ["id", "business_role", "resource", "action", "scope", "is_allowed", "created_at", "updated_at"]
        read_only_fields = ["created_at", "updated_at"]


class BusinessRoleSerializer(serializers.ModelSerializer):
    permissions = RolePermissionSerializer(many=True, read_only=True)

    def validate(self, attrs):
        presets = (attrs.get("preset_key", ""), getattr(self.instance, "preset_key", ""))
        if "settings-role" in presets:
            raise serializers.ValidationError({"preset_key": "Edit the role through settings."})
        metadata = attrs.get("permissions_json")
        current_metadata = getattr(self.instance, "permissions_json", {})
        if "permissions_json" in attrs and any(isinstance(item, dict) and "invitation_source_role_id" in item
                                                for item in (metadata, current_metadata)):
            raise serializers.ValidationError({"permissions_json": "Invitation metadata is managed by the application."})
        if any(preset.startswith("medical_") for preset in presets):
            raise serializers.ValidationError({"preset_key": "Use the medical role assignment process."})
        return attrs

    @transaction.atomic
    def update(self, instance, validated_data):
        current = BusinessRole.objects.select_for_update().get(pk=instance.pk)
        if current.preset_key.startswith("medical_"):
            raise serializers.ValidationError({"preset_key": "Use the medical role assignment process."})
        self.validate(validated_data)
        return super().update(current, validated_data)

    class Meta:
        model = BusinessRole
        fields = [
            "id",
            "business",
            "name",
            "preset_key",
            "description",
            "permissions_json",
            "is_system",
            "is_active",
            "permissions",
            "created_at",
            "updated_at",
        ]
        read_only_fields = ["created_at", "updated_at"]


class RoleVisibilitySerializer(serializers.Serializer):
    permission_ids = serializers.ListField(child=serializers.IntegerField(min_value=1), allow_empty=False, max_length=500)
    scope = serializers.ChoiceField(choices=RolePermission.Scopes.choices)


class RolePresetSerializer(serializers.ModelSerializer):
    class Meta:
        model = RolePreset
        fields = ["id", "key", "name", "description", "permissions_json", "is_active", "created_at", "updated_at"]


class TeamSerializer(serializers.ModelSerializer):
    members_count = serializers.IntegerField(source="team_members.count", read_only=True)

    class Meta:
        model = Team
        fields = ["id", "business", "name", "description", "is_active", "members_count", "created_at", "updated_at"]
        read_only_fields = ["created_at", "updated_at"]


class TeamMemberSerializer(serializers.ModelSerializer):
    member_email = serializers.EmailField(source="member.user.email", read_only=True)
    member_full_name = serializers.CharField(source="member.user.full_name", read_only=True)
    team_name = serializers.CharField(source="team.name", read_only=True)

    class Meta:
        model = TeamMember
        fields = ["id", "team", "team_name", "member", "member_email", "member_full_name", "is_lead", "created_at", "updated_at"]
        read_only_fields = ["created_at", "updated_at"]

    def validate(self, attrs):
        team = attrs.get("team") or getattr(self.instance, "team", None)
        member = attrs.get("member") or getattr(self.instance, "member", None)
        if team and member and team.business_id != member.business_id:
            raise serializers.ValidationError({"member": "Team member must belong to the same business as the team."})
        return attrs


class TeamMemberManagementSerializer(serializers.ModelSerializer):
    user = TeamUserSerializer(read_only=True)
    user_id = serializers.PrimaryKeyRelatedField(source="user", queryset=User.objects.all(), write_only=True, required=False)
    access_cells = serializers.SerializerMethodField()
    role = serializers.SerializerMethodField()
    teams = serializers.SerializerMethodField()
    branch_access = serializers.SerializerMethodField()
    suggested_staff_position = serializers.SerializerMethodField()
    clinical_branch_ids = serializers.SerializerMethodField()

    class Meta:
        model = BusinessMember
        fields = [
            "id",
            "business",
            "user",
            "user_id",
            "role",
            "staff_position",
            "colleague_access",
            "suggested_staff_position",
            "clinical_branch_ids",
            "access_cells",
            "teams",
            "branch_access",
            "is_active",
            "availability_status",
            "unavailable_until",
            "fallback_member",
            "created_at",
            "updated_at",
        ]
        read_only_fields = ["role", "staff_position", "colleague_access", "created_at", "updated_at"]

    def get_role(self, obj):
        return "owner" if obj.user_id == obj.business.owner_id else "employee"

    def get_suggested_staff_position(self, obj):
        from .dental_access import position_for

        return "" if obj.staff_position else position_for(obj)

    def get_clinical_branch_ids(self, obj):
        from .dental_access import clinical_branch_ids

        return clinical_branch_ids(obj.crm_access)

    def get_access_cells(self, obj):
        return list(access_cells(obj.crm_access))

    def get_branch_access(self, obj):
        from apps.branches.models import Branch, BranchAccess
        grant = BranchAccess.objects.filter(member=obj).first()
        all_branches = obj.user_id == obj.business.owner_id or bool(grant and grant.all_branches)
        branches = grant.branches.all() if grant else Branch.objects.filter(business_id=obj.business_id, uses_business_defaults=True)
        return {"all_branches": all_branches,
                "branch_ids": [] if all_branches else list(branches.values_list("pk", flat=True))}

    def get_teams(self, obj):
        return [
            {"id": membership.team_id, "name": membership.team.name, "is_lead": membership.is_lead}
            for membership in obj.team_memberships.select_related("team").all()
        ]

    def validate(self, attrs):
        retired = {"role", "business_role", "crm_access", "access_cells", "staff_position", "colleague_access"} & self.initial_data.keys()
        if retired:
            raise serializers.ValidationError("Use the individual access action to grant permissions.")
        business = attrs.get("business") or getattr(self.instance, "business", None)
        user = attrs.get("user") or getattr(self.instance, "user", None)
        fallback = attrs.get("fallback_member") if "fallback_member" in attrs else getattr(self.instance, "fallback_member", None)
        if self.instance:
            if business.id != self.instance.business_id or user.id != self.instance.user_id:
                raise serializers.ValidationError("Membership business and account cannot change.")
            if self.instance.user_id == business.owner_id and attrs.get("is_active") is False:
                raise serializers.ValidationError("The business owner cannot be deactivated.")
        if fallback and (fallback.business_id != business.id or not fallback.is_active
                         or self.instance and fallback.pk == self.instance.pk):
            raise serializers.ValidationError({"fallback_member": "Choose another active member of this business."})
        return attrs


class InvitationBranchAccessSerializer(serializers.Serializer):
    all_branches = serializers.BooleanField()
    branch_ids = serializers.ListField(child=serializers.IntegerField(min_value=1, max_value=2**63 - 1), max_length=500)

    def validate(self, attrs):
        ids = attrs["branch_ids"]
        if len(ids) != len(set(ids)) or (attrs["all_branches"] and ids):
            raise serializers.ValidationError("Use all branches or a list of distinct branches.")
        return attrs


class BusinessInvitationSerializer(serializers.ModelSerializer):
    invited_by_email = serializers.EmailField(source="invited_by.email", read_only=True)
    business_name = serializers.CharField(source="business.name", read_only=True)
    status = serializers.CharField(read_only=True)
    access_cells = EmployeeAccessCell(many=True, write_only=True, max_length=200)
    colleague_access = ColleagueAccessField(required=False)
    branch_access = InvitationBranchAccessSerializer(required=False, allow_null=True)
    invite_path = serializers.SerializerMethodField()
    granted_access = serializers.SerializerMethodField()

    class Meta:
        model = BusinessInvitation
        fields = [
            "id",
            "business",
            "business_name",
            "email",
            "phone",
            "telegram",
            "full_name",
            "staff_position",
            "colleague_access",
            "granted_access",
            "access_cells",
            "branch_access",
            "team",
            "invited_by",
            "invited_by_email",
            "delivery_channel",
            "token",
            "invite_path",
            "expires_at",
            "delivery_status",
            "delivery_attempted_at",
            "delivery_error",
            "accepted_at",
            "revoked_at",
            "status",
            "created_at",
            "updated_at",
        ]
        read_only_fields = ["delivery_status", "delivery_attempted_at", "delivery_error", "token", "invited_by", "expires_at", "accepted_at", "revoked_at", "created_at", "updated_at"]

    def validate_access_cells(self, cells):
        return validate_access_cells(cells)

    def get_invite_path(self, obj):
        return f"/invite/{obj.token}"

    def get_granted_access(self, obj):
        return list(access_cells(obj.crm_access))


    def to_representation(self, instance):
        data = super().to_representation(instance)
        request = self.context.get("request")
        user = getattr(request, "user", None)
        if not (user and user.is_authenticated and can(user, instance.business, Resources.TEAM, Actions.MANAGE).allowed):
            # Both fields carry the same invitation bearer secret.
            data["token"] = ""
            data["invite_path"] = ""
        return data

    def validate(self, attrs):
        business = attrs.get("business") or getattr(self.instance, "business", None)
        email = (attrs.get("email") or getattr(self.instance, "email", "") or "").strip().lower()
        phone = (attrs.get("phone") or getattr(self.instance, "phone", "") or "").strip()
        telegram = (attrs.get("telegram") or getattr(self.instance, "telegram", "") or "").strip()
        delivery_channel = attrs.get("delivery_channel") or getattr(self.instance, "delivery_channel", BusinessInvitation.DeliveryChannels.MANUAL)
        team = attrs.get("team") if "team" in attrs else getattr(self.instance, "team", None)
        if email:
            attrs["email"] = email
        attrs["phone"] = phone
        attrs["telegram"] = telegram
        if delivery_channel == BusinessInvitation.DeliveryChannels.WHATSAPP and not phone:
            raise serializers.ValidationError("Phone is required for WhatsApp delivery.")
        if delivery_channel == BusinessInvitation.DeliveryChannels.TELEGRAM and not telegram:
            raise serializers.ValidationError("Telegram username or phone is required for Telegram delivery.")
        if {"role", "business_role", "crm_access"} & self.initial_data.keys():
            raise serializers.ValidationError("Invitations require individual access, without a role.")
        if team and business and team.business_id != business.id:
            raise serializers.ValidationError("Team must belong to the selected business.")
        if business and email and business.members.filter(user__email__iexact=email, is_active=True).exists():
            raise serializers.ValidationError("This user is already an active member of the business.")
        if business and email and business.invitations.filter(
            email__iexact=email,
            accepted_at__isnull=True,
            revoked_at__isnull=True,
            expires_at__gt=timezone.now(),
        ).exclude(id=getattr(self.instance, "id", None)).exists():
            raise PendingInvitationExists()
        return attrs


class BusinessInvitationAcceptSerializer(serializers.Serializer):
    token = serializers.UUIDField()
    password = serializers.CharField(required=False, allow_blank=False, write_only=True, trim_whitespace=False)
    full_name = serializers.CharField(required=False, allow_blank=True, max_length=255)
    phone = serializers.CharField(required=False, allow_blank=True, max_length=32)

    def validate_password(self, value):
        return enforce_password_policy(value)


class PermissionCatalogSerializer(serializers.Serializer):
    dental_actions = serializers.SerializerMethodField()
    resources = serializers.SerializerMethodField()
    scopes = serializers.SerializerMethodField()

    def get_dental_actions(self, obj):
        from .dental_access import grant_catalog

        return grant_catalog()

    def get_resources(self, obj):
        return [{"resource": resource, "actions": [*actions, *(
            detail for area, detail in DENTAL_DETAIL_PARENTS if area == resource
        )]} for resource, actions in PERMISSION_CATALOG.items()]

    def get_scopes(self, obj):
        return [{"value": value, "label": label} for value, label in RolePermission.Scopes.choices]


class ActivateLandingBusinessSerializer(serializers.Serializer):
    landing_id = serializers.CharField(max_length=128)
    owner_email = serializers.EmailField()
    owner_password = serializers.CharField(required=False, allow_blank=True, write_only=True, min_length=8, trim_whitespace=False)
    owner_full_name = serializers.CharField(required=False, allow_blank=True, max_length=255)
    business_name = serializers.CharField(max_length=255)
    business_type = serializers.ChoiceField(choices=Business.BusinessTypes.choices, required=False)
    landing_domain = serializers.CharField(required=False, allow_blank=True, max_length=255)
    landing_preview_url = serializers.URLField(required=False, allow_blank=True)
    city = serializers.CharField(required=False, allow_blank=True, max_length=128)
    phone = serializers.CharField(required=False, allow_blank=True, max_length=32)

    def validate_owner_password(self, value):
        return enforce_password_policy(value) if value else value

    def to_internal_value(self, data):
        reject_profile_input(data)
        return super().to_internal_value(data)
