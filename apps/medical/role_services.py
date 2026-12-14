from django.contrib.auth import get_user_model
from rest_framework.exceptions import PermissionDenied, ValidationError

from apps.businesses.capabilities import assert_resource_enabled
from apps.businesses.models import Business


def _owner_context(actor, business_id, *, require_module=True):
    _identifier(business_id, "business")
    if not actor or not actor.is_authenticated:
        raise PermissionDenied()
    current = get_user_model().objects.filter(pk=actor.pk, is_active=True).first()
    if current is None or current.is_platform_user:
        raise PermissionDenied()
    business = Business.objects.select_for_update().filter(pk=business_id, owner_id=current.pk).first()
    if business is None:
        raise PermissionDenied()
    if require_module:
        assert_resource_enabled(business, "medical_records")
    return current, business


def _identifier(value, field):
    if type(value) is not int or value <= 0:
        raise ValidationError({field: "Select an existing record."})


def _key(value):
    if not isinstance(value, str) or not value.strip() or len(value) > 128:
        raise ValidationError({"idempotency_key": "Provide an idempotency key of at most 128 characters."})
