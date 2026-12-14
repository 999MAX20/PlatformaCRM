import type { AccessCell, PermissionCatalog } from "../../../api/team";
import type { StaffPosition } from "../../../types";
import type { ColleagueGrant } from "../../../types/identity";

type Position = StaffPosition | "";
type Row = Pick<AccessCell, "resource" | "action">;

const match = (a: Row, b: Row) => a.resource === b.resource && a.action === b.action;
export function positionAllows(catalog: PermissionCatalog | undefined, position: Position, row: Row) {
  if (position === "accountant" && row.resource !== "cash_accounting_reports") return false;
  if (!row.resource.startsWith("medical_") && row.resource !== "cash_accounting_reports") return true;
  return Boolean(position && catalog?.dental_actions?.find(item => match(item, row))?.positions.includes(position));
}

// Visible, editable starting selections for a new invitation only. The server
// receives exactly the checked actions, including the choice to start empty.
const suggestions: Record<StaffPosition, Record<string, string[]>> = {
  administrator: {
    appointments: ["view", "create", "update", "reschedule", "cancel"],
    clients: ["view", "create", "update"], conversations: ["view", "update"],
    medical_patients: ["view", "create", "update", "approve"],
    medical_documents: ["print_ready"],
  },
  doctor: {
    appointments: ["view", "update"], clients: ["view"], medical_patients: ["view"],
    medical_records: ["view", "create", "update"], medical_documents: ["view", "create", "update"],
    medical_prescriptions: ["view", "create", "update"], medical_files: ["view", "create"],
    medical_participation: ["view", "create", "approve"],
  },
  assistant: {
    medical_patients: ["view"], medical_records: ["view", "create", "update"],
    medical_documents: ["create", "update"], medical_prescriptions: ["create", "update"],
    medical_files: ["view", "create"],
  },
  accountant: { cash_accounting_reports: ["view"] },
};

export function maySelectColleagueCharts(position: Position, cells: AccessCell[]) {
  return position === "doctor" && cells.some(cell =>
    cell.resource === "medical_records" && cell.action === "view" && cell.scope !== "none");
}

export function withoutColleagueCharts(grants: ColleagueGrant[]): ColleagueGrant[] {
  return grants.filter(row => row.appointments || row.payments).map(row => ({ ...row, medical_records: false }));
}

export function invitationSelection(position: Position, available: Row[]): AccessCell[] {
  if (!position) return [];
  return available.filter(row => suggestions[position][row.resource]?.includes(row.action))
    .map(({ resource, action }) => ({ resource, action, scope: position === "administrator" || position === "accountant"
      ? "business" : "own" }));
}

const supervisorDocument = (row: Row) => row.resource === "medical_documents"
  && ["view", "create", "update", "approve"].includes(row.action);

export function relatedChanges(cell: AccessCell, selected: AccessCell[], baseline: AccessCell[] = []): AccessCell[] {
  const approvalOff: AccessCell = { resource: "medical_documents", action: "approve", scope: "none" };
  const supervising = (cells: AccessCell[]) => cells.some(row => row.resource === "medical_records"
    && row.action === "supervise" && row.scope === "business");
  const changes: AccessCell[] = [cell];
  if (cell.resource === "medical_records" && cell.action === "supervise") {
    const enabled = cell.scope !== "none";
    if (!enabled) changes.push(approvalOff);
    // A director can broaden only actions already checked. Reverting an unsaved
    // change restores their original scopes, including imported team limits.
    for (const row of selected.filter(supervisorDocument)) {
      if (row.scope === "none" || row.action === "approve") continue;
      const original = baseline.find(item => match(row, item));
      const ordinary = original && original.scope !== "none" ? original.scope : "own";
      const scope = enabled ? "business" : ordinary;
      if (row.scope !== scope) changes.push({ ...row, scope });
    }
  } else if (cell.resource === "medical_documents" && cell.action === "view" && cell.scope === "none") {
    changes.push(approvalOff);
  } else if (supervisorDocument(cell) && cell.scope !== "none" && supervising(selected)) {
    changes[0] = { ...cell, scope: "business" };
    // A previously imported, narrower view is preserved until the director
    // explicitly enables approval for common templates.
    if (cell.action === "approve") {
      const view = selected.find(row => row.resource === "medical_documents" && row.action === "view");
      if (view && view.scope !== "none" && view.scope !== "business") changes.push({ ...view, scope: "business" });
    }
  }
  return changes;
}
