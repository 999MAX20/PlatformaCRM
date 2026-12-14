from django.db.models import Q
from rest_framework.exceptions import PermissionDenied

from apps.businesses.access import user_is_business_owner
from apps.businesses.capabilities import resource_is_enabled
from apps.businesses.models import Business
from apps.scheduling.models import Appointment
from .appointment_access import appointment_service_scope


def can_read_medical_as_owner(actor, business):
    return bool(user_is_business_owner(actor, business) and actor.is_active and not actor.is_platform_user
                and Business.objects.filter(pk=business.pk, owner_id=actor.pk, owner__is_active=True,
                                            business_type=Business.BusinessTypes.DENTISTRY).exists()
                and business.business_type == Business.BusinessTypes.DENTISTRY
                and resource_is_enabled(business, "medical_records"))


def owner_medical_appointments(business):
    return Appointment.objects.filter(appointment_service_scope(business.pk), business=business,
        branch__business=business, client__business=business).filter(
        Q(resource__isnull=True) | Q(resource__business=business),
        Q(second_resource__isnull=True) | Q(second_resource__business=business),
        Q(second_room__isnull=True) | Q(second_room__business=business))


def owner_medical_appointment(business, appointment_id, *, patient=None):
    appointments = owner_medical_appointments(business).select_related("branch", "client")
    if patient is not None:
        appointments = appointments.filter(client_id=patient.client_id)
    appointment = appointments.filter(pk=appointment_id).first()
    if appointment is None:
        raise PermissionDenied()
    return appointment
