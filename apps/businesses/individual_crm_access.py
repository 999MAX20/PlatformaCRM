"""Direct CRM access owned by one member or one invitation."""

from datetime import timedelta

from django.db import transaction
from django.utils import timezone
from rest_framework import serializers
from rest_framework.exceptions import PermissionDenied

from apps.core.audit import write_audit_log
from apps.core.domain_errors import InvalidTransition
from apps.core.models import AuditLog
from .access import CLINIC_SETTINGS_RESOURCES, DENTAL_DETAIL_PARENTS, PERMISSION_CATALOG
from .colleague_access import ColleagueAccessField, validate_colleague_access
from .models import Business, BusinessMember, RolePermission, StaffPosition


class EmployeeAccessCell(serializers.Serializer):
    resource = serializers.CharField(max_length=64)
    action = serializers.CharField(max_length=64)
    scope = serializers.ChoiceField(choices=RolePermission.Scopes.values)


def validate_access_cells(cells):
    pairs = {(cell["resource"], cell["action"]) for cell in cells}
    if len(pairs) != len(cells) or any(
        action not in PERMISSION_CATALOG.get(resource, ()) and (resource, action) not in DENTAL_DETAIL_PARENTS
        for resource, action in pairs
    ):
        raise serializers.ValidationError("Use distinct actions from the CRM permission catalog.")
    for cell in cells:
        resource, action, scope = cell["resource"], cell["action"], cell["scope"]
        if ((resource, action) in DENTAL_DETAIL_PARENTS or resource in CLINIC_SETTINGS_RESOURCES
                or resource in {"operations", "sensitive_fields"}
                or action in {"outreach", "announcements", "assign", "auto_assign"} or action.startswith("receive_")
                or resource == "settings" and action == "update") and scope not in {"business", "none"}:
            raise serializers.ValidationError("This permission uses a business-wide grant or an explicit denial.")
    return cells


def with_access_cells(current, cells):
    grants = {resource: dict(actions) for resource, actions in current.items()}
    for cell in cells:
        resource, action, scope = cell["resource"], cell["action"], cell["scope"]
        if scope == RolePermission.Scopes.NONE:
            if resource in grants:
                grants[resource].pop(action, None)
                if not grants[resource]:
                    grants.pop(resource)
        else:
            grants.setdefault(resource, {})[action] = scope
    return grants


def access_cells(grants):
    for resource, actions in PERMISSION_CATALOG.items():
        for action in actions:
            if scope := grants.get(resource, {}).get(action):
                yield {"resource": resource, "action": action, "scope": scope}
    for resource, action in DENTAL_DETAIL_PARENTS:
        if scope := grants.get(resource, {}).get(action):
            yield {"resource": resource, "action": action, "scope": scope}


class EmployeeAccessChange(serializers.Serializer):
    expected_updated_at = serializers.DateTimeField()
    cells = EmployeeAccessCell(many=True, max_length=200, default=list)
    staff_position = serializers.ChoiceField(choices=StaffPosition.choices, required=False, allow_blank=True)
    colleague_access = ColleagueAccessField(required=False)

    def validate_cells(self, cells):
        return validate_access_cells(cells)

    def validate(self, attrs):
        if not attrs["cells"] and not {"staff_position", "colleague_access"}.intersection(attrs):
            raise serializers.ValidationError("Supply permissions or a staff position.")
        return attrs


@transaction.atomic
def change_employee_access(request, member, *, expected_updated_at, cells, staff_position=None, colleague_access=None):
    business = Business.objects.select_for_update().get(pk=member.business_id)
    member = BusinessMember.objects.select_for_update().get(pk=member.pk, business=business)
    if (business.owner_id != request.user.pk or request.user.is_platform_user
            or member.user_id == business.owner_id or not member.is_active):
        raise PermissionDenied()
    if member.updated_at != expected_updated_at:
        raise InvalidTransition("Employee access has changed. Reload it before saving.")
    grants = with_access_cells(member.crm_access, cells)
    position = member.staff_position if staff_position is None else staff_position
    if colleague_access is not None:
        validate_colleague_access(business, colleague_access, employee_id=member.pk)
    colleagues_changed = colleague_access is not None and colleague_access != member.colleague_access
    if grants == member.crm_access and position == member.staff_position and not colleagues_changed:
        return member
    previous_position = member.staff_position
    member.staff_position = position
    member.crm_access = grants
    if colleagues_changed:
        member.colleague_access = colleague_access
    member.updated_at = max(timezone.now(), member.updated_at + timedelta(microseconds=1))
    BusinessMember.objects.filter(pk=member.pk).update(
        crm_access=grants, staff_position=position, colleague_access=member.colleague_access, updated_at=member.updated_at,
    )
    write_audit_log(request, AuditLog.Actions.UPDATE, member, business=business, metadata={
        "operation": "employee_access",
        "cells": cells,
        **({"colleague_access": colleague_access} if colleagues_changed else {}),
        **({"staff_position": {"from": previous_position, "to": position}} if position != previous_position else {}),
    })
    return member
