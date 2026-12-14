from dataclasses import dataclass
from django.conf import settings

from django.db import transaction
from django.db.models import Q
from rest_framework.exceptions import PermissionDenied

from apps.businesses.models import Business, BusinessMember, BusinessRole, RolePermission
from apps.businesses.dental_access import CLINICAL_ACTIONS, position_for
from apps.core.domain_errors import ModuleDisabled
from apps.core.permissions import platform_admin_has_global_access, is_platform_admin, user_can_access_business


class Resources:
    CLIENTS = "clients"
    PAYMENTS = "payments"
    CASH_ACCOUNTING_REPORTS = "cash_accounting_reports"
    LEADS = "leads"
    DEALS = "deals"
    APPOINTMENTS = "appointments"
    CONVERSATIONS = "conversations"
    TASKS = "tasks"
    ANALYTICS = "analytics"
    SETTINGS = "settings"
    CLINIC_SCHEDULE = "clinic_schedule"
    CLINIC_SERVICES = "clinic_services"
    CLINIC_MESSAGES = "clinic_messages"
    TEAM = "team"
    BILLING = "billing"
    INTEGRATIONS = "integrations"
    AUTOMATIONS = "automations"
    AUDIT_LOGS = "audit_logs"
    NOTIFICATIONS = "notifications"
    AI_ASSISTANT = "ai_assistant"
    AI_ANALYST = "ai_analyst"
    AI_PIPELINE = "ai_pipeline"
    AI_OUTREACH = "ai_outreach"
    AI_AUTOMATION = "ai_automation"
    OPERATIONS = "operations"
    SENSITIVE_FIELDS = "sensitive_fields"


class Actions:
    VIEW = "view"
    CREATE = "create"
    UPDATE = "update"
    DELETE = "delete"
    MANAGE = "manage"
    SUGGEST = "suggest"
    EXECUTE = "execute"
    APPROVE = "approve"
    CANCEL = "cancel"
    RESCHEDULE = "reschedule"
    REFUND = "refund"
    POST_EXPENSE = "post_expense"
    VIEW_NOTES = "view_notes"
    EDIT_NOTES = "edit_notes"


DENTAL_DETAIL_PARENTS = {
    (Resources.APPOINTMENTS, Actions.CANCEL): (Actions.UPDATE,),
    (Resources.APPOINTMENTS, Actions.RESCHEDULE): (Actions.UPDATE,),
    (Resources.PAYMENTS, Actions.REFUND): (Actions.MANAGE,),
    (Resources.CLIENTS, Actions.VIEW_NOTES): (Actions.VIEW,),
    (Resources.CLIENTS, Actions.EDIT_NOTES): (Actions.UPDATE, Actions.CREATE),
}
CLIENT_NOTES_RESTRICTED_ROLES = {
    BusinessMember.Roles.OPERATOR, BusinessMember.Roles.SUPPORT, BusinessMember.Roles.SPECIALIST,
    BusinessMember.Roles.STAFF, BusinessMember.Roles.DOCTOR,
}


OWNERSHIP_FIELDS = (
    "responsible_user",
    "assigned_to",
    "owner",
    "assignee",
    "created_by",
    "requested_by",
    "manager",
    "operator",
    "user",
    "recipient",
)


CLINIC_SETTINGS_RESOURCES = {Resources.CLINIC_SCHEDULE, Resources.CLINIC_SERVICES, Resources.CLINIC_MESSAGES}

PERMISSION_CATALOG = {
    Resources.PAYMENTS: [Actions.VIEW, Actions.CREATE, Actions.MANAGE, Actions.POST_EXPENSE],
    Resources.CASH_ACCOUNTING_REPORTS: [Actions.VIEW],
    Resources.CLIENTS: [Actions.VIEW, Actions.CREATE, Actions.UPDATE, Actions.DELETE],
    Resources.LEADS: [Actions.VIEW, Actions.CREATE, Actions.UPDATE, Actions.DELETE, "assign", "auto_assign"],
    Resources.DEALS: [Actions.VIEW, Actions.CREATE, Actions.UPDATE, Actions.DELETE, "assign"],
    Resources.APPOINTMENTS: [Actions.VIEW, Actions.CREATE, Actions.UPDATE, Actions.DELETE],
    Resources.CONVERSATIONS: [Actions.VIEW, Actions.CREATE, Actions.UPDATE, Actions.MANAGE, "assign", "auto_assign"],
    Resources.TASKS: [Actions.VIEW, Actions.CREATE, Actions.UPDATE, Actions.DELETE, "assign", "auto_assign"],
    Resources.ANALYTICS: [Actions.VIEW, "team_performance"],
    Resources.SETTINGS: [Actions.VIEW, Actions.UPDATE],
    Resources.CLINIC_SCHEDULE: [Actions.VIEW, Actions.UPDATE],
    Resources.CLINIC_SERVICES: [Actions.VIEW, Actions.UPDATE],
    Resources.CLINIC_MESSAGES: [Actions.VIEW, Actions.UPDATE],
    Resources.TEAM: [Actions.VIEW, Actions.MANAGE],
    Resources.BILLING: [Actions.VIEW, Actions.MANAGE],
    Resources.INTEGRATIONS: [Actions.VIEW, Actions.MANAGE],
    Resources.AUTOMATIONS: [Actions.VIEW, Actions.CREATE, Actions.UPDATE, Actions.DELETE, Actions.MANAGE],
    Resources.AUDIT_LOGS: [Actions.VIEW, Actions.MANAGE],
    Resources.NOTIFICATIONS: [Actions.VIEW, Actions.UPDATE, Actions.MANAGE, "outreach", "announcements",
                               "receive_sales", "receive_operations", "receive_technical",
                               "receive_management", "receive_tasks", "receive_handoff", "receive_outreach"],
    Resources.AI_ASSISTANT: [Actions.VIEW, Actions.SUGGEST, Actions.EXECUTE, Actions.MANAGE],
    Resources.AI_ANALYST: [Actions.VIEW, Actions.SUGGEST, Actions.MANAGE],
    Resources.AI_PIPELINE: [Actions.VIEW, Actions.SUGGEST, Actions.EXECUTE, Actions.APPROVE, Actions.MANAGE],
    Resources.AI_OUTREACH: [Actions.VIEW, Actions.SUGGEST, Actions.EXECUTE, Actions.APPROVE, Actions.MANAGE],
    Resources.AI_AUTOMATION: [Actions.VIEW, Actions.SUGGEST, Actions.EXECUTE, Actions.APPROVE, Actions.MANAGE],
    Resources.OPERATIONS: ["view_support_cases", "restore_archive", "work_queue_unassigned"],
    Resources.SENSITIVE_FIELDS: ["view_all", "view_internal"],
}

CANONICAL_BUSINESS_ROLES = (
    BusinessMember.Roles.OWNER,
    BusinessMember.Roles.ADMIN,
    BusinessMember.Roles.MANAGER,
    BusinessMember.Roles.OPERATOR,
    BusinessMember.Roles.SPECIALIST,
)

SPECIALIST_PERMISSIONS = {
    Resources.CLIENTS: {Actions.VIEW: RolePermission.Scopes.BUSINESS},
    Resources.LEADS: {
        Actions.VIEW: RolePermission.Scopes.OWN,
        Actions.UPDATE: RolePermission.Scopes.OWN,
    },
    Resources.APPOINTMENTS: {
        Actions.VIEW: RolePermission.Scopes.OWN,
        Actions.UPDATE: RolePermission.Scopes.OWN,
    },
    Resources.TASKS: {
        Actions.CREATE: RolePermission.Scopes.OWN,
        Actions.VIEW: RolePermission.Scopes.OWN,
        Actions.UPDATE: RolePermission.Scopes.OWN,
    },
    Resources.NOTIFICATIONS: {
        Actions.VIEW: RolePermission.Scopes.OWN,
        Actions.UPDATE: RolePermission.Scopes.OWN,
    },
    Resources.AI_ASSISTANT: {
        Actions.VIEW: RolePermission.Scopes.OWN,
        Actions.SUGGEST: RolePermission.Scopes.OWN,
    },
}

# Existing staff/doctor memberships keep their previous read surface until an
# owner explicitly moves them to the canonical specialist profile. This avoids
# silently changing access for already assigned teams.
LEGACY_SPECIALIST_PERMISSIONS = {
    **SPECIALIST_PERMISSIONS,
    Resources.TASKS: {
        Actions.VIEW: RolePermission.Scopes.OWN,
        Actions.UPDATE: RolePermission.Scopes.OWN,
    },
    Resources.APPOINTMENTS: {
        Actions.VIEW: RolePermission.Scopes.BUSINESS,
        Actions.UPDATE: RolePermission.Scopes.OWN,
    },
}

ROLE_PRESETS = {
    BusinessMember.Roles.OWNER: {
        "*": {Actions.MANAGE: RolePermission.Scopes.BUSINESS},
    },
    BusinessMember.Roles.ADMIN: {
        "*": {Actions.MANAGE: RolePermission.Scopes.BUSINESS},
    },
    BusinessMember.Roles.MANAGER: {
        Resources.PAYMENTS: {Actions.VIEW: RolePermission.Scopes.BUSINESS, Actions.CREATE: RolePermission.Scopes.BUSINESS},
        Resources.CLIENTS: {Actions.VIEW: RolePermission.Scopes.BUSINESS, Actions.CREATE: RolePermission.Scopes.BUSINESS, Actions.UPDATE: RolePermission.Scopes.BUSINESS},
        Resources.LEADS: {Actions.VIEW: RolePermission.Scopes.TEAM, Actions.CREATE: RolePermission.Scopes.BUSINESS, Actions.UPDATE: RolePermission.Scopes.TEAM},
        Resources.DEALS: {Actions.VIEW: RolePermission.Scopes.TEAM, Actions.CREATE: RolePermission.Scopes.BUSINESS, Actions.UPDATE: RolePermission.Scopes.TEAM},
        Resources.APPOINTMENTS: {Actions.VIEW: RolePermission.Scopes.BUSINESS, Actions.CREATE: RolePermission.Scopes.BUSINESS, Actions.UPDATE: RolePermission.Scopes.BUSINESS},
        Resources.CONVERSATIONS: {Actions.VIEW: RolePermission.Scopes.BUSINESS, Actions.CREATE: RolePermission.Scopes.BUSINESS, Actions.UPDATE: RolePermission.Scopes.BUSINESS, Actions.MANAGE: RolePermission.Scopes.BUSINESS},
        Resources.TASKS: {Actions.VIEW: RolePermission.Scopes.TEAM, Actions.CREATE: RolePermission.Scopes.BUSINESS, Actions.UPDATE: RolePermission.Scopes.TEAM},
        Resources.ANALYTICS: {Actions.VIEW: RolePermission.Scopes.BUSINESS},
        Resources.NOTIFICATIONS: {Actions.VIEW: RolePermission.Scopes.BUSINESS, Actions.UPDATE: RolePermission.Scopes.BUSINESS},
        Resources.SETTINGS: {Actions.VIEW: RolePermission.Scopes.BUSINESS},
        Resources.AI_ASSISTANT: {Actions.VIEW: RolePermission.Scopes.BUSINESS, Actions.SUGGEST: RolePermission.Scopes.BUSINESS, Actions.EXECUTE: RolePermission.Scopes.BUSINESS},
        Resources.AI_ANALYST: {Actions.VIEW: RolePermission.Scopes.BUSINESS, Actions.SUGGEST: RolePermission.Scopes.BUSINESS},
        Resources.AI_PIPELINE: {Actions.VIEW: RolePermission.Scopes.BUSINESS, Actions.SUGGEST: RolePermission.Scopes.BUSINESS, Actions.EXECUTE: RolePermission.Scopes.OWN},
    },
    BusinessMember.Roles.OPERATOR: {
        Resources.CLIENTS: {Actions.VIEW: RolePermission.Scopes.BUSINESS, Actions.UPDATE: RolePermission.Scopes.OWN},
        Resources.LEADS: {Actions.VIEW: RolePermission.Scopes.BUSINESS, Actions.CREATE: RolePermission.Scopes.BUSINESS, Actions.UPDATE: RolePermission.Scopes.OWN},
        Resources.APPOINTMENTS: {Actions.VIEW: RolePermission.Scopes.BUSINESS, Actions.CREATE: RolePermission.Scopes.BUSINESS, Actions.UPDATE: RolePermission.Scopes.BUSINESS},
        Resources.CONVERSATIONS: {Actions.VIEW: RolePermission.Scopes.BUSINESS, Actions.CREATE: RolePermission.Scopes.BUSINESS, Actions.UPDATE: RolePermission.Scopes.OWN},
        Resources.TASKS: {Actions.CREATE: RolePermission.Scopes.OWN, Actions.VIEW: RolePermission.Scopes.OWN, Actions.UPDATE: RolePermission.Scopes.OWN},
        Resources.NOTIFICATIONS: {Actions.VIEW: RolePermission.Scopes.OWN, Actions.UPDATE: RolePermission.Scopes.OWN},
        Resources.AI_ASSISTANT: {Actions.VIEW: RolePermission.Scopes.OWN, Actions.SUGGEST: RolePermission.Scopes.OWN},
        Resources.AI_PIPELINE: {Actions.VIEW: RolePermission.Scopes.OWN, Actions.SUGGEST: RolePermission.Scopes.OWN},
    },
    BusinessMember.Roles.MARKETER: {
        Resources.CLIENTS: {Actions.VIEW: RolePermission.Scopes.BUSINESS},
        Resources.LEADS: {Actions.VIEW: RolePermission.Scopes.BUSINESS, Actions.CREATE: RolePermission.Scopes.BUSINESS},
        Resources.ANALYTICS: {Actions.VIEW: RolePermission.Scopes.BUSINESS},
        Resources.AUTOMATIONS: {Actions.VIEW: RolePermission.Scopes.BUSINESS, Actions.CREATE: RolePermission.Scopes.BUSINESS, Actions.UPDATE: RolePermission.Scopes.BUSINESS},
        Resources.NOTIFICATIONS: {Actions.VIEW: RolePermission.Scopes.BUSINESS, Actions.UPDATE: RolePermission.Scopes.OWN, Actions.MANAGE: RolePermission.Scopes.BUSINESS},
        Resources.AI_ASSISTANT: {Actions.VIEW: RolePermission.Scopes.BUSINESS, Actions.SUGGEST: RolePermission.Scopes.BUSINESS},
        Resources.AI_ANALYST: {Actions.VIEW: RolePermission.Scopes.BUSINESS, Actions.SUGGEST: RolePermission.Scopes.BUSINESS},
        Resources.AI_OUTREACH: {Actions.VIEW: RolePermission.Scopes.BUSINESS, Actions.SUGGEST: RolePermission.Scopes.BUSINESS, Actions.EXECUTE: RolePermission.Scopes.BUSINESS},
    },
    BusinessMember.Roles.ACCOUNTANT: {
        Resources.CLIENTS: {Actions.VIEW: RolePermission.Scopes.BUSINESS},
        Resources.ANALYTICS: {Actions.VIEW: RolePermission.Scopes.BUSINESS},
        Resources.BILLING: {Actions.VIEW: RolePermission.Scopes.BUSINESS},
        Resources.NOTIFICATIONS: {Actions.VIEW: RolePermission.Scopes.OWN, Actions.UPDATE: RolePermission.Scopes.OWN},
        Resources.AI_ANALYST: {Actions.VIEW: RolePermission.Scopes.BUSINESS},
    },
    BusinessMember.Roles.SUPPORT: {
        Resources.CLIENTS: {Actions.VIEW: RolePermission.Scopes.BUSINESS},
        Resources.LEADS: {Actions.VIEW: RolePermission.Scopes.BUSINESS},
        Resources.DEALS: {Actions.VIEW: RolePermission.Scopes.BUSINESS},
        Resources.APPOINTMENTS: {Actions.VIEW: RolePermission.Scopes.BUSINESS},
        Resources.CONVERSATIONS: {Actions.VIEW: RolePermission.Scopes.BUSINESS},
        Resources.NOTIFICATIONS: {Actions.VIEW: RolePermission.Scopes.OWN, Actions.UPDATE: RolePermission.Scopes.OWN},
        Resources.AI_ASSISTANT: {Actions.VIEW: RolePermission.Scopes.OWN, Actions.SUGGEST: RolePermission.Scopes.OWN},
    },
    BusinessMember.Roles.SPECIALIST: SPECIALIST_PERMISSIONS,
    BusinessMember.Roles.STAFF: LEGACY_SPECIALIST_PERMISSIONS,
    BusinessMember.Roles.DOCTOR: LEGACY_SPECIALIST_PERMISSIONS,
}


ROLE_DISPLAY_NAMES = {
    BusinessMember.Roles.OWNER: "Владелец",
    BusinessMember.Roles.ADMIN: "Администратор",
    BusinessMember.Roles.MANAGER: "Менеджер",
    BusinessMember.Roles.OPERATOR: "Оператор",
    BusinessMember.Roles.SPECIALIST: "Специалист",
    BusinessMember.Roles.MARKETER: "Маркетолог",
    BusinessMember.Roles.ACCOUNTANT: "Бухгалтер",
    BusinessMember.Roles.SUPPORT: "Поддержка",
    BusinessMember.Roles.STAFF: "Специалист (legacy staff)",
    BusinessMember.Roles.DOCTOR: "Специалист (прежняя роль)",
}


@dataclass(frozen=True)
class PermissionResult:
    allowed: bool
    scope: str = RolePermission.Scopes.NONE
    reason: str = ""


def normalize_role(role):
    if role == "business_manager":
        return BusinessMember.Roles.MANAGER
    if role == "business_operator":
        return BusinessMember.Roles.OPERATOR
    return role


def get_membership(user, business):
    if not user or not user.is_authenticated or business is None:
        return None
    cache = getattr(user, "_permission_read_memberships", None)
    key = (business._state.db, business.pk)
    if cache is not None and key in cache:
        return cache[key]
    membership = (
        BusinessMember.objects.select_related("business_role", "business", "user")
        .filter(user=user, business=business, is_active=True)
        .first()
    )
    if cache is not None:
        cache[key] = membership
    return membership


def user_is_business_owner(user, business: Business | None) -> bool:
    return bool(user and user.is_authenticated and business is not None and business.owner_id == user.id)


def has_local_demo_access(user, business):
    slug = settings.DEV_FULL_ACCESS_BUSINESS
    if not (slug and business and business.slug == slug and user and user.is_authenticated
            and user.is_active and not user.is_platform_user):
        return False
    member_id = settings.DEV_FULL_ACCESS_MEMBER_ID
    if not member_id and user_is_business_owner(user, business):
        return True
    member = get_membership(user, business)
    return bool(member and (not member_id or member.pk == member_id))


@transaction.atomic
def ensure_owner_memberships_for_user(user):
    if not user or not user.is_authenticated:
        return
    # A profile read must not restore an owner's privileges after a concurrent
    # transfer. Re-evaluate ownership under the transfer's Business row lock.
    owned_businesses = Business.objects.select_for_update().filter(owner=user).order_by("pk")
    for business in owned_businesses:
        membership = (
            BusinessMember.objects.select_related("business_role")
            .filter(business=business, user=user)
            .first()
        )
        if membership is None:
            BusinessMember.objects.create(
                business=business,
                user=user,
                role=BusinessMember.Roles.OWNER,
                is_active=True,
            )
            continue

        update_fields = []
        if membership.role != BusinessMember.Roles.OWNER:
            membership.role = BusinessMember.Roles.OWNER
            update_fields.append("role")
        if not membership.is_active:
            membership.is_active = True
            update_fields.append("is_active")
        if update_fields:
            update_fields.append("updated_at")
            membership.save(update_fields=update_fields)


def role_allows(role, resource, action):
    role = normalize_role(role)
    permissions = ROLE_PRESETS.get(role, {})
    if "*" in permissions:
        return permissions["*"].get(action) or permissions["*"].get(Actions.MANAGE)
    resource_permissions = permissions.get(resource, {})
    return resource_permissions.get(action) or resource_permissions.get(Actions.MANAGE)


def role_permission_allows(business_role: BusinessRole | None, resource, action, *, exact=False):
    if not business_role or not business_role.is_active:
        return None
    rules = getattr(business_role, "_permission_read_rules", None)
    if rules is not None:
        permission = rules.get((resource, action))
        if permission is None and action != Actions.MANAGE and not exact:
            permission = rules.get((resource, Actions.MANAGE))
        if permission is None:
            return None
        allowed, scope = permission
        return scope if allowed else RolePermission.Scopes.NONE
    permission = (
        business_role.permissions.filter(resource=resource, action=action)
        .only("business_role", "is_allowed", "scope")
        .first()
    )
    if not permission and action != Actions.MANAGE and not exact:
        permission = (
            business_role.permissions.filter(resource=resource, action=Actions.MANAGE)
            .only("business_role", "is_allowed", "scope")
            .first()
        )
    if permission is None:
        return None
    if not permission.is_allowed:
        return RolePermission.Scopes.NONE
    return permission.scope


def configured_access_scope(business_role, base_role, resource, action):
    explicit = role_permission_allows(business_role, resource, action)
    if explicit is not None:
        return explicit
    if resource in CLINIC_SETTINGS_RESOURCES:
        if action == Actions.VIEW:
            update = role_permission_allows(business_role, resource, Actions.UPDATE)
            if update and update != RolePermission.Scopes.NONE:
                return update
        return configured_access_scope(business_role, base_role, Resources.SETTINGS, action)
    return role_allows(base_role, resource, action)


def employee_scope(member, resource, action):
    if member is None:
        return RolePermission.Scopes.NONE
    if resource == Resources.CASH_ACCOUNTING_REPORTS and position_for(member) != "accountant":
        return RolePermission.Scopes.NONE
    return member.crm_access.get(resource, {}).get(action, RolePermission.Scopes.NONE)


def _can_detail(user, business, resource, action, obj, parents):
    bypass = user_is_business_owner(user, business) or has_local_demo_access(user, business)
    if not bypass:
        member = get_membership(user, business)
        if employee_scope(member, resource, action) == RolePermission.Scopes.NONE:
            return PermissionResult(False)
    if action == Actions.EDIT_NOTES and not can(user, business, resource, Actions.VIEW_NOTES).allowed:
        return PermissionResult(False)
    for parent in parents:
        result = can(user, business, resource, parent, obj=obj)
        if result.allowed:
            return result
    return PermissionResult(False)


def can(user, business: Business | None, resource: str, action: str, obj=None) -> PermissionResult:
    if resource in CLINICAL_ACTIONS:
        # A list-level grant is never an authorization for a particular patient
        # or document. Their services enforce the appointment and authorship.
        from apps.medical.role_access import assert_medical_role_permission
        if obj is not None:
            return PermissionResult(False, reason="Use the clinical object policy.")
        try:
            grant = assert_medical_role_permission(user, business, resource, action)
        except (PermissionDenied, ModuleDisabled):
            return PermissionResult(False, reason="Clinical action unavailable.")
        return PermissionResult(True, grant.scope)
    if platform_admin_has_global_access(user):
        return PermissionResult(True, RolePermission.Scopes.BUSINESS)
    if not user_can_access_business(user, business):
        return PermissionResult(False, reason="No access to this business.")

    if is_platform_admin(user):
        return PermissionResult(True, RolePermission.Scopes.BUSINESS)

    if obj is not None and _object_business_id(obj) not in (None, business.pk):
        return PermissionResult(False, reason="Object belongs to a different business.")

    parents = DENTAL_DETAIL_PARENTS.get((resource, action))
    if parents:
        return _can_detail(user, business, resource, action, obj, parents)

    if action in PERMISSION_CATALOG.get(resource, ()) and has_local_demo_access(user, business):
        if obj is not None and _object_business_id(obj) not in (None, business.pk):
            return PermissionResult(False, reason="Object belongs to a different business.")
        return PermissionResult(True, RolePermission.Scopes.BUSINESS)

    scoped_appointment = (resource == Resources.APPOINTMENTS
                          and getattr(getattr(obj, "_meta", None), "label_lower", "") == "scheduling.appointment"
                          and _uses_appointment_branches(user, business))
    if obj is not None and (action != Actions.VIEW or scoped_appointment):
        from apps.branches.access import branch_write_allowed
        if not branch_write_allowed(user, business, obj):
            return PermissionResult(False, reason="This branch is outside your permitted scope.")

    if user_is_business_owner(user, business):
        return PermissionResult(True, RolePermission.Scopes.BUSINESS)

    membership = get_membership(user, business)
    if membership is None:
        return PermissionResult(False, reason="No active membership.")

    scope = employee_scope(membership, resource, action)
    if not scope or scope == RolePermission.Scopes.NONE:
        return PermissionResult(False, reason="Permission denied.")

    result = PermissionResult(True, scope)
    if obj is not None and scope in {RolePermission.Scopes.OWN, RolePermission.Scopes.TEAM}:
        if not _object_matches_scope(obj, user, business, scope, action):
            return PermissionResult(False, scope=scope, reason="Object is outside your permitted scope.")
    return result


def assert_can(user, business: Business | None, resource: str, action: str, obj=None):
    result = can(user, business, resource, action, obj=obj)
    if not result.allowed:
        raise PermissionDenied(result.reason or "Permission denied.")
    return result


def user_scope_for(user, business: Business | None, resource: str, action: str):
    return can(user, business, resource, action).scope


def can_view_sensitive_field(user, business: Business | None, resource: str, field: str) -> bool:
    if business and resource == Resources.CLIENTS and field == "notes":
        if business.business_type == "dentistry":
            return can(user, business, resource, Actions.VIEW_NOTES).allowed
        if not (user_is_business_owner(user, business) or has_local_demo_access(user, business)
                or platform_admin_has_global_access(user) or is_platform_admin(user)):
            return employee_scope(get_membership(user, business), resource, Actions.VIEW_NOTES) == "business"
        return True
    if platform_admin_has_global_access(user) or is_platform_admin(user):
        return True
    if user_is_business_owner(user, business) or has_local_demo_access(user, business):
        return True
    membership = get_membership(user, business)
    if membership is None:
        return False
    if employee_scope(membership, "sensitive_fields", "view_all") == RolePermission.Scopes.BUSINESS:
        return True
    if field in {"amount", "revenue", "margin", "payment_status", "discount"}:
        return can(user, business, Resources.BILLING, Actions.VIEW).allowed
    if field in {"internal_notes", "notes", "lost_reason"}:
        return employee_scope(membership, "sensitive_fields", "view_internal") == RolePermission.Scopes.BUSINESS
    return False


def can_edit_client_notes(user, business) -> bool:
    if business.business_type == "dentistry":
        return can(user, business, Resources.CLIENTS, Actions.EDIT_NOTES).allowed
    return can_view_sensitive_field(user, business, Resources.CLIENTS, "notes") and (
        user_is_business_owner(user, business) or has_local_demo_access(user, business)
        or platform_admin_has_global_access(user) or is_platform_admin(user)
        or employee_scope(get_membership(user, business), Resources.CLIENTS, Actions.EDIT_NOTES) == "business"
    )


def scope_queryset(queryset, user, business: Business | None, resource: str, action: str = Actions.VIEW):
    result = can(user, business, resource, action)
    if not result.allowed:
        return queryset.none()
    if (resource == Resources.APPOINTMENTS and queryset.model._meta.label_lower == "scheduling.appointment"
            and _uses_appointment_branches(user, business)):
        from apps.branches.access import accessible_branches

        queryset = queryset.filter(Q(branch__isnull=True) | Q(branch__in=accessible_branches(user, business)))
    if _is_business_shared_configuration_queryset(queryset):
        return queryset
    if result.scope == RolePermission.Scopes.BUSINESS:
        return queryset
    if result.scope == RolePermission.Scopes.TEAM:
        team_user_ids = _team_user_ids_for(user, business)
        if not team_user_ids:
            team_user_ids = [user.id]
        return _filter_queryset_by_users(
            queryset,
            team_user_ids,
            business=business,
            include_business_wide_notifications=False,
        )
    if result.scope == RolePermission.Scopes.OWN:
        if (resource == Resources.CLIENTS and action == Actions.VIEW and business is not None
                and business.business_type == "dentistry" and queryset.model._meta.label_lower == "clients.client"):
            from apps.medical.appointment_access import assigned_client_ids
            return queryset.filter(business=business, pk__in=assigned_client_ids(actor=user, business=business))
        return _filter_queryset_by_users(
            queryset,
            [user.id],
            business=business,
            include_business_wide_notifications=True,
        )
    return queryset


def _uses_appointment_branches(user, business):
    if business is None:
        return False
    if business.business_type == "dentistry":
        return True
    from apps.branches.models import BranchAccess

    return BranchAccess.objects.filter(member__business=business, member__user=user, member__is_active=True).exists()


def _is_business_shared_configuration_queryset(queryset):
    return queryset.model.__name__ in {"Pipeline", "PipelineStage", "StageTransition", "Branch"}


def _object_matches_scope(obj, user, business: Business | None, scope: str, action: str) -> bool:
    if obj.__class__.__name__ in {"BotMessage", "Message"}:
        return _object_matches_scope(obj.conversation, user, business, scope, action)
    if obj.__class__.__name__ in {"Pipeline", "PipelineStage", "StageTransition", "Branch"}:
        return True

    object_business_id = _object_business_id(obj)
    if object_business_id is not None and business is not None and object_business_id != business.id:
        return False

    if (action == Actions.VIEW and scope == RolePermission.Scopes.OWN and business is not None
            and business.business_type == "dentistry" and obj._meta.label_lower == "clients.client"):
        from apps.medical.appointment_access import assigned_client_ids
        return obj.pk is not None and type(obj).objects.filter(
            pk=obj.pk, business=business, pk__in=assigned_client_ids(actor=user, business=business)).exists()

    if obj.__class__.__name__ == "Task":
        user_ids = {user.id} if scope == RolePermission.Scopes.OWN else set(_team_user_ids_for(user, business))
        if action == Actions.VIEW:
            return (obj.assignee_id in user_ids or obj.created_by_id in user_ids
                    or (bool(obj.pk) and obj.watchers.filter(id__in=user_ids).exists()))
        if action == Actions.CREATE:
            return obj.assignee_id in user_ids
        # Authorship/watchers do not grant mutation rights after reassignment.
        return obj.assignee_id in user_ids or (obj.assignee_id is None and (obj.created_by_id in user_ids or obj.created_by_id is None))

    model_fields = {field.name for field in obj._meta.get_fields()}
    object_user_ids = {
        getattr(obj, f"{field}_id", None)
        for field in OWNERSHIP_FIELDS
        if field in model_fields
        and not (obj.__class__.__name__ == "Appointment" and field == "responsible_user")
    }
    appointment_linked_user_id = _appointment_linked_user_id(obj, business)
    if appointment_linked_user_id is not None:
        object_user_ids.add(appointment_linked_user_id)
    resource_linked_user_id = _resource_linked_user_id(obj, business)
    if resource_linked_user_id is not None:
        object_user_ids.add(resource_linked_user_id)
    object_user_ids.discard(None)

    if (
        obj.__class__.__name__ == "Appointment"
        and scope in {RolePermission.Scopes.OWN, RolePermission.Scopes.TEAM}
        and not object_user_ids
    ):
        return False
    if not object_user_ids and action == Actions.UPDATE:
        return True

    if scope == RolePermission.Scopes.OWN:
        if action == Actions.VIEW and "recipient" in model_fields and getattr(obj, "recipient_id", None) is None:
            return True
        return user.id in object_user_ids
    if scope == RolePermission.Scopes.TEAM:
        return bool(object_user_ids.intersection(_team_user_ids_for(user, business)))
    return False


def _object_business_id(obj):
    if hasattr(obj, "business_id"):
        return obj.business_id
    for relation_name in ("conversation", "bot", "rule"):
        related = getattr(obj, relation_name, None)
        if related is not None and hasattr(related, "business_id"):
            return related.business_id
    return None


def _appointment_linked_user_id(obj, business: Business | None):
    if obj.__class__.__name__ != "Appointment" or business is None:
        return None
    resource = getattr(obj, "resource", None)
    if (
        resource is None
        or resource.business_id != business.id
        or resource.linked_user_id is None
    ):
        return None
    if resource.linked_user_id == business.owner_id:
        return resource.linked_user_id
    if business.members.filter(user_id=resource.linked_user_id, is_active=True).exists():
        return resource.linked_user_id
    return None


def _resource_linked_user_id(obj, business: Business | None):
    if business is None:
        return None
    if obj.__class__.__name__ == "Resource":
        resource = obj
    elif obj.__class__.__name__ == "WorkingHours":
        resource = getattr(obj, "resource", None)
    else:
        return None
    if (
        resource is None
        or resource.business_id != business.id
        or resource.linked_user_id is None
    ):
        return None
    if resource.linked_user_id == business.owner_id:
        return resource.linked_user_id
    if business.members.filter(user_id=resource.linked_user_id, is_active=True).exists():
        return resource.linked_user_id
    return None


def _team_user_ids_for(user, business: Business | None):
    if not user or not user.is_authenticated or business is None:
        return []
    membership = get_membership(user, business)
    if membership is None:
        return [user.id]
    team_ids = list(membership.team_memberships.filter(team__is_active=True).values_list("team_id", flat=True))
    if not team_ids:
        return [user.id]
    return list(
        BusinessMember.objects.filter(
            business=business,
            is_active=True,
            team_memberships__team_id__in=team_ids,
        )
        .values_list("user_id", flat=True)
        .distinct()
    )


def team_user_ids_for(user, business: Business | None):
    return _team_user_ids_for(user, business)


def _filter_queryset_by_users(
    queryset,
    user_ids,
    *,
    business: Business | None,
    include_business_wide_notifications: bool,
):
    if queryset.model.__name__ in {"BotMessage", "Message"}:
        parent_model = queryset.model._meta.get_field("conversation").related_model
        parents = _filter_queryset_by_users(
            parent_model.objects.filter(business=business), user_ids, business=business,
            include_business_wide_notifications=include_business_wide_notifications,
        )
        return queryset.filter(conversation__in=parents)
    if queryset.model.__name__ == "Task":
        return queryset.filter(Q(assignee_id__in=user_ids) | Q(created_by_id__in=user_ids) | Q(watchers__id__in=user_ids)).distinct()
    model_fields = {field.name for field in queryset.model._meta.get_fields()}
    query = Q()
    for field in OWNERSHIP_FIELDS:
        if queryset.model.__name__ == "Appointment" and field == "responsible_user":
            continue
        if field in model_fields:
            query |= Q(**{f"{field}_id__in": user_ids})
    if queryset.model.__name__ == "Appointment" and business is not None:
        active_link = Q(
            resource__linked_user__business_memberships__business=business,
            resource__linked_user__business_memberships__is_active=True,
        )
        owner_link = Q(resource__linked_user_id=business.owner_id)
        query |= (
            Q(
                resource__business=business,
                resource__linked_user_id__in=user_ids,
            )
            & (active_link | owner_link)
        )
    if queryset.model.__name__ == "Resource" and business is not None:
        query |= Q(business=business, linked_user_id__in=user_ids)
    if queryset.model.__name__ == "WorkingHours" and business is not None:
        query |= Q(resource__business=business, resource__linked_user_id__in=user_ids)
    if "recipient" in model_fields:
        query |= Q(recipient_id__in=user_ids)
        if include_business_wide_notifications:
            query |= Q(recipient__isnull=True)
    if not query:
        return queryset.none()
    return queryset.filter(query).distinct()


def effective_permissions_for(user, business: Business | None):
    if business is None:
        return []
    clinical = []
    if business.business_type == Business.BusinessTypes.DENTISTRY:
        from apps.medical.role_access import effective_clinical_permissions
        clinical = effective_clinical_permissions(user, business)
    if user_is_business_owner(user, business):
        return [
            {"resource": resource, "action": action, "scope": RolePermission.Scopes.BUSINESS}
            for resource, actions in PERMISSION_CATALOG.items()
            for action in actions
        ] + [
            {"resource": resource, "action": action, "scope": RolePermission.Scopes.BUSINESS}
            for resource, action in DENTAL_DETAIL_PARENTS
        ] + clinical
    permissions = clinical
    for resource, actions in PERMISSION_CATALOG.items():
        for action in actions:
            result = can(user, business, resource, action)
            if result.allowed:
                permissions.append({"resource": resource, "action": action, "scope": result.scope})
    for (resource, action) in DENTAL_DETAIL_PARENTS:
        result = can(user, business, resource, action)
        if result.allowed:
            permissions.append({"resource": resource, "action": action, "scope": result.scope})
    return permissions


@transaction.atomic
def ensure_default_roles(business: Business):
    for role, permissions in ROLE_PRESETS.items():
        business_role, created = BusinessRole.objects.get_or_create(
            business=business,
            preset_key=role,
            defaults={
                "name": ROLE_DISPLAY_NAMES.get(role, role.replace("_", " ").title()),
                "description": "Default access preset.",
                "permissions_json": permissions,
                "is_system": True,
                "is_active": True,
            },
        )
        # Initialization must not reset an existing role's intentional restrictions.
        if not created:
            continue
        for resource, actions in permissions.items():
            if resource == "*":
                for catalog_resource in PERMISSION_CATALOG:
                    for action in PERMISSION_CATALOG[catalog_resource]:
                        RolePermission.objects.update_or_create(
                            business_role=business_role,
                            resource=catalog_resource,
                            action=action,
                            defaults={"scope": RolePermission.Scopes.BUSINESS, "is_allowed": True},
                        )
                continue
            for action, scope in actions.items():
                RolePermission.objects.update_or_create(
                    business_role=business_role,
                    resource=resource,
                    action=action,
                    defaults={"scope": scope, "is_allowed": True},
                )
