from django.db.models import Q
from rest_framework import serializers
from rest_framework.exceptions import ValidationError

from apps.branches.access import accessible_branches
from apps.businesses.access import Actions, Resources, assert_can, can
from apps.businesses.capabilities import assert_resource_enabled
from apps.businesses.models import Business, BusinessMember
from apps.clients.models import Client
from apps.core.audit import write_actor_audit_log
from apps.core.models import AuditLog

from .models import Appointment


class BookingProfileInput(serializers.Serializer):
    referrer = serializers.CharField(max_length=255, allow_blank=True, required=False)
    curator = serializers.IntegerField(min_value=1, allow_null=True, required=False)
    inviter = serializers.IntegerField(min_value=1, allow_null=True, required=False)
    color = serializers.ChoiceField(choices=Appointment.BookingColors.values, allow_blank=True, required=False)
    patient_status = serializers.CharField(max_length=255, allow_blank=True, required=False)


def booking_curator_options(actor, branch):
    business = branch.business
    if business.business_type != Business.BusinessTypes.DENTISTRY or not branch.is_active or branch.archived_at:
        return []
    if not any(can(actor, business, Resources.APPOINTMENTS, action).allowed for action in (Actions.CREATE, Actions.UPDATE)):
        return []
    scope = Q(user_id=business.owner_id) | Q(branch_access__all_branches=True) | Q(branch_access__branches=branch)
    if branch.uses_business_defaults:
        scope |= Q(branch_access__isnull=True)
    members = business.members.filter(scope, is_active=True, user__is_active=True).select_related("user").distinct()
    return sorted(({"id": row.pk, "name": row.user.full_name or row.user.get_username()} for row in members),
                  key=lambda row: (row["name"].casefold(), row["id"]))


def booking_profile_changes(*, actor, business, client, branch, values):
    if business.business_type != Business.BusinessTypes.DENTISTRY:
        raise ValidationError("Booking details require a dental appointment.")
    assert_resource_enabled(business, Resources.CLIENTS)
    assert_can(actor, business, Resources.CLIENTS, Actions.VIEW, obj=client)
    changes = {f"booking_{key}": values[key] for key in ("referrer", "color") if key in values}
    if "curator" in values:
        member = None
        if values["curator"] is not None:
            member = BusinessMember.objects.select_related("user").filter(pk=values["curator"], business=business,
                is_active=True, user__is_active=True).first()
            if member is None or (branch is not None and not accessible_branches(member.user, business).filter(pk=branch.pk).exists()):
                raise ValidationError({"booking_profile": {"curator": "Select an active member of this branch."}})
        changes["booking_curator"] = member
    if "inviter" in values:
        inviter = None
        if values["inviter"] is not None:
            inviter = Client.objects.filter(pk=values["inviter"], business=business, is_archived=False).exclude(pk=client.pk).first()
            if inviter is None:
                raise ValidationError({"booking_profile": {"inviter": "Select another active patient of this business."}})
            assert_can(actor, business, Resources.CLIENTS, Actions.VIEW, obj=inviter)
        changes["booking_inviter"] = inviter
    return changes


def update_booking_patient_status(*, actor, business, client, values):
    if "patient_status" not in values:
        return
    assert_can(actor, business, Resources.CLIENTS, Actions.UPDATE, obj=client)
    patient = Client.objects.select_for_update().get(pk=client.pk, business=business)
    if patient.booking_status != values["patient_status"]:
        patient.booking_status = values["patient_status"]
        patient.save(update_fields=["booking_status", "updated_at"])
        client.booking_status = patient.booking_status
        write_actor_audit_log(actor=actor, action=AuditLog.Actions.UPDATE, instance=patient,
                              metadata={"fields": ["booking_status"]})
