import { ChevronDown } from "lucide-react";
import { useI18n } from "../../../lib/i18n";
import { permissionResourceLabel } from "../../../lib/permissions";
import { Select } from "../../../components/ui/Select";
import type { AccessCell, PermissionCatalog } from "../../../api/team";
import { roleActionLabel } from "../roleAccess";
import { translatedVisibilityLabel } from "../settingsUtils";

export function binaryPermission(resource: string, action: string) {
  return resource.startsWith("clinic_") || ["operations", "sensitive_fields"].includes(resource) || ["outreach", "announcements", "assign", "auto_assign"].includes(action) || action.startsWith("receive_")
    || (resource === "settings" && action === "update")
    || ["cancel", "reschedule", "refund", "view_notes", "edit_notes"].includes(action);
}

export function IndividualPermissions({ catalog, cells, onChange }: {
  catalog: PermissionCatalog;
  cells: AccessCell[];
  onChange: (cell: AccessCell) => void;
}) {
  const { t } = useI18n();
  return <fieldset className="min-w-0 space-y-2">
    <legend className="mb-2 text-base font-semibold">{t("settings.direct.permissions")}</legend>
    {catalog.resources.map(({ resource, actions }) => {
      const label = permissionResourceLabel(resource, t);
      const allowed = cells.filter(cell => cell.resource === resource && cell.scope !== "none").length;
      return <details key={resource} className="group rounded-control border border-platforma-border">
        <summary className="platforma-focus-ring flex min-h-11 cursor-pointer list-none items-center justify-between gap-3 rounded-control px-3 text-sm font-semibold">
          {label}
          <span className="flex shrink-0 items-center gap-2 text-xs font-normal text-platforma-subtle">
            {allowed} / {actions.length}
            <ChevronDown size={16} aria-hidden="true" className="group-open:rotate-180" />
          </span>
        </summary>
        <div className="space-y-2 border-t border-platforma-border p-3">
          {actions.map(action => {
            const scope = cells.find(cell => cell.resource === resource && cell.action === action)?.scope || "none";
            const binary = binaryPermission(resource, action);
            const options = catalog.scopes.filter(item => !binary || ["none", "business"].includes(item.value) || item.value === scope);
            const actionLabel = roleActionLabel(action, t);
            return <Select key={action} label={actionLabel} aria-label={`${label} · ${actionLabel}`} value={scope}
              options={options.map(item => ({ value: item.value, label: binary && item.value === "business"
                ? t("settings.direct.allowed") : translatedVisibilityLabel(item.value, t) }))}
              onChange={event => onChange({ resource, action, scope: event.target.value as AccessCell["scope"] })} />;
          })}
        </div>
      </details>;
    })}
  </fieldset>;
}

export function IndividualAccessSummary({ cells }: { cells: AccessCell[] }) {
  const { t } = useI18n();
  const allowed = cells.filter(cell => cell.scope !== "none");
  if (!allowed.length) return <p className="text-sm text-platforma-subtle">{t("settings.direct.noAccess")}</p>;
  return <ul className="space-y-1.5 text-sm text-platforma-subtle">
    {allowed.map(({ resource, action, scope }) => <li key={`${resource}:${action}`}>
      <span className="font-medium text-platforma-text">{permissionResourceLabel(resource, t)} · {roleActionLabel(action, t)}</span>
      {" · "}{binaryPermission(resource, action) && scope === "business" ? t("settings.direct.allowed") : translatedVisibilityLabel(scope, t)}
    </li>)}
  </ul>;
}
