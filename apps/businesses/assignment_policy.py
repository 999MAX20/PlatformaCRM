from django.utils import timezone
from rest_framework.exceptions import PermissionDenied, ValidationError

from apps.businesses.access import Actions, Resources, can, employee_scope, team_user_ids_for, user_is_business_owner
from apps.businesses.models import BusinessMember, RolePermission
from apps.core.domain_errors import AssigneeUnavailable


ASSIGNABLE_RESOURCES = {Resources.LEADS, Resources.DEALS, Resources.CONVERSATIONS, Resources.TASKS}


def member_is_available(member, *, now=None):
    now = now or timezone.now()
    if not member.is_active:
        return False
    if member.availability_status == BusinessMember.AvailabilityStatuses.AVAILABLE:
        return True
    return bool(member.unavailable_until and member.unavailable_until <= now)


def _member_can_receive_assignment(member, resource):
    return (member.user_id == member.business.owner_id or resource not in ASSIGNABLE_RESOURCES
            or employee_scope(member, resource, "assign") == "business")


def resolve_assignment_member(*, business, user, resource):
    if business.owner_id == user.id:
        member = business.members.filter(user=user, is_active=True).first()
        if member is None:
            return None
    else:
        member = business.members.filter(user=user, is_active=True).first()
        if member is None:
            raise ValidationError({"user_id": "Assignee must be an active member of this business."})
    if member and not _member_can_receive_assignment(member, resource):
        raise ValidationError({"user_id": "This employee cannot receive this type of work."})
    if member is not None and not member_is_available(member):
        raise AssigneeUnavailable(
            errors={"user_id": "Select an available member or configured fallback."}
        )
    return member


def _actor_assignment_scope(actor, business, resource):
    if user_is_business_owner(actor, business):
        return RolePermission.Scopes.BUSINESS
    result = can(actor, business, resource, Actions.UPDATE)
    if not result.allowed:
        raise PermissionDenied(result.reason or "Assignment is not allowed.")
    return result.scope


def assignment_candidates(*, actor, business, resource):
    scope = _actor_assignment_scope(actor, business, resource)
    members = business.members.filter(is_active=True).select_related("user", "business")
    if scope == RolePermission.Scopes.OWN:
        members = members.filter(user_id=actor.id)
    elif scope == RolePermission.Scopes.TEAM:
        members = members.filter(user_id__in=team_user_ids_for(actor, business))
    now = timezone.now()
    return [member for member in members.order_by("user__full_name", "user_id")
            if _member_can_receive_assignment(member, resource) and member_is_available(member, now=now)]


def assert_assignment_allowed(*, actor, business, target_user, resource):
    target_member = resolve_assignment_member(business=business, user=target_user, resource=resource)
    scope = _actor_assignment_scope(actor, business, resource)
    if scope == RolePermission.Scopes.OWN and target_user.id != actor.id:
        raise PermissionDenied("You can assign this work item only to yourself.")
    if scope == RolePermission.Scopes.TEAM and target_user.id not in team_user_ids_for(actor, business):
        raise PermissionDenied("Target assignee must belong to your active team.")
    return target_member


def available_fallback_user(member):
    if member is None or member_is_available(member):
        return member.user if member else None
    fallback = member.fallback_member
    if fallback and fallback.business_id == member.business_id and member_is_available(fallback):
        return fallback.user
    return None
