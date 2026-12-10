from datetime import timedelta

from django.core.paginator import Paginator
from django.db.models import Count, Q, Sum
from django.utils import timezone
from django.views.decorators.cache import never_cache
from rest_framework import serializers
from rest_framework.decorators import api_view, permission_classes
from rest_framework.exceptions import ValidationError
from rest_framework.response import Response

from apps.ai_core.communication_policy import FIELDS, communication_policy, update_policy
from apps.ai_core.models import AIModelCall
from apps.core.models import AuditLog
from apps.core.permissions import IsPlatformAdmin


class RulesSerializer(serializers.Serializer):
    revision = serializers.IntegerField(min_value=1, max_value=2147483647)
    formal_russian = serializers.BooleanField()
    inbox_helpful_style = serializers.BooleanField()
    formy_helpful_style = serializers.BooleanField()
    inbox_price_next_step = serializers.BooleanField()


class LogFilters(serializers.Serializer):
    days = serializers.ChoiceField(choices=(1, 7, 30), default=7)
    surface = serializers.ChoiceField(choices=AIModelCall.Surfaces.values, required=False)
    outcome = serializers.ChoiceField(choices=AIModelCall.Outcomes.values, required=False)
    business = serializers.IntegerField(required=False, min_value=1, max_value=9223372036854775807)
    page = serializers.IntegerField(default=1, min_value=1, max_value=100000)


@never_cache
@api_view(["GET", "PATCH"])
@permission_classes([IsPlatformAdmin])
def platform_ai_rules(request):
    if request.method == "PATCH":
        data = request.data
        if not isinstance(data, dict) or set(data) != {"revision", *FIELDS} or any(type(data[key]) is not bool for key in FIELDS):
            raise ValidationError("Provide the current revision and the four boolean communication settings.")
        serializer = RulesSerializer(data=data)
        serializer.is_valid(raise_exception=True)
        changes = dict(serializer.validated_data)
        policy = update_policy(actor=request.user, mfa_token=request.headers.get("X-Zani-MFA-Step-Up", ""),
                               expected_revision=changes.pop("revision"), changes=changes)
    else:
        policy = communication_policy()
    history = AuditLog.objects.filter(entity_type="AICommunicationPolicy", entity_id="1").order_by("-created_at", "-id")[:10]
    return Response({**RulesSerializer(policy).data, "history": [
        {"revision": row.metadata.get("revision"), "changed_at": row.created_at,
         "actor_id": row.actor_id, "changes": {key: row.metadata["changes"][key] for key in FIELDS if key in row.metadata.get("changes", {})}}
        for row in history
    ]})


@never_cache
@api_view(["GET"])
@permission_classes([IsPlatformAdmin])
def platform_ai_calls(request):
    serializer = LogFilters(data=request.query_params)
    serializer.is_valid(raise_exception=True)
    filters = serializer.validated_data
    query = AIModelCall.objects.filter(created_at__gte=timezone.now() - timedelta(days=filters["days"]))
    if "surface" in filters:
        query = query.filter(surface=filters["surface"])
    if "business" in filters:
        query = query.filter(business_id=filters["business"])
    summary = query.aggregate(total=Count("id"), success=Count("id", filter=Q(outcome="success")),
                              failed=Count("id", filter=Q(outcome="failed")), blocked=Count("id", filter=Q(outcome="blocked")),
                              mock=Count("id", filter=Q(outcome="mock")), tokens=Sum("tokens", default=0))
    if "outcome" in filters:
        query = query.filter(outcome=filters["outcome"])
    rows = query.order_by("-created_at", "-id").values("id", "business_id", "surface", "operation", "created_at", "provider",
        "model", "outcome", "error_code", "tokens", "elapsed_ms", "policy_revision")
    page = Paginator(rows, 25).get_page(filters["page"])
    return Response({"summary": summary, "count": page.paginator.count, "page": page.number,
                     "pages": page.paginator.num_pages, "results": list(page.object_list)})
