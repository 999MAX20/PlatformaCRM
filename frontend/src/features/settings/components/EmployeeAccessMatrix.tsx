import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { Check, Minus, Pencil, Search, X } from "lucide-react";
import { useEffect, useId, useLayoutEffect, useRef, useState } from "react";
import { createPortal } from "react-dom";
import { teamApi, type AccessCell, type PermissionCatalog } from "../../../api/team";
import type { Branch } from "../../../api/branches";
import { Button } from "../../../components/ui/Button";
import { Input } from "../../../components/ui/Input";
import { PopoverSurface } from "../../../components/ui/Overlay";
import { Select } from "../../../components/ui/Select";
import { ErrorState } from "../../../components/ui/StateViews";
import { cn } from "../../../lib/cn";
import { useI18n } from "../../../lib/i18n";
import { canonicalBusinessRole } from "../../../lib/permissions";
import type { BusinessRole, RolePermission, TeamMember } from "../../../types";
import { configuredRoleScope, isSettingsRole, roleActionLabel, systemRoleAccess, type RoleAccessRules } from "../roleAccess";
import type { LegacyTeamSettingsModel as SettingsModel } from "../useSettingsTeam";
import { SettingsQueryState } from "./SettingsQueryState";
import { SettingsFeedback } from "./SettingsLayout";
import { translatedVisibilityLabel } from "../settingsUtils";

const clinicSettings = ["clinic_schedule", "clinic_services", "clinic_messages"];
const settingsResources = ["settings", ...clinicSettings];
const dentalResources = ["clients", "leads", "appointments", "conversations", "payments", "tasks", ...settingsResources];
type RecordScope = Exclude<RolePermission["scope"], "none">;
export type DentalAccessDraft = Record<string, RolePermission["scope"]>;
const recordScopes: RecordScope[] = ["own", "team", "business"];
const detailActions: Record<string, { action: string; parents: string[] }[]> = {
  appointments: [{ action: "reschedule", parents: ["update"] }, { action: "cancel", parents: ["update"] }],
  payments: [{ action: "refund", parents: ["manage"] }],
  clients: [{ action: "view_notes", parents: ["view"] }, { action: "edit_notes", parents: ["update", "create"] }],
};
const restrictedNoteRoles = new Set(["operator", "support", "specialist", "staff", "doctor"]);

function configuredDetailScope(role: RoleAccessRules, resource: string, action: string) {
  const permission = role.permissions.find(item => item.resource === resource && item.action === action);
  return permission && (!permission.is_allowed || permission.scope === "none") ? "none" : "business";
}

export function dentalAccessRows(resources: PermissionCatalog["resources"]) {
  return dentalResources.flatMap(resource => resources.filter(row => row.resource === resource).map(row => settingsResources.includes(resource) ? { ...row, actions: ["update"] } : row));
}

function matrixActions(resource: string, actions: string[]) {
  return [...actions, ...(detailActions[resource] ?? []).map(({ action }) => action)];
}

export function dentalAccessLabel(resource: string, t: SettingsModel["t"]) {
  return t(resource === "clients" ? "medical.roles.resource.medical_patients" : `settings.dentalAccess.${resource}`);
}

export function dentalAccessChanges(role: RoleAccessRules, base: RoleAccessRules | undefined, draft: DentalAccessDraft): AccessCell[] {
  const changed = Object.entries(draft).flatMap<AccessCell>(([key, pickedScope]) => {
    const [resource, action] = key.split(":");
    const scope = detailActions[resource]?.some(detail => detail.action === action)
      ? configuredDetailScope(role, resource, action) : configuredRoleScope(role, resource, action, base) ?? "none";
    if (pickedScope === scope) return [];
    return [{ resource, action, scope: pickedScope }];
  });
  const generalSettings = changed.find(cell => cell.resource === "settings");
  if (generalSettings) {
    if (generalSettings.scope === "business") {
      changed.push({ resource: "settings", action: "view", scope: "business" });
    }
    for (const resource of clinicSettings) {
      if (changed.some(cell => cell.resource === resource)) continue;
      const scope = configuredRoleScope(role, resource, "update", base);
      changed.push({ resource, action: "update", scope: scope && scope !== "none" ? "business" : "none" });
    }
  }
  return changed;
}

type AccessTarget = {
  role?: RoleAccessRules;
  base?: RoleAccessRules;
  preset: string;
  draft?: DentalAccessDraft;
};

function cellState(target: AccessTarget, resource: string, action: string) {
  if (!target.role) return null;
  const role = target.role;
  const detail = detailActions[resource]?.find(item => item.action === action);
  const initial = detail ? configuredDetailScope(role, resource, action) : configuredRoleScope(role, resource, action, target.base) ?? "none";
  const baseScope = (parent: string) => target.draft?.[resource + ":" + parent] ?? configuredRoleScope(role, resource, parent, target.base) ?? "none";
  const notesAction = action === "view_notes" || action === "edit_notes";
  const applicable = (!detail || detail.parents.some(parent => baseScope(parent) !== "none"))
    && (!notesAction || !restrictedNoteRoles.has(target.preset))
    && (action !== "edit_notes" || (baseScope("view") !== "none"
      && (target.draft?.["clients:view_notes"] ?? configuredDetailScope(role, "clients", "view_notes")) !== "none"));
  const key = resource + ":" + action;
  const scope = target.draft?.[key] ?? initial;
  return {
    key, scope, applicable,
    dirty: scope !== initial,
    checked: applicable && scope !== "none",
    allowScope: (detail || settingsResources.includes(resource) ? "business" : initial === "none" ? "own" : initial) as RecordScope,
    hasRecordScope: !detail && !settingsResources.includes(resource),
  };
}

function matrixScopeLabel(scope: RolePermission["scope"], t: SettingsModel["t"]) {
  if (scope === "own" || scope === "team") return t(`settings.employeeMatrix.scope.${scope}`);
  return translatedVisibilityLabel(scope, t);
}

function matrixActionLabel(resource: string, action: string, t: SettingsModel["t"]) {
  if (settingsResources.includes(resource)) return dentalAccessLabel(resource, t);
  const key = `settings.employeeMatrix.action.${resource}.${action}`;
  const translated = t(key);
  return translated === key ? roleActionLabel(action, t) : translated;
}

export function invitationAccessCells(target: AccessTarget, resources: PermissionCatalog["resources"]): AccessCell[] {
  if (!target.role) return [];
  const cells = dentalAccessRows(resources).flatMap(({ resource, actions }) =>
    matrixActions(resource, actions).map(action => {
      const state = cellState(target, resource, action);
      return { resource, action, scope: state?.checked ? state.scope : "none" } satisfies AccessCell;
    }));
  if (cells.some(cell => cell.resource === "settings" && cell.action === "update" && cell.scope === "business")) {
    cells.push({ resource: "settings", action: "view", scope: "business" });
  }
  return cells;
}

export type InvitationMatrixColumn = AccessTarget & {
  name: string;
  roleName: string;
  branchLabel?: string;
  status: string;
};

function ColumnName({ name, roleName, branchLabel, inactive, onOpen, blocked = false }: {
  name: string;
  roleName: string;
  branchLabel?: string;
  inactive?: string;
  onOpen?: () => void;
  blocked?: boolean;
}) {
  const id = useId();
  const anchor = useRef<HTMLElement | null>(null);
  const summary = useRef<HTMLDivElement>(null);
  const [open, setOpen] = useState(false);

  useLayoutEffect(() => {
    const trigger = anchor.current;
    const panel = summary.current;
    if (!open || !trigger || !panel) return;
    const place = () => {
      const rect = trigger.getBoundingClientRect();
      const { clientWidth, clientHeight } = document.documentElement;
      if (rect.bottom <= 0 || rect.top >= clientHeight || rect.right <= 0 || rect.left >= clientWidth) {
        panel.style.visibility = "hidden";
        return;
      }
      const left = Math.max(8, Math.min(rect.left, clientWidth - panel.offsetWidth - 8));
      const top = rect.bottom + panel.offsetHeight <= clientHeight - 8
        ? rect.bottom : Math.max(8, rect.top - panel.offsetHeight);
      Object.assign(panel.style, { left: `${left}px`, top: `${top}px`, visibility: "visible" });
    };
    const escape = (event: KeyboardEvent) => { if (event.key === "Escape") setOpen(false); };
    place();
    window.addEventListener("scroll", place, true);
    window.addEventListener("resize", place);
    window.addEventListener("keydown", escape);
    return () => {
      window.removeEventListener("scroll", place, true);
      window.removeEventListener("resize", place);
      window.removeEventListener("keydown", escape);
    };
  }, [open]);

  function leave(event: { relatedTarget: EventTarget | null }) {
    const destination = event.relatedTarget;
    if (destination instanceof Node && (anchor.current?.contains(destination) || summary.current?.contains(destination))) return;
    setOpen(false);
  }

  const props = {
    ref: (element: HTMLElement | null) => { anchor.current = element; },
    className: "platforma-focus-ring block min-h-9 min-w-0 truncate rounded-control text-left font-semibold leading-tight max-sm:min-h-11",
    "aria-describedby": open ? id : undefined,
    onPointerEnter: () => setOpen(true),
    onPointerLeave: leave,
    onFocus: () => setOpen(true),
    onBlur: leave,
  };
  return <>
    {onOpen
      ? <button {...props} type="button" aria-disabled={blocked} onClick={() => { if (!blocked) { setOpen(false); onOpen(); } }}
        className={cn(props.className, "hover:underline aria-disabled:no-underline")}>{name}</button>
      : <span {...props} tabIndex={0} className={cn(props.className, "content-center")}>{name}</span>}
    {open && createPortal(<PopoverSurface ref={summary} id={id} role="tooltip" onPointerLeave={leave}
      className="fixed z-[var(--platforma-z-popover)] max-h-48 w-60 max-w-[calc(100%-1rem)] space-y-1 overflow-y-auto break-words p-3 text-left text-sm font-normal"
      style={{ top: 0, left: 0, visibility: "hidden" }}>
      <p aria-hidden="true" className="font-semibold">{name}</p>
      <p>{roleName}</p>
      {branchLabel && <p className="text-platforma-subtle">{branchLabel}</p>}
      {inactive && <p className="text-platforma-subtle">{inactive}</p>}
    </PopoverSurface>, document.body)}
  </>;
}

function PermissionCell({ state, label, disabled, editing, onChange }: {
  state: ReturnType<typeof cellState>;
  label: string;
  disabled: boolean;
  editing: boolean;
  onChange: (scope: RolePermission["scope"]) => void;
}) {
  const { t } = useI18n();
  const caption = t(state?.checked ? "settings.employeeMatrix.allowed" : "settings.employeeMatrix.closed");
  const available = Boolean(state?.applicable);
  const Icon = !available ? Minus : state?.checked ? Check : X;
  const mark = <span aria-hidden="true" className={cn(
    "inline-flex size-6 shrink-0 items-center justify-center rounded-control",
    !available ? "text-platforma-subtle" : state?.checked
      ? "bg-brand-50 text-platforma-success"
      : "text-platforma-subtle",
  )}><Icon size={14} strokeWidth={2.5} /></span>;
  return <td className={cn("border-b border-r border-platforma-border px-2 py-1.5 text-left text-xs last:border-r-0 sm:px-3",
    editing && "bg-brand-50/50", state?.dirty && "bg-brand-50")}>
    {editing && state ? <div className="flex flex-col items-start gap-1">
      <label className="relative inline-flex min-h-11 items-center gap-1.5 rounded-control focus-within:ring-2 focus-within:ring-brand-500">
        <input type="checkbox" checked={state.checked} disabled={disabled || !available}
          aria-label={label} className="absolute inset-0 m-0 size-full opacity-0"
          onChange={event => onChange(event.target.checked ? state.allowScope : "none")} />
        <span aria-hidden="true" className="inline-flex size-6 shrink-0 items-center justify-center">
          {available ? <span className={cn("inline-flex size-4 items-center justify-center rounded-[3px] border",
            state.checked ? "border-brand-700 bg-brand-700 text-white" : "border-platforma-subtle bg-surface-card")}>
            {state.checked && <Check size={12} strokeWidth={3} />}
          </span> : mark}
        </span>
        {available && <span aria-hidden="true">{caption}</span>}
      </label>
      {state.checked && state.hasRecordScope && <Select portal density="compact"
        aria-label={`${label} · ${t("settings.dentalAccess.recordScope")}`} value={state.scope} disabled={disabled}
        onChange={event => onChange(event.target.value as RecordScope)}
        options={recordScopes.map(scope => ({ value: scope, label: matrixScopeLabel(scope, t) }))} />}
    </div> : <div className="flex flex-col items-start gap-0.5">
      <div className="flex items-center gap-1.5">{mark}{available && <span>{caption}</span>}</div>
      {state?.checked && state.hasRecordScope && <span className="pl-7 text-platforma-subtle">{matrixScopeLabel(state.scope, t)}</span>}
    </div>}
  </td>;
}

export function EmployeeAccessMatrix({ model, branches, roleOptions, onOpenMember, onEditingChange, inviteDraft, invitePending, onInviteCellChange }: {
  model: SettingsModel;
  inviteDraft?: InvitationMatrixColumn;
  invitePending: boolean;
  onInviteCellChange: (key: string, scope: RolePermission["scope"]) => void;
  branches: Branch[];
  roleOptions: { value: string | number; label: string }[];
  onOpenMember: (member: TeamMember) => void;
  onEditingChange: (editing: boolean) => void;
}) {
  const { t, members, roles, teamRoles, teamMembers } = model;
  const [search, setSearch] = useState("");
  const [roleFilter, setRoleFilter] = useState("");
  const [branchFilter, setBranchFilter] = useState("");
  const [editor, setEditor] = useState<{ id: TeamMember["id"]; cells: DentalAccessDraft; revision: string }>();
  const scrollRegion = useRef<HTMLDivElement>(null);
  const hasDraft = Boolean(inviteDraft);
  const editorId = editor?.id;
  useEffect(() => {
    if (hasDraft && scrollRegion.current) {
      scrollRegion.current.scrollLeft = scrollRegion.current.scrollWidth;
    }
  }, [hasDraft]);
  useEffect(() => {
    if (editorId !== undefined) {
      scrollRegion.current?.querySelector<HTMLInputElement>('input[type="checkbox"]:enabled')?.focus({ preventScroll: true });
    }
  }, [editorId]);
  const cache = useQueryClient();
  const catalog = useQuery({
    queryKey: ["team-permission-catalog"], queryFn: teamApi.catalog, staleTime: 300_000,
    enabled: model.activeSettingsSection === "team-access",
  });
  const rolesById = new Map(roles.map(role => [String(role.id), role]));
  const presets = new Map(roles.filter(role => role.is_system && role.is_active).map(role => [role.preset_key, role]));
  const staff = members.map(member => {
    const owner = member.role === "owner" || String(member.user.id) === String(model.business?.owner);
    const preset = owner ? "owner" : canonicalBusinessRole(member.role);
    const base = presets.get(owner ? "owner" : member.role) ?? presets.get(preset) ?? systemRoleAccess(catalog.data?.role_presets, preset);
    const assigned = rolesById.get(String(member.business_role));
    const role = owner ? base : assigned?.is_active ? assigned : base;
    const name = member.user.full_name || member.user.email;
    const roleName = assigned && isSettingsRole(assigned) && !owner ? assigned.name : t(`settings.role.${base?.preset_key ?? member.role}`);
    const editing = model.canCustomizeDentalAccess && !owner && member.is_active && editor?.id === member.id;
    const assignment = member.branch_access;
    const branchNames = branches.filter(branch => assignment?.branch_ids.includes(branch.id)).map(branch => branch.name);
    const branchLabel = owner || assignment?.all_branches ? t("settings.company.allBranches")
      : assignment ? branchNames.join(", ") || t("settings.dentalAccess.noBranches") : undefined;
    return { member, name, roleName, owner, editing, branchLabel, target: { role, base, preset: member.role, draft: editing ? editor?.cells : undefined } };
  });
  const columns = staff.filter(({ member, name, owner, editing }) => owner || editing || (
    `${name} ${member.user.email}`.toLocaleLowerCase().includes(search.trim().toLocaleLowerCase())
    && (!roleFilter || (roleFilter.startsWith("custom:") ? roleFilter === `custom:${member.business_role}` : roleFilter === canonicalBusinessRole(member.role)))
    && (!branchFilter || member.branch_access?.all_branches || member.branch_access?.branch_ids.some(id => String(id) === branchFilter))
  )).sort((a, b) => Number(b.owner) - Number(a.owner));
  const activeEditor = staff.find(person => person.editing);
  const selectedRole = activeEditor?.target.role;
  const changes = editor && selectedRole ? dentalAccessChanges(selectedRole, activeEditor.target.base, editor.cells) : [];

  function closeEditor(id: TeamMember["id"]) {
    setEditor(undefined);
    onEditingChange(false);
    window.requestAnimationFrame(() => scrollRegion.current?.querySelector<HTMLButtonElement>(`[data-edit-member="${id}"]`)?.focus());
  }

  const save = useMutation({
    mutationFn: teamApi.updateIndividualAccess,
    onSuccess: async (_, { id }) => {
      await Promise.all(["team-members", "team-roles", "auth-me"].map(key => cache.invalidateQueries({ queryKey: [key] })));
      closeEditor(id);
    },
  });
  const rows = dentalAccessRows(catalog.data?.resources ?? []);
  const groupIds = ["clients", "appointments", "tasks", "conversations", "payments", "leads", "settings"];
  const hasEmployees = staff.some(person => !person.owner);
  const columnCount = columns.length + Number(hasDraft);

  function editMember(member: TeamMember) {
    save.reset();
    setEditor({ id: member.id, revision: member.updated_at, cells: {} });
    onEditingChange(true);
    scrollRegion.current?.scrollTo({ top: 0 });
  }

  function updateCell(key: string, scope: RolePermission["scope"]) {
    setEditor(previous => previous && ({ ...previous, cells: { ...previous.cells, [key]: scope } }));
  }

  return <div className="flex min-h-0 min-w-0 flex-1 flex-col">
    <SettingsQueryState queries={[teamMembers, teamRoles, catalog]} />
    {hasEmployees && <div className="grid shrink-0 grid-cols-2 gap-2 border-b border-platforma-border p-3 sm:px-5 lg:grid-cols-[minmax(0,1.4fr)_minmax(0,1fr)_minmax(0,1fr)]">
      <div className="col-span-2 min-w-0 lg:col-span-1">
        <Input type="search" aria-label={t("settings.redesign.searchEmployees")} placeholder={t("settings.redesign.searchEmployees")}
          leftIcon={<Search size={15} />} value={search} onChange={event => setSearch(event.target.value)} />
      </div>
      <Select aria-label={t("settings.role")} value={roleFilter} onChange={event => setRoleFilter(event.target.value)}
        options={[{ value: "", label: t("settings.company.allRoles") }, ...roleOptions]} />
      <Select aria-label={t("settings.company.branch")} value={branchFilter} onChange={event => setBranchFilter(event.target.value)}
        options={[{ value: "", label: t("settings.company.allBranches") }, ...branches.map(branch => ({ value: branch.id, label: branch.name }))]} />
    </div>}
    {editor && <div className="flex shrink-0 flex-wrap items-center justify-end gap-2 border-b border-platforma-border px-3 py-2 sm:px-5">
      <div className="mr-auto min-w-0">
        {activeEditor && <p className="break-words text-sm font-semibold">{activeEditor.name}</p>}
        {save.error && <ErrorState error={save.error} inFlow />}
      </div>
      <Button variant="secondary" type="button" disabled={save.isPending} onClick={() => { save.reset(); closeEditor(editor.id); }}>{t("common.cancel")}</Button>
      <Button type="button" isLoading={save.isPending} disabled={!changes.length}
        onClick={() => save.mutate({ id: editor.id, updatedAt: editor.revision, cells: changes })}>{t("settings.dentalAccess.savePermissions")}</Button>
    </div>}
    {save.isSuccess && !editor && <div className="shrink-0 px-3 py-2 sm:px-5"><SettingsFeedback saved /></div>}
    {teamRoles.isSuccess && columnCount > 0 && <div ref={scrollRegion} tabIndex={0} role="region" aria-label={t("settings.company.permissionMatrix")}
      data-employee-permission-scroll className="platforma-focus-ring min-h-0 w-full flex-1 overflow-auto rounded-b-card">
      <table aria-label={t("settings.company.permissionMatrix")}
        className="table-fixed border-separate border-spacing-0 border-r border-platforma-border text-left text-sm [--matrix-actions-width:7rem] sm:[--matrix-actions-width:12rem]"
        style={{ width: `calc(var(--matrix-actions-width) + ${columnCount * 224}px + 1px)` }}>
        <thead className="bg-surface-muted">
          <tr>
            <th scope="col" className="sticky left-0 top-0 z-20 w-[var(--matrix-actions-width)] border-b border-r border-platforma-border bg-surface-muted px-2 py-1 align-middle text-xs sm:px-3">
              {t("settings.employeeMatrix.actions")}
            </th>
            {columns.map(({ member, name, roleName, editing, branchLabel, target, owner }) => <th scope="col" key={member.id}
              className={cn("sticky top-0 z-10 border-b border-r border-platforma-border bg-surface-muted px-2 py-1 align-middle last:border-r-0",
                editing && "bg-brand-50")}>
              <div className="flex items-center justify-between gap-1">
                <ColumnName name={name} roleName={roleName} branchLabel={branchLabel}
                  inactive={member.is_active ? undefined : t("settings.inactive")}
                  blocked={Boolean(editor || inviteDraft)} onOpen={() => onOpenMember(member)} />
                {model.canCustomizeDentalAccess && !owner && member.is_active && target.role && <button type="button"
                  data-edit-member={member.id} aria-label={`${t("settings.employeeMatrix.edit")} · ${name}`}
                  title={t("settings.employeeMatrix.edit")} aria-pressed={editing}
                  onClick={() => editMember(member)} disabled={Boolean(editor || inviteDraft)}
                  className="platforma-focus-ring grid size-9 shrink-0 place-items-center rounded-control text-brand-700 hover:bg-surface-hover disabled:text-platforma-subtle aria-pressed:bg-brand-100 max-sm:size-11">
                  <Pencil size={16} aria-hidden="true" />
                </button>}
              </div>
            </th>)}
            {inviteDraft && <th scope="col" className="sticky top-0 z-10 border-b border-platforma-border bg-brand-50 px-2 py-1 align-middle">
              <ColumnName name={inviteDraft.name} roleName={inviteDraft.roleName} branchLabel={inviteDraft.branchLabel} />
              <p className="inline-flex rounded-control bg-brand-100 px-1.5 py-0.5 text-xs font-semibold text-brand-700">{inviteDraft.status}</p>
            </th>}
          </tr>
        </thead>
        {groupIds.map(group => {
          const groupRows = rows.filter(row => group === "settings" ? settingsResources.includes(row.resource) : row.resource === group);
          if (!groupRows.length) return null;
          const actions = groupRows.flatMap(({ resource, actions }) => matrixActions(resource, actions).map(action => ({ resource, action })));
          const label = dentalAccessLabel(group, t);
          return <tbody key={group}>
            <tr>
              <th scope="row" className="sticky left-0 z-[5] border-b border-r border-platforma-border bg-surface-muted px-2 py-2 text-left text-xs font-semibold sm:px-3">
                {label}
              </th>
              {columns.map(({ member, target }) => <td key={member.id}
                className="border-b border-r border-platforma-border bg-surface-muted px-2 text-center text-xs font-semibold last:border-r-0">
                {member.is_active && target.role
                  ? t("settings.employeeMatrix.allowedCount", {
                    allowed: actions.filter(({ resource, action }) => cellState(target, resource, action)?.checked).length,
                    total: actions.length,
                  })
                  : "—"}
              </td>)}
              {inviteDraft && <td className="border-b border-platforma-border bg-brand-50 px-2 text-center text-xs font-semibold">
                {inviteDraft.role ? t("settings.employeeMatrix.allowedCount", {
                  allowed: actions.filter(({ resource, action }) => cellState(inviteDraft, resource, action)?.checked).length,
                  total: actions.length,
                }) : "—"}
              </td>}
            </tr>
            {actions.map(({ resource, action }) => {
              const key = resource + ":" + action;
              const actionLabel = matrixActionLabel(resource, action, t);
              return <tr key={key}>
                <th scope="row" className="sticky left-0 z-[5] border-b border-r border-platforma-border bg-surface-card px-2 py-1.5 text-xs font-medium sm:px-3">
                  {actionLabel}
                </th>
                {columns.map(({ member, name, editing, target }) => <PermissionCell key={member.id}
                  state={member.is_active ? cellState(target, resource, action) : null} label={`${name} · ${label} · ${actionLabel}`}
                  editing={editing} disabled={save.isPending} onChange={scope => updateCell(key, scope)} />)}
                {inviteDraft && <PermissionCell state={cellState(inviteDraft, resource, action)}
                  label={`${inviteDraft.name} · ${label} · ${actionLabel}`} editing
                  disabled={invitePending}
                  onChange={scope => onInviteCellChange(key, scope)} />}
              </tr>;
            })}
          </tbody>;
        })}
      </table>
    </div>}
    {teamMembers.isSuccess && columnCount === 0 && <p className="px-3 py-5 text-sm text-platforma-subtle sm:px-5">
        {t("settings.redesign.noMatches")}
    </p>}
    {hasEmployees &&
      <p className="shrink-0 border-t border-platforma-border px-3 py-2 text-xs text-platforma-subtle sm:px-5">{t("settings.employeeMatrix.documents")} · {t("settings.employeeMatrix.clinicalAccess")}</p>
    }
    {(activeEditor || inviteDraft) && <p className="shrink-0 border-t border-platforma-border px-3 py-2 text-xs text-platforma-subtle sm:px-5">{t("settings.dentalAccess.scopeHelp")}</p>}
  </div>;
}
