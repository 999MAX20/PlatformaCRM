import type { Business, CurrentUser, Id } from "../types";

const platformRoles = new Set(["platform_admin", "platform_manager"]);

const managerRoles = new Set(["business_manager", "manager", "marketer", "accountant", "support"]);

const operatorRoles = new Set(["business_operator", "operator"]);

export function canonicalBusinessRole(role: string | null | undefined) {
  if (role === "staff" || role === "doctor") return "specialist";
  return role || "specialist";
}

const resourceModules: Record<string, string> = {
  medical_patients: "medical_records",
  medical_records: "medical_records",
  medical_documents: "medical_records",
  medical_prescriptions: "medical_records",
  medical_files: "medical_records",
  medical_participation: "medical_records",
  cash_accounting_reports: "clients",
  payments: "clients",
  conversations: "inbox",
  leads: "leads",
  clients: "clients",
  appointments: "appointments",
  tasks: "tasks",
  deals: "deals",
  analytics: "analytics",
  ai_assistant: "ai",
  ai_analyst: "ai",
  ai_pipeline: "ai",
  ai_outreach: "ai",
  ai_automation: "ai",
  automations: "automations",
  integrations: "integrations",
};

export const resourceLabels: Record<string, string> = {
  payments: "Client payments",
  clients: "Clients",
  leads: "Leads",
  deals: "Deals",
  appointments: "Calendar and bookings",
  conversations: "Chats",
  tasks: "Tasks",
  analytics: "Analytics",
  settings: "Settings",
  team: "Team and roles",
  billing: "Billing",
  integrations: "Integrations",
  automations: "Automations",
  notifications: "Notifications and outreach",
  ai_assistant: "AI assistant",
  ai_analyst: "AI analyst",
  ai_pipeline: "AI pipeline",
  ai_outreach: "AI outreach",
  ai_automation: "AI automation",
};

export const scopeLabels: Record<string, string> = {
  none: "No access",
  own: "Own items only",
  team: "Own team",
  business: "Whole business",
};

export function hasPermission(
  user: CurrentUser | null,
  businessId: Id | undefined,
  resource: string,
  action = "view",
) {
  if (!user || !businessId) return false;
  if (platformRoles.has(user.role || "")) return true;
  const membership = getActiveMembership(user, businessId);
  if (!membership) return false;
  if (!isBusinessResourceEnabled(user, businessId, resource)) return false;
  if (membership.role === "owner") return true;
  const permissions = user.effective_permissions?.[String(businessId)] || [];
  return permissions.some((permission) => permission.resource === resource && permission.action === action);
}

export function canViewVisitPlans(user: CurrentUser | null, businessId: Id | undefined) {
  return user?.capabilities?.[String(businessId)]?.modules?.visit_plans === true
    && hasPermission(user, businessId, "clients")
    && hasPermission(user, businessId, "appointments");
}

export function canPracticePayment(user: CurrentUser | null, businessId: Id | undefined) {
  return hasPermission(user, businessId, "clients")
    && hasPermission(user, businessId, "payments")
    && hasPermission(user, businessId, "payments", "create");
}

export function canOpenFormy(user: CurrentUser | null, business: Business | undefined | null) {
  if (!business || !user) return false;
  if (business.business_type !== "dentistry") return hasPermission(user, business.id, "ai_assistant", "suggest");
  return !platformRoles.has(user.role || "") && isBusinessResourceEnabled(user, business.id, "ai_assistant")
    && (String(user.id) === String(business.owner) || Boolean(getActiveMembership(user, business.id)));
}

export function patientCardActions(user: CurrentUser | null, businessId: Id | undefined) {
  const workspace = user?.capabilities?.[String(businessId)]?.medical_workspace;
  const records = !!workspace?.record_registry;
  const print = !!workspace?.print_ready;
  const issue = hasPermission(user, businessId, "medical_documents", "issue");
  const visit = hasPermission(user, businessId, "medical_patients", "create")
    && hasPermission(user, businessId, "appointments", "create");
  const team = hasPermission(user, businessId, "medical_participation");
  return { records, print, issue, visit, team, visible: records || print || issue || visit || team };
}

export function canOpenSettings(user: CurrentUser | null, businessId: Id | undefined, medicalSettings = false) {
  return medicalSettings || hasPermission(user, businessId, "settings", "update")
    || hasPermission(user, businessId, "integrations") || canOpenFinanceSettings(user, businessId);
}

export function canViewFinanceAmounts(user: CurrentUser | null, businessId: Id | undefined) {
  return getActiveMembership(user, businessId)?.role === "owner" ||
    getPermissionScope(user, businessId, "sensitive_fields", "view_all") === "business" || hasPermission(user, businessId, "billing");
}

export function canOpenFinanceSettings(user: CurrentUser | null, businessId: Id | undefined) {
  return canViewFinanceAmounts(user, businessId) &&
    ["payments", "clients", "analytics"].every(resource => getPermissionScope(user, businessId, resource) === "business");
}

export function canOpenAIAgents(user: CurrentUser | null, businessId: Id | undefined, dental: boolean) {
  return hasPermission(user, businessId, "ai_automation")
    || (!dental && ["ai_assistant", "ai_analyst"].some(resource => hasPermission(user, businessId, resource)));
}

export function canViewOutreachCampaigns(user: CurrentUser | null, businessId: Id | undefined) {
  return hasPermission(user, businessId, "notifications", "outreach")
    && hasPermission(user, businessId, "notifications") && hasPermission(user, businessId, "clients");
}

export function canOpenOutreach(user: CurrentUser | null, businessId: Id | undefined) {
  return hasPermission(user, businessId, "clinic_messages", "view") || canViewOutreachCampaigns(user, businessId);
}

export function stockSources(user: CurrentUser | null, businessId: Id | undefined) {
  return {
    internal: getPermissionScope(user, businessId, "clinic_services") === "business",
    external: getPermissionScope(user, businessId, "integrations") === "business",
  };
}

export function getPermissionScope(
  user: CurrentUser | null,
  businessId: Id | undefined,
  resource: string,
  action = "view",
) {
  if (!user || !businessId) return "none";
  const membership = getActiveMembership(user, businessId);
  if (!membership) return "none";
  if (!isBusinessResourceEnabled(user, businessId, resource)) return "none";
  if (membership.role === "owner") return "business";
  const permissions = user.effective_permissions?.[String(businessId)] || [];
  return permissions.find((permission) => permission.resource === resource && permission.action === action)?.scope || "none";
}

export function getActiveMembership(user: CurrentUser | null, businessId: Id | undefined) {
  if (!user || !businessId) return null;
  return user.memberships?.find((membership) => String(membership.business) === String(businessId) && membership.is_active) || null;
}

export function getBusinessRole(user: CurrentUser | null, businessId: Id | undefined) {
  return getActiveMembership(user, businessId)?.role || null;
}

export function getRoleSurface(user: CurrentUser | null, businessId?: Id) {
  const membershipRole = getBusinessRole(user, businessId);
  const role = canonicalBusinessRole(membershipRole || user?.role || "");
  if (role === "owner" || role === "admin" || role === "business_owner") return "owner";
  if (operatorRoles.has(role)) return "operator";
  if (managerRoles.has(role)) return "manager";
  return "staff";
}

export const businessRoleLabelKeys: Record<string, string> = {
  owner: "settings.role.owner",
  admin: "settings.role.admin",
  manager: "settings.role.manager",
  operator: "settings.role.operator",
  specialist: "settings.role.specialist",
  marketer: "settings.role.marketer",
  accountant: "settings.role.accountant",
  support: "settings.role.support",
  staff: "settings.role.specialist",
  doctor: "settings.role.specialist",
};

export function isBusinessResourceEnabled(
  user: CurrentUser | null,
  businessId: Id | undefined,
  resource: string,
) {
  if (!user || !businessId) return false;
  const module = resourceModules[resource];
  if (!module) return true;
  const capability = user.capabilities?.[String(businessId)];
  return capability?.modules?.[module] !== false;
}

export function businessRoleLabel(role: string | null | undefined, t: Translate) {
  if (!role) return t("settings.role.specialist");
  return t(businessRoleLabelKeys[role] || "settings.role.specialist");
}

export function forbiddenMessage(resource: string, action = "view") {
  const label = resourceLabels[resource] || resource;
  const actionLabel = action === "view" ? "view" : "perform this action in";
  return `Your role does not have access to ${actionLabel} "${label}". If you need it for work, ask the business owner to change your role or visibility scope in team settings.`;
}

type Translate = (key: string, vars?: Record<string, string | number>) => string;

export function permissionResourceLabel(resource: string, t: Translate) {
  return t(`permissions.resource.${resource}`);
}

export function permissionForbiddenMessage(resource: string, action: string, t: Translate) {
  return t("permissions.forbidden", {
    action: action === "view" ? t("permissions.action.view") : t("permissions.action.manage"),
    resource: permissionResourceLabel(resource, t),
  });
}
