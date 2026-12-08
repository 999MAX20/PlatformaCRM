from rest_framework import serializers
from rest_framework.decorators import api_view, permission_classes
from rest_framework.exceptions import PermissionDenied
from rest_framework.permissions import IsAuthenticated
from rest_framework.response import Response

from apps.businesses.models import Business
from apps.medical.models import MedicalRoleAssignment
from apps.onboarding.formy_progress import LESSONS, STEPS, VERSION, observe_setup, read_progress, update_progress
from apps.onboarding.serializers import OnboardingStatusQuerySerializer

class FormyProgressChange(serializers.Serializer):
    dismiss_welcome = serializers.BooleanField(required=False)
    step = serializers.ChoiceField(choices=STEPS, required=False)
    lesson = serializers.ChoiceField(choices=LESSONS, required=False)


@api_view(["GET", "PATCH"])
@permission_classes([IsAuthenticated])
def formy_progress(request):
    scope = OnboardingStatusQuerySerializer(data=request.query_params)
    scope.is_valid(raise_exception=True)
    business = scope.validated_data["business"]
    if business.owner_id != request.user.id and not business.members.filter(user=request.user, is_active=True).exists():
        raise PermissionDenied()
    if request.method == "GET":
        row = read_progress(business, request.user)
    else:
        changes = FormyProgressChange(data=request.data)
        changes.is_valid(raise_exception=True)
        row = update_progress(business, request.user, changes.validated_data)
    payload = {
        "version": VERSION,
        "welcome_pending": row.welcome_pending if row else False,
        "step": row.step if row else "",
        "lessons": row.lessons if row else [],
        "medical_role": (MedicalRoleAssignment.objects.filter(
            member__business=business, member__user=request.user, member__is_active=True, revoked_at__isnull=True,
        ).values_list("kind", flat=True).first() if business.business_type == Business.BusinessTypes.DENTISTRY else None),
    }
    if request.method == "GET" and request.query_params.get("checks") == "1":
        payload["observed"] = observe_setup(business, request.user)
    return Response(payload)
