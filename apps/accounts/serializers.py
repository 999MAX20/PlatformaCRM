from django.db.models import Prefetch
from rest_framework import serializers

from apps.accounts.models import SocialIdentity, User, UserPreference
from apps.accounts.legal_documents import REQUIRED_DOCUMENT_IDS
from apps.accounts.passwords import enforce_password_policy
from apps.businesses.access import effective_permissions_for, user_is_business_owner
from apps.businesses.capabilities import capability_payload
from apps.businesses.models import BusinessMember
from apps.businesses.serializers import BusinessSerializer
from apps.core.permissions import accessible_businesses, is_platform_admin


class CurrentUserSerializer(serializers.ModelSerializer):
    is_platform_admin = serializers.SerializerMethodField()
    is_platform_user = serializers.BooleanField(read_only=True)
    is_merchant_user = serializers.BooleanField(read_only=True)
    is_business_manager = serializers.BooleanField(read_only=True)
    businesses = serializers.SerializerMethodField()
    memberships = serializers.SerializerMethodField()
    business_access_revoked = serializers.SerializerMethodField()
    effective_permissions = serializers.SerializerMethodField()
    preferences = serializers.SerializerMethodField()
    social_identities = serializers.SerializerMethodField()
    capabilities = serializers.SerializerMethodField()

    class Meta:
        model = User
        fields = [
            "id",
            "email",
            "full_name",
            "phone",
            "role",
            "is_platform_user",
            "is_platform_admin",
            "is_merchant_user",
            "is_business_manager",
            "businesses",
            "memberships",
            "business_access_revoked",
            "effective_permissions",
            "capabilities",
            "preferences",
            "social_identities",
        ]

    def get_is_platform_admin(self, obj):
        return is_platform_admin(obj)

    def get_businesses(self, obj):
        if obj.is_platform_user and not obj.is_merchant_user:
            return []
        businesses = self._get_businesses(obj)
        return BusinessSerializer(businesses, many=True).data

    def get_business_access_revoked(self, obj):
        from apps.businesses.models import BusinessInvitation
        if self._get_businesses(obj):
            return False
        return BusinessMember.objects.filter(user=obj, is_active=False).exists() or BusinessInvitation.objects.filter(
            email__iexact=obj.email, accepted_at__isnull=False
        ).exists()

    def get_memberships(self, obj):
        from apps.medical.role_access import suggested_staff_position

        result = []
        for business in self._get_businesses(obj):
            membership = self._membership_for(business)
            if user_is_business_owner(obj, business):
                result.append(
                    {
                        "business": business.id,
                        "role": BusinessMember.Roles.OWNER,
                        "is_active": True,
                    }
                )
                continue
            if not membership:
                continue
            result.append(
                {
                    "business": business.id,
                    "role": "employee",
                    "is_active": membership.is_active,
                    **({"staff_position": membership.staff_position or suggested_staff_position(membership)}
                       if business.business_type == "dentistry" else {}),
                }
            )
        return result

    def get_effective_permissions(self, obj):
        businesses = self._get_businesses(obj)
        return {str(business.id): effective_permissions_for(obj, business) for business in businesses}

    def get_capabilities(self, obj):
        from apps.medical.colleague_data import colleague_visibility
        from apps.medical.role_access import medical_workspace_visibility

        result = {}
        for business in self._get_businesses(obj):
            capabilities = capability_payload(business)
            if business.business_type == "dentistry" and capabilities["modules"].get("medical_records"):
                capabilities["medical_workspace"] = medical_workspace_visibility(obj, business)
            if colleague_visibility(obj, business, self._membership_for(business)):
                capabilities["colleague_data"] = True
            result[str(business.id)] = capabilities
        return result

    def get_preferences(self, obj):
        preferences, _ = UserPreference.objects.get_or_create(user=obj)
        return UserPreferenceSerializer(preferences).data

    def get_social_identities(self, obj):
        return SocialIdentitySummarySerializer(obj.social_identities.all(), many=True).data

    def _get_businesses(self, obj):
        if hasattr(self, "_cached_businesses"):
            return self._cached_businesses
        from apps.medical.role_access import with_current_medical_kind

        memberships = BusinessMember.objects.filter(user=obj, is_active=True)
        queryset = accessible_businesses(obj).select_related("owner").prefetch_related(
            Prefetch(
                "members",
                queryset=with_current_medical_kind(memberships),
                to_attr="_current_user_memberships",
            )
        )
        self._cached_businesses = list(queryset)
        return self._cached_businesses

    def _membership_for(self, business):
        memberships = getattr(business, "_current_user_memberships", None)
        if memberships is not None:
            return memberships[0] if memberships else None
        return None


class UserPreferenceSerializer(serializers.ModelSerializer):
    class Meta:
        model = UserPreference
        fields = ["language", "timezone", "start_page", "created_at", "updated_at"]
        read_only_fields = ["created_at", "updated_at"]


class SocialIdentitySummarySerializer(serializers.ModelSerializer):
    class Meta:
        model = SocialIdentity
        fields = ["provider", "email", "email_verified", "created_at", "updated_at"]


class CurrentUserUpdateSerializer(serializers.ModelSerializer):
    preferences = UserPreferenceSerializer(required=False)

    class Meta:
        model = User
        fields = ["full_name", "phone", "preferences"]

    def update(self, instance, validated_data):
        preferences_data = validated_data.pop("preferences", None)
        instance = super().update(instance, validated_data)
        if preferences_data is not None:
            preferences, _ = UserPreference.objects.get_or_create(user=instance)
            for field, value in preferences_data.items():
                setattr(preferences, field, value)
            preferences.save()
        return instance


class ChangePasswordSerializer(serializers.Serializer):
    current_password = serializers.CharField(write_only=True)
    new_password = serializers.CharField(write_only=True, trim_whitespace=False)

    def validate_current_password(self, value):
        user = self.context["request"].user
        if not user.check_password(value):
            raise serializers.ValidationError("Current password is incorrect.")
        return value

    def validate_new_password(self, value):
        return enforce_password_policy(value, user=self.context["request"].user)


class SocialAuthSerializer(serializers.Serializer):
    provider = serializers.ChoiceField(choices=["google", "apple"])
    id_token = serializers.CharField(required=True, allow_blank=False, trim_whitespace=True)


class PasswordResetRequestSerializer(serializers.Serializer):
    email = serializers.EmailField()
    delivery_channel = serializers.ChoiceField(choices=["email", "whatsapp", "telegram", "manual"], default="email")


class PasswordResetConfirmSerializer(serializers.Serializer):
    uid = serializers.CharField()
    token = serializers.CharField()
    password = serializers.CharField(write_only=True, trim_whitespace=False)


class OwnerSignupSerializer(serializers.Serializer):
    def to_internal_value(self, data):
        from apps.businesses.profiles import reject_profile_input
        reject_profile_input(data)
        return super().to_internal_value(data)

    accepted_documents = serializers.ListField(child=serializers.ChoiceField(choices=REQUIRED_DOCUMENT_IDS), allow_empty=False)
    acceptance_method = serializers.ChoiceField(choices=("checkboxes", "signup_submit"), default="checkboxes")

    def validate_accepted_documents(self, value):
        if set(value) != set(REQUIRED_DOCUMENT_IDS):
            raise serializers.ValidationError("Acknowledge every required document.")
        return list(REQUIRED_DOCUMENT_IDS)

    email = serializers.EmailField()
    password = serializers.CharField(write_only=True, trim_whitespace=False)
    full_name = serializers.CharField(required=False, allow_blank=True, max_length=255)
    phone = serializers.CharField(required=False, allow_blank=True, max_length=32)
    business_name = serializers.CharField(max_length=255)
    business_type = serializers.ChoiceField(
        choices=["dentistry"],
        default="dentistry",
    )
    city = serializers.CharField(required=False, allow_blank=True, max_length=128)

    def validate_business_type(self, value):
        from django.conf import settings
        from apps.businesses.profiles import BusinessProfileInvalid

        if not settings.DENTAL_MEDICAL_RELEASE_ENABLED:
            raise BusinessProfileInvalid("Dental registration is temporarily unavailable.")
        return value

    def validate(self, attrs):
        email = attrs.get("email", "").strip().lower()
        candidate = User(
            username=email,
            email=email,
            full_name=attrs.get("full_name", "").strip(),
        )
        try:
            enforce_password_policy(attrs["password"], user=candidate)
        except serializers.ValidationError as exc:
            raise serializers.ValidationError({"password": exc.detail}) from exc
        return attrs
