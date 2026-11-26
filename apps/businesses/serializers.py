from django.utils import timezone
from django.db import transaction
from zoneinfo import ZoneInfo, ZoneInfoNotFoundError
from rest_framework import serializers

from apps.accounts.models import User
from apps.accounts.passwords import enforce_password_policy
from apps.businesses.access import Actions, PERMISSION_CATALOG, Resources, can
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
    ai_booking_responsible_user = serializers.PrimaryKeyRelatedField(
        queryset=User.objects.all(), required=False, allow_null=True,
        error_messages={"does_not_exist": "Select an available member of this business.",
                        "incorrect_type": "Select an available member of this business."})
    class Meta:
        model = Business
        fields = "__all__"
        read_only_fields = ["owner", "created_at", "updated_at", *PROFILE_FIELDS]
    read_only_fields = ["owner", "created_at", "updated_at", *PROFILE_FIELDS]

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
            "eligible_roles",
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
        resource = attrs.get("resource") or getattr(self.instance, "resource", None)
        eligible_roles = attrs.get("eligible_roles")
        if eligible_roles is not None:
            if not isinstance(eligible_roles, list) or any(not isinstance(role, str) for role in eligible_roles):
                raise serializers.ValidationError({"eligible_roles": "Eligible roles must be a list of role keys."})
            valid_roles = set(BusinessMember.Roles.values)
            invalid = sorted(set(eligible_roles) - valid_roles)
            if invalid:
                raise serializers.ValidationError({"eligible_roles": f"Unsupported roles: {', '.join(invalid)}."})
            from apps.businesses.assignment_policy import ELIGIBLE_ROLES

            resource_roles = ELIGIBLE_ROLES.get(resource, set())
            ineligible = sorted(set(eligible_roles) - resource_roles)
            if ineligible:
                raise serializers.ValidationError(
                    {"eligible_roles": f"Roles are not eligible for {resource}: {', '.join(ineligible)}."}
                )
            attrs["eligible_roles"] = list(dict.fromkeys(eligible_roles))
        return attrs


class BusinessMemberSerializer(serializers.ModelSerializer):
    user_email = serializers.EmailField(source="user.email", read_only=True)
    user_full_name = serializers.CharField(source="user.full_name", read_only=True)
    role_name = serializers.CharField(source="business_role.name", read_only=True)

    class Meta:
        model = BusinessMember
        fields = "__all__"
        read_only_fields = ["created_at", "updated_at"]

    def validate(self, attrs):
        business = attrs.get("business") or getattr(self.instance, "business", None)
        user = attrs.get("user") or getattr(self.instance, "user", None)
        business_role = attrs.get("business_role") if "business_role" in attrs else getattr(self.instance, "business_role", None)
        role = attrs.get("role") or getattr(self.instance, "role", BusinessMember.Roles.SPECIALIST)
        fallback_member = attrs.get("fallback_member") if "fallback_member" in attrs else getattr(self.instance, "fallback_member", None)

        if self.instance is not None:
            if business and business.id != self.instance.business_id:
                raise serializers.ValidationError({"business": "Membership business cannot be changed."})
            if user and user.id != self.instance.user_id:
                raise serializers.ValidationError({"user": "Membership user cannot be changed."})
        if business_role and business and business_role.business_id != business.id:
            raise serializers.ValidationError({"business_role": "Business role must belong to the selected business."})
        if fallback_member and business and fallback_member.business_id != business.id:
            raise serializers.ValidationError({"fallback_member": "Fallback member must belong to the selected business."})
        if fallback_member and self.instance and fallback_member.id == self.instance.id:
            raise serializers.ValidationError({"fallback_member": "A member cannot be their own fallback."})
        if fallback_member and not fallback_member.is_active:
            raise serializers.ValidationError({"fallback_member": "Fallback member must be active."})
        if business_role and not business_role.is_active:
            raise serializers.ValidationError({"business_role": "Business role must be active."})
        if role == BusinessMember.Roles.OWNER and (
            self.instance is None or self.instance.role != BusinessMember.Roles.OWNER
        ):
            raise serializers.ValidationError({"role": "Ownership transfer must be handled explicitly."})
        if self.instance is not None and self.instance.role == BusinessMember.Roles.OWNER:
            if role != BusinessMember.Roles.OWNER:
                raise serializers.ValidationError({"role": "Business owner role cannot be changed here."})
            if attrs.get("is_active") is False:
                raise serializers.ValidationError({"is_active": "Business owner cannot be deactivated here."})
        return attrs


class TeamUserSerializer(serializers.ModelSerializer):
    class Meta:
        model = User
        fields = ["id", "email", "full_name", "phone", "role"]


class RolePermissionSerializer(serializers.ModelSerializer):
    def validate(self, attrs):
        resources = (attrs.get("resource", ""), getattr(self.instance, "resource", ""))
        if any(resource.startswith("medical_") for resource in resources):
            raise serializers.ValidationError({"resource": "Use the medical role assignment process."})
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
    business_role_name = serializers.CharField(source="business_role.name", read_only=True)
    teams = serializers.SerializerMethodField()
    branch_access = serializers.SerializerMethodField()

    class Meta:
        model = BusinessMember
        fields = [
            "id",
            "business",
            "user",
            "user_id",
            "role",
            "business_role",
            "business_role_name",
            "teams",
            "branch_access",
            "is_active",
            "availability_status",
            "unavailable_until",
            "fallback_member",
            "created_at",
            "updated_at",
        ]
        read_only_fields = ["created_at", "updated_at"]

    def get_branch_access(self, obj):
        from apps.branches.models import BranchAccess
        grant = BranchAccess.objects.filter(member=obj).first()
        return {"all_branches": obj.user_id == obj.business.owner_id or bool(grant and grant.all_branches),
                "branch_ids": list(grant.branches.values_list("pk", flat=True)) if grant else []}

    def get_teams(self, obj):
        return [
            {"id": membership.team_id, "name": membership.team.name, "is_lead": membership.is_lead}
            for membership in obj.team_memberships.select_related("team").all()
        ]

    def validate(self, attrs):
        business = attrs.get("business") or getattr(self.instance, "business", None)
        user = attrs.get("user") or getattr(self.instance, "user", None)
        business_role = attrs.get("business_role") if "business_role" in attrs else getattr(self.instance, "business_role", None)
        fallback_member = attrs.get("fallback_member") if "fallback_member" in attrs else getattr(self.instance, "fallback_member", None)
        role = attrs.get("role")
        is_active = attrs.get("is_active")
        current_role = getattr(self.instance, "role", None)
        if self.instance is not None:
            if business and business.id != self.instance.business_id:
                raise serializers.ValidationError({"business": "Membership business cannot be changed."})
            if user and user.id != self.instance.user_id:
                raise serializers.ValidationError({"user_id": "Membership user cannot be changed."})
        if business_role and business and business_role.business_id != business.id:
            raise serializers.ValidationError({"business_role": "Business role must belong to the selected business."})
        if fallback_member and business and fallback_member.business_id != business.id:
            raise serializers.ValidationError({"fallback_member": "Fallback member must belong to the selected business."})
        if fallback_member and self.instance and fallback_member.id == self.instance.id:
            raise serializers.ValidationError({"fallback_member": "A member cannot be their own fallback."})
        if fallback_member and not fallback_member.is_active:
            raise serializers.ValidationError({"fallback_member": "Fallback member must be active."})
        if business_role and not business_role.is_active:
            raise serializers.ValidationError({"business_role": "Business role must be active."})
        if role == BusinessMember.Roles.OWNER and current_role != BusinessMember.Roles.OWNER:
            raise serializers.ValidationError("Ownership transfer must be handled explicitly.")
        if current_role == BusinessMember.Roles.OWNER and role and role != BusinessMember.Roles.OWNER:
            raise serializers.ValidationError("Business owner role cannot be changed from the team screen.")
        if current_role == BusinessMember.Roles.OWNER and is_active is False:
            raise serializers.ValidationError("Business owner cannot be deactivated from the team screen.")
        return attrs


class BusinessInvitationSerializer(serializers.ModelSerializer):
    invited_by_email = serializers.EmailField(source="invited_by.email", read_only=True)
    business_name = serializers.CharField(source="business.name", read_only=True)
    business_role_name = serializers.CharField(source="business_role.name", read_only=True)
    status = serializers.CharField(read_only=True)
    invite_path = serializers.SerializerMethodField()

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
            "role",
            "business_role",
            "business_role_name",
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

    def get_invite_path(self, obj):
        return f"/invite/{obj.token}"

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
        role = attrs.get("role") or getattr(self.instance, "role", BusinessMember.Roles.SPECIALIST)
        business_role = attrs.get("business_role") or getattr(self.instance, "business_role", None)
        team = attrs.get("team") if "team" in attrs else getattr(self.instance, "team", None)
        if email:
            attrs["email"] = email
        attrs["phone"] = phone
        attrs["telegram"] = telegram
        if delivery_channel == BusinessInvitation.DeliveryChannels.WHATSAPP and not phone:
            raise serializers.ValidationError("Phone is required for WhatsApp delivery.")
        if delivery_channel == BusinessInvitation.DeliveryChannels.TELEGRAM and not telegram:
            raise serializers.ValidationError("Telegram username or phone is required for Telegram delivery.")
        if business_role and business and business_role.business_id != business.id:
            raise serializers.ValidationError("Business role must belong to the selected business.")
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
        if role == BusinessMember.Roles.OWNER:
            raise serializers.ValidationError("Invite admins or staff from this screen. Ownership transfer must be explicit.")
        return attrs


class BusinessInvitationAcceptSerializer(serializers.Serializer):
    token = serializers.UUIDField()
    password = serializers.CharField(required=False, allow_blank=False, write_only=True)
    full_name = serializers.CharField(required=False, allow_blank=True, max_length=255)
    phone = serializers.CharField(required=False, allow_blank=True, max_length=32)

    def validate_password(self, value):
        return enforce_password_policy(value)


class PermissionCatalogSerializer(serializers.Serializer):
    resources = serializers.SerializerMethodField()
    scopes = serializers.SerializerMethodField()

    def get_resources(self, obj):
        return [{"resource": resource, "actions": actions} for resource, actions in PERMISSION_CATALOG.items()]

    def get_scopes(self, obj):
        return [{"value": value, "label": label} for value, label in RolePermission.Scopes.choices]


class ActivateLandingBusinessSerializer(serializers.Serializer):
    landing_id = serializers.CharField(max_length=128)
    owner_email = serializers.EmailField()
    owner_password = serializers.CharField(required=False, allow_blank=True, write_only=True, min_length=8)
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
