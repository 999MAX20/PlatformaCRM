"""Historical CRM access rules as of migration 0019. Keep this module frozen."""

class Resources:
    CLIENTS = "clients"
    PAYMENTS = "payments"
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
    'operator', 'support', 'specialist',
    'staff', 'doctor',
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
    Resources.PAYMENTS: [Actions.VIEW, Actions.CREATE, Actions.MANAGE],
    Resources.CLIENTS: [Actions.VIEW, Actions.CREATE, Actions.UPDATE, Actions.DELETE],
    Resources.LEADS: [Actions.VIEW, Actions.CREATE, Actions.UPDATE, Actions.DELETE],
    Resources.DEALS: [Actions.VIEW, Actions.CREATE, Actions.UPDATE, Actions.DELETE],
    Resources.APPOINTMENTS: [Actions.VIEW, Actions.CREATE, Actions.UPDATE, Actions.DELETE],
    Resources.CONVERSATIONS: [Actions.VIEW, Actions.CREATE, Actions.UPDATE, Actions.MANAGE],
    Resources.TASKS: [Actions.VIEW, Actions.CREATE, Actions.UPDATE, Actions.DELETE],
    Resources.ANALYTICS: [Actions.VIEW],
    Resources.SETTINGS: [Actions.VIEW, Actions.UPDATE],
    Resources.CLINIC_SCHEDULE: [Actions.VIEW, Actions.UPDATE],
    Resources.CLINIC_SERVICES: [Actions.VIEW, Actions.UPDATE],
    Resources.CLINIC_MESSAGES: [Actions.VIEW, Actions.UPDATE],
    Resources.TEAM: [Actions.VIEW, Actions.MANAGE],
    Resources.BILLING: [Actions.VIEW, Actions.MANAGE],
    Resources.INTEGRATIONS: [Actions.VIEW, Actions.MANAGE],
    Resources.AUTOMATIONS: [Actions.VIEW, Actions.CREATE, Actions.UPDATE, Actions.DELETE, Actions.MANAGE],
    Resources.AUDIT_LOGS: [Actions.VIEW, Actions.MANAGE],
    Resources.NOTIFICATIONS: [Actions.VIEW, Actions.UPDATE, Actions.MANAGE],
    Resources.AI_ASSISTANT: [Actions.VIEW, Actions.SUGGEST, Actions.EXECUTE, Actions.MANAGE],
    Resources.AI_ANALYST: [Actions.VIEW, Actions.SUGGEST, Actions.MANAGE],
    Resources.AI_PIPELINE: [Actions.VIEW, Actions.SUGGEST, Actions.EXECUTE, Actions.APPROVE, Actions.MANAGE],
    Resources.AI_OUTREACH: [Actions.VIEW, Actions.SUGGEST, Actions.EXECUTE, Actions.APPROVE, Actions.MANAGE],
    Resources.AI_AUTOMATION: [Actions.VIEW, Actions.SUGGEST, Actions.EXECUTE, Actions.APPROVE, Actions.MANAGE],
}

CANONICAL_BUSINESS_ROLES = (
    'owner',
    'admin',
    'manager',
    'operator',
    'specialist',
)

SPECIALIST_PERMISSIONS = {
    Resources.CLIENTS: {Actions.VIEW: 'business'},
    Resources.LEADS: {
        Actions.VIEW: 'own',
        Actions.UPDATE: 'own',
    },
    Resources.APPOINTMENTS: {
        Actions.VIEW: 'own',
        Actions.UPDATE: 'own',
    },
    Resources.TASKS: {
        Actions.CREATE: 'own',
        Actions.VIEW: 'own',
        Actions.UPDATE: 'own',
    },
    Resources.NOTIFICATIONS: {
        Actions.VIEW: 'own',
        Actions.UPDATE: 'own',
    },
    Resources.AI_ASSISTANT: {
        Actions.VIEW: 'own',
        Actions.SUGGEST: 'own',
    },
}

# Existing staff/doctor memberships keep their previous read surface until an
# owner explicitly moves them to the canonical specialist profile. This avoids
# silently changing access for already assigned teams.
LEGACY_SPECIALIST_PERMISSIONS = {
    **SPECIALIST_PERMISSIONS,
    Resources.TASKS: {
        Actions.VIEW: 'own',
        Actions.UPDATE: 'own',
    },
    Resources.APPOINTMENTS: {
        Actions.VIEW: 'business',
        Actions.UPDATE: 'own',
    },
}

ROLE_PRESETS = {
    'owner': {
        "*": {Actions.MANAGE: 'business'},
    },
    'admin': {
        "*": {Actions.MANAGE: 'business'},
    },
    'manager': {
        Resources.PAYMENTS: {Actions.VIEW: 'business', Actions.CREATE: 'business'},
        Resources.CLIENTS: {Actions.VIEW: 'business', Actions.CREATE: 'business', Actions.UPDATE: 'business'},
        Resources.LEADS: {Actions.VIEW: 'team', Actions.CREATE: 'business', Actions.UPDATE: 'team'},
        Resources.DEALS: {Actions.VIEW: 'team', Actions.CREATE: 'business', Actions.UPDATE: 'team'},
        Resources.APPOINTMENTS: {Actions.VIEW: 'business', Actions.CREATE: 'business', Actions.UPDATE: 'business'},
        Resources.CONVERSATIONS: {Actions.VIEW: 'business', Actions.CREATE: 'business', Actions.UPDATE: 'business', Actions.MANAGE: 'business'},
        Resources.TASKS: {Actions.VIEW: 'team', Actions.CREATE: 'business', Actions.UPDATE: 'team'},
        Resources.ANALYTICS: {Actions.VIEW: 'business'},
        Resources.NOTIFICATIONS: {Actions.VIEW: 'business', Actions.UPDATE: 'business'},
        Resources.SETTINGS: {Actions.VIEW: 'business'},
        Resources.AI_ASSISTANT: {Actions.VIEW: 'business', Actions.SUGGEST: 'business', Actions.EXECUTE: 'business'},
        Resources.AI_ANALYST: {Actions.VIEW: 'business', Actions.SUGGEST: 'business'},
        Resources.AI_PIPELINE: {Actions.VIEW: 'business', Actions.SUGGEST: 'business', Actions.EXECUTE: 'own'},
    },
    'operator': {
        Resources.CLIENTS: {Actions.VIEW: 'business', Actions.UPDATE: 'own'},
        Resources.LEADS: {Actions.VIEW: 'business', Actions.CREATE: 'business', Actions.UPDATE: 'own'},
        Resources.APPOINTMENTS: {Actions.VIEW: 'business', Actions.CREATE: 'business', Actions.UPDATE: 'business'},
        Resources.CONVERSATIONS: {Actions.VIEW: 'business', Actions.CREATE: 'business', Actions.UPDATE: 'own'},
        Resources.TASKS: {Actions.CREATE: 'own', Actions.VIEW: 'own', Actions.UPDATE: 'own'},
        Resources.NOTIFICATIONS: {Actions.VIEW: 'own', Actions.UPDATE: 'own'},
        Resources.AI_ASSISTANT: {Actions.VIEW: 'own', Actions.SUGGEST: 'own'},
        Resources.AI_PIPELINE: {Actions.VIEW: 'own', Actions.SUGGEST: 'own'},
    },
    'marketer': {
        Resources.CLIENTS: {Actions.VIEW: 'business'},
        Resources.LEADS: {Actions.VIEW: 'business', Actions.CREATE: 'business'},
        Resources.ANALYTICS: {Actions.VIEW: 'business'},
        Resources.AUTOMATIONS: {Actions.VIEW: 'business', Actions.CREATE: 'business', Actions.UPDATE: 'business'},
        Resources.NOTIFICATIONS: {Actions.VIEW: 'business', Actions.UPDATE: 'own', Actions.MANAGE: 'business'},
        Resources.AI_ASSISTANT: {Actions.VIEW: 'business', Actions.SUGGEST: 'business'},
        Resources.AI_ANALYST: {Actions.VIEW: 'business', Actions.SUGGEST: 'business'},
        Resources.AI_OUTREACH: {Actions.VIEW: 'business', Actions.SUGGEST: 'business', Actions.EXECUTE: 'business'},
    },
    'accountant': {
        Resources.CLIENTS: {Actions.VIEW: 'business'},
        Resources.ANALYTICS: {Actions.VIEW: 'business'},
        Resources.BILLING: {Actions.VIEW: 'business'},
        Resources.NOTIFICATIONS: {Actions.VIEW: 'own', Actions.UPDATE: 'own'},
        Resources.AI_ANALYST: {Actions.VIEW: 'business'},
    },
    'support': {
        Resources.CLIENTS: {Actions.VIEW: 'business'},
        Resources.LEADS: {Actions.VIEW: 'business'},
        Resources.DEALS: {Actions.VIEW: 'business'},
        Resources.APPOINTMENTS: {Actions.VIEW: 'business'},
        Resources.CONVERSATIONS: {Actions.VIEW: 'business'},
        Resources.NOTIFICATIONS: {Actions.VIEW: 'own', Actions.UPDATE: 'own'},
        Resources.AI_ASSISTANT: {Actions.VIEW: 'own', Actions.SUGGEST: 'own'},
    },
    'specialist': SPECIALIST_PERMISSIONS,
    'staff': LEGACY_SPECIALIST_PERMISSIONS,
    'doctor': LEGACY_SPECIALIST_PERMISSIONS,
}


def snapshot(business_type, base_role, role, rules):
    """Store the former scope of each operation without retaining template inheritance."""
    recorded_role = base_role
    base_role = {"business_manager": "manager", "business_operator": "operator"}.get(base_role, base_role)
    defaults = ROLE_PRESETS.get(base_role, {})
    if role is None or not role.is_active:
        rules = {}

    def configured(resource, action):
        explicit = rules.get((resource, action), rules.get((resource, "manage")))
        if explicit is not None:
            return explicit
        if resource in CLINIC_SETTINGS_RESOURCES:
            if action == "view":
                update = rules.get((resource, "update"), rules.get((resource, "manage")))
                if update and update != "none":
                    return update
            return configured("settings", action)
        preset = defaults.get("*", defaults.get(resource, {}))
        return preset.get(action) or preset.get("manage")

    resources = set(PERMISSION_CATALOG)
    resources.update(resource for resource, _ in rules if not resource.startswith("medical_"))
    known_actions = set(action for actions in PERMISSION_CATALOG.values() for action in actions)
    known_actions.update(action for _, action in rules)
    grants = {}
    for resource in sorted(resources):
        for action in sorted(known_actions):
            if (resource, action) in DENTAL_DETAIL_PARENTS:
                continue
            scope = configured(resource, action)
            if scope and scope != "none":
                grants.setdefault(resource, {})[action] = scope

    for resource, action in DENTAL_DETAIL_PARENTS:
        if business_type == "dentistry" and rules.get((resource, action)) == "none":
            continue
        # The old role restriction did not normalize compatibility values here.
        if action in {"view_notes", "edit_notes"} and recorded_role in CLIENT_NOTES_RESTRICTED_ROLES:
            continue
        grants.setdefault(resource, {})[action] = "business"

    if recorded_role in {"admin", "manager", "accountant"}:
        grants.setdefault("sensitive_fields", {})["view_all"] = "business"
    if recorded_role not in CLIENT_NOTES_RESTRICTED_ROLES:
        grants.setdefault("sensitive_fields", {})["view_internal"] = "business"
    if recorded_role in {"owner", "admin"}:
        grants.setdefault("operations", {}).update(view_support_cases="business", restore_archive="business")
        grants.setdefault("analytics", {})["team_performance"] = "business"
    elif recorded_role in {"manager", "marketer", "accountant"}:
        grants.setdefault("analytics", {})["team_performance"] = "own"
    if recorded_role in {"owner", "admin", "manager"}:
        grants.setdefault("operations", {})["work_queue_unassigned"] = "business"
    if recorded_role in {"owner", "admin", "marketer"}:
        grants.setdefault("notifications", {})["outreach"] = "business"
    assignees = {
        "leads": {"owner", "admin", "manager", "operator", "specialist", "staff", "doctor"},
        "deals": {"owner", "admin", "manager"},
        "conversations": {"owner", "admin", "manager", "operator", "support", "staff"},
        "tasks": {"owner", "admin", "manager", "operator", "specialist", "staff", "doctor"},
    }
    automatic = {
        "leads": {"manager", "operator", "specialist", "staff"},
        "conversations": {"manager", "operator", "support", "staff"},
        "tasks": {"manager", "operator", "specialist", "staff", "doctor"},
    }
    for resource, roles in assignees.items():
        if recorded_role in roles:
            grants.setdefault(resource, {})["assign"] = "business"
        if recorded_role in automatic.get(resource, set()):
            grants.setdefault(resource, {})["auto_assign"] = "business"

    notification_groups = {
        "announcements": {"admin"},
        "receive_sales": {"admin", "manager", "operator", "support", "staff"},
        "receive_operations": {"admin", "manager", "operator"},
        "receive_technical": {"admin", "manager"},
        "receive_outreach": {"admin", "manager", "marketer"},
        "receive_management": {"owner", "admin"},
        "receive_handoff": {"owner", "admin", "manager"},
        "receive_tasks": {"owner", "admin", "manager", "operator", "specialist", "marketer", "accountant", "support", "staff"},
    }
    for action, roles in notification_groups.items():
        if recorded_role in roles:
            grants.setdefault("notifications", {})[action] = "business"
    return grants
