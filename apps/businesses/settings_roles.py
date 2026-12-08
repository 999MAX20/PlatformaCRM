from uuid import uuid4

from django.db import transaction
from django.db.models import Q
from django.utils import timezone
from rest_framework import serializers
from rest_framework.exceptions import NotFound, PermissionDenied

from apps.core.audit import write_audit_log
from apps.core.domain_errors import InvalidTransition
from apps.core.models import AuditLog

from .access import (
    CANONICAL_BUSINESS_ROLES, CLINIC_SETTINGS_RESOURCES, DENTAL_DETAIL_PARENTS,
    PERMISSION_CATALOG, configured_access_scope, role_permission_allows,
)
from .individual_crm_access import EmployeeAccessCell, validate_clinic_settings_changes
from .models import Business, BusinessInvitation, BusinessMember, BusinessRole, RolePermission


SETTINGS_ROLE = "settings-role"
INVITATION_ROLE_SOURCE = "invitation_source_role_id"
SCOPES = tuple(RolePermission.Scopes.values)
STANDARD_ASSIGNABLE = set(CANONICAL_BUSINESS_ROLES) - {BusinessMember.Roles.OWNER}


class SettingsRoleCells(serializers.Serializer):
    cells = EmployeeAccessCell(many=True, allow_empty=True, max_length=200)

    def validate_cells(self, cells):
        pairs = {(cell["resource"], cell["action"]) for cell in cells}
        if len(pairs) != len(cells) or any(
            action not in PERMISSION_CATALOG.get(resource, ()) and (resource, action) not in DENTAL_DETAIL_PARENTS
            for resource, action in pairs
        ):
            raise serializers.ValidationError("Select distinct CRM actions.")
        validate_clinic_settings_changes(cells)
        return cells


class CreateSettingsRole(SettingsRoleCells):
    name = serializers.CharField(max_length=128)


class EditSettingsRole(SettingsRoleCells):
    name = serializers.CharField(max_length=128, required=False)


class ReplaceSettingsRole(serializers.Serializer):
    replacement = serializers.IntegerField(min_value=1, required=False)
    members = serializers.ListField(child=serializers.IntegerField(min_value=1))
    invitations = serializers.ListField(child=serializers.IntegerField(min_value=1))


def assert_settings_role_owner(actor, business):
    if actor.is_platform_user or business.owner_id != actor.pk:
        raise PermissionDenied()


def validate_settings_role_assignment(actor, business, previous, proposed, member_role):
    if any(role and role.preset_key == SETTINGS_ROLE for role in (previous, proposed)):
        assert_settings_role_owner(actor, business)
        if proposed and proposed.preset_key == SETTINGS_ROLE and member_role == BusinessMember.Roles.OWNER:
            raise serializers.ValidationError({"business_role": "The owner keeps the owner role."})


def _editable_role(business, role_id, *, include_standard=False):
    candidates = Q(is_system=False, preset_key=SETTINGS_ROLE)
    if include_standard:
        candidates |= Q(is_system=True, preset_key__in=STANDARD_ASSIGNABLE)
    role = BusinessRole.objects.select_for_update().filter(candidates, pk=role_id, business=business, is_active=True).first()
    if role is None:
        raise NotFound()
    return role


def _permission_keys(business):
    keys = [(resource, action) for resource, actions in PERMISSION_CATALOG.items() for action in actions]
    if business.business_type == Business.BusinessTypes.DENTISTRY:
        keys.extend(DENTAL_DETAIL_PARENTS)
    return keys


def _set_cells(role, cells, *, initialize=False, edit_template=False):
    valid = set(_permission_keys(role.business))
    scopes = dict.fromkeys(valid, RolePermission.Scopes.NONE) if initialize else {}
    for cell in cells:
        key = cell["resource"], cell["action"]
        if key not in valid:
            raise serializers.ValidationError({"cells": "This action is unavailable for the business."})
        scopes[key] = cell["scope"]
        if edit_template and key[0] in CLINIC_SETTINGS_RESOURCES and key[1] == "update":
            scopes[key[0], "view"] = cell["scope"]
    RolePermission.objects.bulk_create([
        RolePermission(business_role=role, resource=resource, action=action, scope=scope,
                       is_allowed=scope != RolePermission.Scopes.NONE)
        for (resource, action), scope in sorted(scopes.items())
    ], update_conflicts=True, unique_fields=["business_role", "resource", "action"],
       update_fields=["scope", "is_allowed", "updated_at"])


def _assert_unique_name(business, name, *, exclude=None):
    if BusinessRole.objects.filter(business=business, name__iexact=name).exclude(pk=exclude).exists():
        raise serializers.ValidationError({"name": "A role with this name already exists."})


@transaction.atomic
def create_settings_role(request, business, *, name, cells):
    business = Business.objects.select_for_update().get(pk=business.pk)
    assert_settings_role_owner(request.user, business)
    _assert_unique_name(business, name)
    role = BusinessRole.objects.create(business=business, name=name, preset_key=SETTINGS_ROLE)
    _set_cells(role, cells, initialize=True, edit_template=True)
    write_audit_log(request, AuditLog.Actions.CREATE, role, business=business)
    return role


@transaction.atomic
def update_settings_role(request, role, *, name=None, cells=None):
    business = Business.objects.select_for_update().get(pk=role.business_id)
    assert_settings_role_owner(request.user, business)
    role = _editable_role(business, role.pk, include_standard=True)
    if name is not None:
        if role.is_system:
            raise serializers.ValidationError({"name": "Standard role names are fixed."})
        _assert_unique_name(business, name, exclude=role.pk)
        role.name = name
    if cells is not None:
        _set_cells(role, cells, edit_template=True)
        if role.is_system and cells:
            BusinessMember.objects.filter(business=business, role=role.preset_key, business_role__isnull=True).exclude(
                user_id=business.owner_id,
            ).update(business_role=role, updated_at=timezone.now())
    role.save(update_fields=["name", "updated_at"])
    write_audit_log(request, AuditLog.Actions.UPDATE, role, business=business,
                    metadata={"kind": "settings_role", "cells": cells} if cells is not None else None)
    return role


def _usage(role):
    members = role.members.filter(business_id=role.business_id).select_related("user").order_by("pk")
    invitations = BusinessInvitation.objects.filter(
        business_id=role.business_id, revoked_at__isnull=True, accepted_at__isnull=True, expires_at__gt=timezone.now(),
    ).filter(Q(business_role=role) | Q(
        business_role__business_id=role.business_id, business_role__preset_key="employee-access",
        business_role__permissions_json__invitation_source_role_id=role.pk,
    )).select_related("business_role").order_by("pk")
    return members, invitations


def settings_role_usage(request, role):
    assert_settings_role_owner(request.user, role.business)
    if role.preset_key != SETTINGS_ROLE or role.is_system or not role.is_active:
        raise NotFound()
    members, invitations = _usage(role)
    return {
        "members": [{"id": item.pk, "name": item.user.full_name or item.user.email} for item in members],
        "invitations": [{"id": item.pk, "name": item.email} for item in invitations],
    }


def _cached_rules(role):
    if role is not None and not hasattr(role, "_permission_read_rules"):
        role._permission_read_rules = {
            (resource, action): (allowed, scope) for resource, action, allowed, scope
            in role.permissions.values_list("resource", "action", "is_allowed", "scope")
        }


def _invitation_scope(role, base_role, resource, action):
    if (resource, action) in DENTAL_DETAIL_PARENTS:
        return (RolePermission.Scopes.NONE if role_permission_allows(role, resource, action, exact=True)
                == RolePermission.Scopes.NONE else RolePermission.Scopes.BUSINESS)
    return configured_access_scope(role, base_role, resource, action) or RolePermission.Scopes.NONE


def _replace_invitation(invitation, replacement):
    current = invitation.business_role
    _cached_rules(current)
    _cached_rules(replacement)
    replacement_base = replacement.preset_key if replacement.is_system else invitation.role
    cells = []
    for resource, action in _permission_keys(invitation.business):
        old_scope = _invitation_scope(current, invitation.role, resource, action)
        new_scope = _invitation_scope(replacement, replacement_base, resource, action)
        cells.append({"resource": resource, "action": action, "scope": min(old_scope, new_scope, key=SCOPES.index)})
    snapshot = BusinessRole.objects.create(
        business=invitation.business, preset_key="employee-access",
        name=f"{replacement.name[:86]} · {uuid4().hex}",
        permissions_json={INVITATION_ROLE_SOURCE: replacement.pk},
    )
    _set_cells(snapshot, cells)
    invitation.business_role = snapshot
    invitation.save(update_fields=["business_role", "updated_at"])


@transaction.atomic
def archive_settings_role(request, role, *, members, invitations, replacement=None):
    business = Business.objects.select_for_update().get(pk=role.business_id)
    assert_settings_role_owner(request.user, business)
    role = _editable_role(business, role.pk)
    from apps.medical.role_guards import assert_medical_role_history_preserved
    assert_medical_role_history_preserved(role)
    member_query, invitation_query = _usage(role)
    assigned = list(member_query.select_for_update(of=("self",)))
    pending = list(invitation_query.select_for_update(of=("self",)))
    if sorted(members) != [item.pk for item in assigned] or sorted(invitations) != [item.pk for item in pending]:
        raise InvalidTransition("Role usage changed. Reload the list before replacing it.")
    if assigned or pending:
        target = BusinessRole.objects.select_for_update().filter(
            pk=replacement, business=business, is_active=True,
        ).exclude(pk=role.pk).first()
        if not target or not (
            (target.is_system and target.preset_key in STANDARD_ASSIGNABLE) or
            (not target.is_system and target.preset_key == SETTINGS_ROLE)
        ):
            raise serializers.ValidationError({"replacement": "Select an available role from this business."})
        if any(item.role == BusinessMember.Roles.OWNER or item.user_id == business.owner_id for item in assigned):
            raise InvalidTransition("Ownership must be handled explicitly.")
        for member in assigned:
            member.business_role = target
            if target.is_system:
                member.role = target.preset_key
            member.save(update_fields=["business_role", "role", "updated_at"])
        for invitation in pending:
            _replace_invitation(invitation, target)
    role.is_active = False
    role.save(update_fields=["is_active", "updated_at"])
    write_audit_log(request, AuditLog.Actions.DELETE, role, business=business, metadata={
        "kind": "settings_role_archive", "replacement": replacement, "members": members, "invitations": invitations,
    })
