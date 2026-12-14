import type { PermissionCatalog } from "../../../api/team";

type Row = { resource: string; action: string };
type Group = { id: string; actions: Row[] };

function rows(resource: string, ...actions: string[]): Row[] {
  return actions.map(action => ({ resource, action }));
}

const groups: Group[] = [
  { id: "appointments", actions: rows("appointments", "view", "create", "update", "reschedule", "cancel", "delete") },
  { id: "clients", actions: rows("clients", "view", "create", "update", "view_notes", "edit_notes", "delete") },
  { id: "payments", actions: [...rows("payments", "view", "create", "manage", "refund", "post_expense"), ...rows("sensitive_fields", "view_all")] },
  { id: "leads", actions: rows("leads", "view", "update", "create", "assign", "auto_assign", "delete") },
  { id: "conversations", actions: rows("conversations", "view", "create", "update", "manage", "assign", "auto_assign") },
  { id: "tasks", actions: rows("tasks", "view", "create", "update", "assign", "auto_assign", "delete") },
  { id: "analytics", actions: rows("analytics", "view", "team_performance") },
  { id: "clinic", actions: [
    ...rows("clinic_schedule", "view", "update"), ...rows("clinic_services", "view", "update"),
    ...rows("clinic_messages", "view", "update"), ...rows("settings", "view", "update"), ...rows("team", "view", "manage"),
  ] },
  { id: "campaigns", actions: [
    ...rows("notifications", "view", "outreach", "manage"),
  ] },
  { id: "operations", actions: [
    ...rows("operations", "view_support_cases", "restore_archive", "work_queue_unassigned"),
    ...rows("audit_logs", "view"), ...rows("integrations", "view", "manage"), ...rows("billing", "view", "manage"),
  ] },
  { id: "notices", actions: rows("notifications", "update", "announcements",
    "receive_sales", "receive_operations", "receive_technical", "receive_management", "receive_tasks", "receive_handoff", "receive_outreach") },
];

export function dentalPermissionGroups(catalog: PermissionCatalog, enabled: (resource: string) => boolean) {
  const available = new Map(catalog.resources.map(({ resource, actions }) => [resource, new Set(actions)]));
  const clinical = new Map<string, Group>();
  for (const { resource, action } of catalog.dental_actions || []) {
    if (!enabled(resource)) continue;
    const group = clinical.get(resource) ?? { id: resource, actions: [] };
    group.actions.push({ resource, action });
    clinical.set(resource, group);
  }
  const reachable = ({ resource, action }: Row) => enabled(resource) && available.get(resource)?.has(action);
  const regular = groups.map(group => ({
    ...group, actions: group.actions.filter(reachable),
  })).filter(group => group.actions.length);
  const insertAt = regular.findIndex(group => group.id === "payments");
  regular.splice(insertAt === -1 ? regular.length : insertAt, 0, ...clinical.values());
  return regular;
}
