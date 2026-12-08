from rest_framework import serializers
from rest_framework.exceptions import NotFound

from apps.businesses.access import Actions, Resources, assert_can
from apps.businesses.capabilities import assert_resource_enabled
from apps.businesses.models import Business

from .models import DentalBookingOption


class DentalBookingCatalogRequest(serializers.Serializer):
    business = serializers.IntegerField(min_value=1)
    kind = serializers.ChoiceField(choices=DentalBookingOption.Kinds.choices, required=False)
    label = serializers.CharField(max_length=255, required=False)


def booking_catalog(*, actor, business_id, kind=None, label=None):
    business = Business.objects.filter(pk=business_id, business_type=Business.BusinessTypes.DENTISTRY).first()
    if business is None:
        raise NotFound()
    assert_resource_enabled(business, Resources.APPOINTMENTS)
    assert_can(actor, business, Resources.APPOINTMENTS, Actions.CREATE if label is not None else Actions.VIEW)
    if label is None:
        return list(DentalBookingOption.objects.filter(business=business).values("id", "kind", "label"))
    label = " ".join(label.split())
    row, _ = DentalBookingOption.objects.get_or_create(business=business, kind=kind,
        normalized_label=label.casefold(), defaults={"label": label})
    return {"id": row.pk, "kind": row.kind, "label": row.label}
