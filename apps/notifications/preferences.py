from collections.abc import Mapping

from django.db import transaction
from rest_framework import serializers
from rest_framework.exceptions import PermissionDenied, ValidationError

from apps.businesses.models import Business
from .categories import available_categories, LEGACY_CATEGORY
from .models import Notification, NotificationPreference
from .personal_selectors import personal_business


class PersonalPreferenceInput(serializers.Serializer):
    category = serializers.ChoiceField(choices=Notification.Categories.values)
    in_app_enabled = serializers.BooleanField()

    def to_internal_value(self, data):
        if isinstance(data, Mapping) and set(data) - set(self.fields):
            raise ValidationError({"non_field_errors": ["Only personal category and enabled state may be changed."]})
        return super().to_internal_value(data)


def personal_preferences(actor, business):
    business = personal_business(actor=actor, business_id=business.pk)
    rows = dict(NotificationPreference.objects.filter(business=business, user=actor).values_list("category", "in_app_enabled"))
    return [{"category": category, "in_app_enabled": rows.get(category, rows.get(LEGACY_CATEGORY.get(category), True))}
            for category in available_categories(actor, business) if category != "announcements"]


@transaction.atomic
def change_personal_preference(actor, business, *, category, in_app_enabled):
    Business.objects.select_for_update().get(pk=business.pk)
    business = personal_business(actor=actor, business_id=business.pk)
    if category not in available_categories(actor, business) or category == "announcements":
        raise PermissionDenied()
    NotificationPreference.objects.update_or_create(business=business, user=actor, category=category,
        defaults={"in_app_enabled": in_app_enabled})
