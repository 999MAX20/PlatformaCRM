import type { BusinessRole, RolePermission } from "../../types";
import type { Translate } from "./settingsUtils";

const scopes = new Set(["none", "own", "team", "business"]);
function scopeValue(value: unknown): RolePermission["scope"] | null {
  return typeof value === "string" && scopes.has(value) ? value as RolePermission["scope"] : null;
}
function presetAction(value: unknown, action: string) {
  if (!value || typeof value !== "object" || Array.isArray(value)) return null;
  const actions = value as Record<string, unknown>;
  return scopeValue(actions[action]) || scopeValue(actions.manage);
}

// Mirrors the existing explicit -> manage -> preset lookup, without claiming
// object-level/capability access. Custom memberships can have a separate base role.
export type RoleAccessRules = Pick<BusinessRole, "is_system" | "is_active" | "preset_key" | "permissions" | "permissions_json">;

export function systemRoleAccess(presets: Record<string, Record<string, unknown>> | undefined, role: string): RoleAccessRules | undefined {
  const permissions = presets?.[role];
  return permissions && { preset_key: role, is_system: true, is_active: true, permissions: [], permissions_json: permissions };
}

export function configuredRoleScope(role: RoleAccessRules, resource: string, action: string, baseRole?: RoleAccessRules): RolePermission["scope"] | null {
  if ((role.is_system && role.preset_key === "owner") || (baseRole?.is_system && baseRole.preset_key === "owner")) return "business";
  const permission = role.permissions.find(item => item.resource === resource && item.action === action)
    || role.permissions.find(item => item.resource === resource && item.action === "manage");
  if (role.is_active && permission) return permission.is_allowed ? permission.scope : "none";
  if (["clinic_schedule", "clinic_services", "clinic_messages"].includes(resource)) return configuredRoleScope(role, "settings", action, baseRole);
  const preset = role.is_system ? role : baseRole?.is_system ? baseRole : undefined;
  return preset ? presetAction(preset.permissions_json["*"], action)
    || presetAction(preset.permissions_json[resource], action) || "none" : null;
}

export function settingsRoleName(role: BusinessRole, t: Translate) {
  if (role.preset_key === "employee-access") return t("settings.redesign.personalAccess");
  return role.is_system && ["owner", "admin", "manager", "operator", "specialist"].includes(role.preset_key)
    ? t(`settings.role.${role.preset_key}`) : role.name;
}

export function isSettingsRole(role: BusinessRole | undefined) {
  return Boolean(role?.is_active && !role.is_system && role.preset_key === "settings-role");
}

export function roleActionLabel(action: string, t: Translate) {
  const key = "settings.redesign.action." + action;
  const label = t(key);
  if (label !== key) return label;
  const detailKey = "settings.dentalAccess.detail." + action;
  const detailLabel = t(detailKey);
  return detailLabel === detailKey ? action : detailLabel;
}
