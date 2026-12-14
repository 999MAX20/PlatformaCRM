"""Resolve clinical permissions from the employee being acted as, on every request.

The workflow kind is derived. It is never a separately managed entitlement.
Patient, visit, authorship and signature checks remain in the domain services.
"""
from dataclasses import dataclass

from django.contrib.auth import get_user_model
from rest_framework.exceptions import PermissionDenied

from apps.branches.access import accessible_branches
from apps.branches.models import Branch
from apps.businesses.access import ensure_owner_memberships_for_user
from apps.businesses.capabilities import assert_resource_enabled
from apps.businesses.dental_access import CLINICAL_ACTIONS, allowed_for_position, clinical_branch_ids
from apps.businesses.models import Business, BusinessMember, StaffPosition
from apps.core.domain_errors import ModuleDisabled


@dataclass(frozen=True)
class ClinicalAccess:
    member_id: int
    business_id: int
    user_id: int
    kind: str
    scope: str
    branch_ids: tuple[int, ...] | None
    director: bool = False

    @property
    def all_branches(self):
        # No additional limit from the pre-conversion clinical area.
        # The shared CRM branch selection always applies.
        return self.branch_ids is None


def clinical_kind(member):
    if member.staff_position == StaffPosition.DOCTOR:
        return "head" if member.crm_access.get("medical_records", {}).get("supervise") == "business" else "doctor"
    return {StaffPosition.ADMINISTRATOR: "reception", StaffPosition.ASSISTANT: "assistant"}.get(member.staff_position)


def staff_in_clinical_branch(employees, branch):
    """Bulk staff lists obey both the CRM branch and any narrower imported limit."""
    from django.db.models import Q
    from apps.branches.models import BranchAccess

    grants = BranchAccess.objects.filter(member__business_id=branch.business_id)
    eligible = grants.filter(Q(all_branches=True) | Q(branches=branch)).values("member_id")
    members = employees.filter(business_id=branch.business_id)
    condition = Q(pk__in=eligible) | Q(user_id=branch.business.owner_id)
    if branch.uses_business_defaults:
        condition |= ~Q(pk__in=grants.values("member_id"))
    ids = []
    for member in members.filter(condition).select_related(None).only("pk", "user_id", "crm_access"):
        limit = clinical_branch_ids(member.crm_access)
        if limit is None or branch.pk in limit or member.user_id == branch.business.owner_id:
            ids.append(member.pk)
    return members.filter(pk__in=ids)


def current_clinical_member(user, business):
    if not user or not user.is_authenticated or not user.is_active or user.is_platform_user or business is None:
        raise PermissionDenied()
    current = Business.objects.filter(pk=business.pk, business_type=Business.BusinessTypes.DENTISTRY).first()
    if current is None:
        raise PermissionDenied()
    members = BusinessMember.objects.select_related("user").filter(
        business=current, user_id=user.pk, user__is_active=True, is_active=True)
    member = members.first()
    director = current.owner_id == user.pk
    if director and member is None:
        # Older clinics can predate owner memberships. Use the same locked
        # ownership reconciliation as /auth/me, never assign a clinical role.
        account = get_user_model().objects.filter(pk=user.pk, is_active=True).first()
        if account is None or account.is_platform_user:
            raise PermissionDenied()
        assert_resource_enabled(current, "medical_records")
        ensure_owner_memberships_for_user(account)
        member = members.filter(business__owner_id=account.pk).first()
    if member is None or member.user.is_platform_user:
        raise PermissionDenied()
    assert_resource_enabled(current, "medical_records")
    return member, director


def permission_for(member, director, resource, action):
    if action not in CLINICAL_ACTIONS.get(resource, ()):
        raise PermissionDenied()
    if director:
        return ClinicalAccess(member.pk, member.business_id, member.user_id, "head", "business", None, True)
    if not allowed_for_position(member.staff_position, resource, action):
        raise PermissionDenied()
    kind = clinical_kind(member)
    scope = member.crm_access.get(resource, {}).get(action)
    if not kind or scope not in ("own", "team", "business"):
        raise PermissionDenied()
    if resource == "medical_documents" and action == "approve" and kind != "head":
        raise PermissionDenied()
    ids = clinical_branch_ids(member.crm_access)
    return ClinicalAccess(member.pk, member.business_id, member.user_id, kind, scope,
                          tuple(ids) if ids is not None else None)


def assert_medical_role_permission(user, business, resource, action):
    if action not in CLINICAL_ACTIONS.get(resource, ()):
        raise PermissionDenied()
    return permission_for(*current_clinical_member(user, business), resource, action)


def effective_clinical_permissions(user, business):
    try:
        member, director = current_clinical_member(user, business)
    except (PermissionDenied, ModuleDisabled):
        return []
    result = []
    for resource, actions in CLINICAL_ACTIONS.items():
        for action in actions:
            try:
                grant = permission_for(member, director, resource, action)
            except PermissionDenied:
                continue
            result.append({"resource": resource, "action": action, "scope": grant.scope})
    return result


def visible_clinical_kind(user, business):
    """Compatibility hint for Formy. It cannot authorize any operation."""
    if not business or business.business_type != Business.BusinessTypes.DENTISTRY:
        return None
    try:
        member, director = current_clinical_member(user, business)
    except (PermissionDenied, ModuleDisabled):
        return None
    for resource in ("medical_patients", "medical_records", "medical_documents"):
        try:
            return permission_for(member, director, resource, "view").kind
        except PermissionDenied:
            continue
    return None


def medical_workspace_visibility(user, business):
    from .local_appointment_overview import can_read_local_appointment_overview
    visibility = {"patient_data": False, "record_registry": False, "form_057": False}
    try:
        member, director = current_clinical_member(user, business)
    except (PermissionDenied, ModuleDisabled):
        return visibility

    def allows(resource, action="view"):
        try:
            permission_for(member, director, resource, action)
            return True
        except PermissionDenied:
            return False

    clinician = director or clinical_kind(member) in ("doctor", "head")
    visibility.update({
        # This flag opens the registration form and preparation endpoint. A
        # clinician can read their own patient's data without reception powers.
        "patient_data": (director or clinical_kind(member) == "reception") and allows("medical_patients"),
        "record_registry": clinician and allows("medical_records"),
        "form_057": clinician and allows("medical_documents"),
    })
    if director:
        visibility["director"] = True
    if clinician and allows("medical_records") and allows("medical_documents") and allows("medical_documents", "export"):
        visibility["booking_printables"] = True
    if allows("medical_documents", "print_ready"):
        visibility["print_ready"] = True
    if can_read_local_appointment_overview(user, business):
        visibility["local_appointment_overview"] = True
    return visibility


def assert_medical_branch_permission(user, business, resource, action, *, branch, require_active=True):
    context = assert_medical_role_permission(user, business, resource, action)
    branches = Branch.objects.filter(business_id=business.pk, pk=getattr(branch, "pk", None))
    if require_active:
        branches = branches.filter(is_active=True, archived_at__isnull=True)
    if not context.all_branches:
        branches = branches.filter(pk__in=context.branch_ids)
    current_business = Business.objects.get(pk=business.pk)
    current_user = get_user_model().objects.get(pk=context.user_id)
    branches = branches.filter(pk__in=accessible_branches(current_user, current_business).values("pk"))
    if not branches.exists():
        raise PermissionDenied()
    return context
