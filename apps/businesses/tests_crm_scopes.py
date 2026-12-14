"""Explicit individual permissions for API fixtures using the pre-transition role editor."""
from apps.businesses.models import BusinessMember


def grant_fixture_access(member, **grants):
    """Copy one fixture role at a defined point. Production roles do not grant CRM rights."""
    access = {}
    if member.business_role_id:
        for permission in member.business_role.permissions.all():
            access.setdefault(permission.resource, {})[permission.action] = (
                permission.scope if permission.is_allowed else "none"
            )
    for resource, actions in grants.items():
        access.setdefault(resource, {}).update(actions)
    member.crm_access = access
    member.save(update_fields=["crm_access"])
    return member


def sync_fixture_role(role):
    for member in BusinessMember.objects.filter(business=role.business, business_role=role):
        grant_fixture_access(member)
