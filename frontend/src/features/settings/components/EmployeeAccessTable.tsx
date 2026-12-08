import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { useEffect, useRef, useState, type CSSProperties, type FormEvent } from "react";
import { branchesApi } from "../../../api/branches";
import { teamApi, type AccessCell } from "../../../api/team";
import { useActionConfirm } from "../../../components/actions/ActionConfirmProvider";
import { Button } from "../../../components/ui/Button";
import { Select } from "../../../components/ui/Select";
import { ErrorState } from "../../../components/ui/StateViews";
import { useI18n } from "../../../lib/i18n";
import { isBusinessResourceEnabled, permissionResourceLabel } from "../../../lib/permissions";
import { memberPosition, staffPositions } from "../../../lib/staffPosition";
import type { Business, Id, StaffPosition, TeamMember } from "../../../types";
import { useAuth } from "../../auth/AuthProvider";
import { roleActionLabel } from "../roleAccess";
import { binaryPermission } from "./IndividualPermissions";
import { EmployeeInvitationFields, type InvitationFields } from "./EmployeeInvitationFields";
import { SettingsQueryState } from "./SettingsQueryState";
import { dentalPermissionGroups } from "./dentalEmployeePermissions";

const draftColumn = "invitation";
const rowHeader = "sticky left-0 z-10 border-r border-platforma-border text-left font-medium";
const samePermission = (first: AccessCell, second: AccessCell) => first.resource === second.resource && first.action === second.action;
const cellFor = (cells: AccessCell[], resource: string, action: string) =>
  cells.find(cell => cell.resource === resource && cell.action === action);
const personName = (member: TeamMember) => member.user.full_name || member.user.email;

type Draft = { revision: string; baseline: AccessCell[]; changes: AccessCell[] };

export function EmployeeAccessTable({ business, members, canGrant, inviting, closeInvite, openMember, onDraftState }: {
  business: Business;
  members: TeamMember[];
  canGrant: boolean;
  inviting: boolean;
  closeInvite: () => void;
  openMember: (member: Id) => void;
  onDraftState: (state: { dirty: boolean; pending: boolean }) => void;
}) {
  const { t } = useI18n();
  const { user } = useAuth();
  const confirm = useActionConfirm();
  const cache = useQueryClient();
  const [filter, setFilter] = useState<StaffPosition | "all">("all");
  const [mobileColumn, setMobileColumn] = useState("");
  const [drafts, setDrafts] = useState<Record<string, Draft>>({});
  const [invitation, setInvitation] = useState<InvitationFields | null>(null);
  const [inviteCells, setInviteCells] = useState<AccessCell[]>([]);
  const [message, setMessage] = useState("");
  const viewport = useRef<HTMLDivElement>(null);
  const catalog = useQuery({ queryKey: ["team-permission-catalog"], queryFn: teamApi.catalog, staleTime: 300_000 });
  const branches = useQuery({
    queryKey: ["branches", business.id], queryFn: () => branchesApi.listAll({ business: business.id }), enabled: canGrant,
  });
  const memberQueryKey = ["team-members", business.id];
  const allowedBranches = branches.data?.filter(branch => branch.is_active && !branch.archived_at) || [];
  const employees = members.filter(member => String(member.user.id) !== String(business.owner));
  const shown = employees.filter(member => filter === "all" || memberPosition(member) === filter);
  const savedAccess = useMutation({
    mutationFn: ({ id, draft }: { id: Id; draft: Draft }) =>
      teamApi.updateIndividualAccess({ id, updatedAt: draft.revision, cells: draft.changes }),
    onSuccess: async updated => {
      cache.setQueryData<TeamMember[]>(memberQueryKey, current => current?.map(member => member.id === updated.id ? updated : member));
      clearDraft(updated.id);
      setMessage(t("common.saved"));
      await Promise.all([cache.invalidateQueries({ queryKey: memberQueryKey }), cache.invalidateQueries({ queryKey: ["auth-me"] })]);
    },
  });
  const issued = useMutation({
    mutationFn: (fields: InvitationFields) => teamApi.createInvitation({
      business: business.id, full_name: fields.name, email: fields.email, phone: fields.phone, telegram: fields.telegram,
      delivery_channel: fields.delivery, staff_position: fields.position || undefined,
      access_cells: canGrant ? inviteCells : [], branch_access: canGrant ? fields.branches : undefined,
      colleague_access: canGrant ? fields.colleagueAccess : undefined,
    }),
    onSuccess: async () => {
      setInviteCells([]);
      setInvitation(null);
      closeInvite();
      setMessage(t("settings.table.invited"));
      await cache.invalidateQueries({ queryKey: ["team-invitations", business.id] });
    },
  });
  const busy = savedAccess.isPending || issued.isPending;
  const columns = [
    ...(inviting ? [{ id: draftColumn, name: invitation?.name || t("settings.table.invitation"), member: null }] : []),
    ...shown.map(member => ({ id: String(member.id), name: personName(member), member })),
  ];
  const currentMobile = columns.some(column => column.id === mobileColumn) ? mobileColumn : columns[0]?.id;
  const groups = catalog.data ? dentalPermissionGroups(catalog.data, resource =>
    isBusinessResourceEnabled(user, business.id, resource)) : [];
  const inviteForm = invitation || {
    name: "", email: "", phone: "", telegram: "", position: filter === "all" ? "" : filter,
    delivery: "email", branches: { all_branches: false, branch_ids: [] }, colleagueAccess: [],
  } satisfies InvitationFields;
  const canIssue = !canGrant || catalog.isSuccess && branches.isSuccess;
  const dirty = Object.keys(drafts).length > 0 || inviting && Boolean(invitation || inviteCells.length);

  useEffect(() => onDraftState({ dirty, pending: busy }), [busy, dirty, onDraftState]);
  useEffect(() => () => onDraftState({ dirty: false, pending: false }), [onDraftState]);

  useEffect(() => {
    if (inviting) {
      setMobileColumn(draftColumn);
      viewport.current?.scrollTo({ top: 0, left: 0 });
      const nextFrame = requestAnimationFrame(() => viewport.current
        ?.querySelector<HTMLInputElement>('[data-testid="invitation-column-name"]')?.focus({ preventScroll: true }));
      return () => cancelAnimationFrame(nextFrame);
    }
  }, [inviting]);

  function clearDraft(id: Id) {
    setDrafts(current => {
      const next = { ...current };
      delete next[String(id)];
      return next;
    });
  }

  function updateMember(member: TeamMember, cell: AccessCell) {
    setMessage("");
    setDrafts(current => {
      const key = String(member.id);
      const draft = current[key] || { revision: member.updated_at, baseline: member.access_cells || [], changes: [] };
      const changes = draft.changes.filter(item => !samePermission(item, cell));
      if ((cellFor(draft.baseline, cell.resource, cell.action)?.scope || "none") !== cell.scope) changes.push(cell);
      const next = { ...current };
      if (changes.length) next[key] = { ...draft, changes };
      else delete next[key];
      return next;
    });
  }

  function updateInvitation(cell: AccessCell) {
    setInviteCells(current => [...current.filter(item => !samePermission(item, cell)), ...(cell.scope === "none" ? [] : [cell])]);
  }

  function effectiveCells(member: TeamMember | null) {
    if (!member) return inviteCells;
    const draft = drafts[String(member.id)];
    if (!draft) return member.access_cells || [];
    return [...draft.baseline.filter(cell => !draft.changes.some(change => samePermission(change, cell))), ...draft.changes];
  }

  async function cancelInvite() {
    if (issued.isPending) return;
    if ((invitation || inviteCells.length) && !(await confirm({
      title: t("taskWorkspace.discardTitle"), confirmLabel: t("taskWorkspace.discard"),
      cancelLabel: t("taskWorkspace.keepEditing"), tone: "warning",
    })).confirmed) return;
    setInvitation(null);
    setInviteCells([]);
    issued.reset();
    closeInvite();
    requestAnimationFrame(() => document.getElementById("direct-invite-trigger")?.focus());
  }

  function submitInvitation(event: FormEvent<HTMLFormElement>, fields: InvitationFields) {
    event.preventDefault();
    if (busy || !canIssue || !fields.position) return;
    setFilter(fields.position);
    issued.mutate(fields);
  }

  function cellClass(id: string) {
    return id === currentMobile ? "table-cell" : "hidden md:table-cell";
  }

  return <div className="min-w-0 space-y-3">
    <div className="flex flex-wrap items-center justify-between gap-2">
      <div className="flex flex-wrap gap-2" role="group" aria-label={t("settings.table.filter")}>
        {(["all", ...staffPositions] as const).map(value => <Button key={value} type="button"
          variant={filter === value ? "primary" : "secondary"} aria-pressed={filter === value} onClick={() => setFilter(value)}>
          {t(`settings.table.filter.${value}`)}
        </Button>)}
      </div>
    </div>
    <SettingsQueryState queries={canGrant && inviting ? [catalog, branches] : [catalog]} />
    {columns.length === 0 && <p className="rounded-control border border-platforma-border p-4 text-sm text-platforma-subtle">
      {t("settings.table.empty")}
    </p>}
    {columns.length > 1 && <div className="md:hidden"><Select label={t("settings.table.employee")}
      value={currentMobile} options={columns.map(column => ({ value: column.id, label: column.name }))}
      onChange={event => setMobileColumn(event.target.value)} /></div>}
    {message && <p role="status" className="text-sm text-platforma-success">{message}</p>}
    {savedAccess.error && <ErrorState error={savedAccess.error} />}
    {columns.length > 0 && <div ref={viewport} role="region" aria-label={t("settings.direct.permissions")} tabIndex={0}
      className="platforma-focus-ring max-h-[min(70vh,48rem)] overflow-auto rounded-control border border-platforma-border">
      <table style={{ "--employee-table-width": `${15 + shown.length * 10 + (inviting ? 14 : 0)}rem` } as CSSProperties}
        className="w-full table-fixed border-separate border-spacing-0 text-sm md:w-[var(--employee-table-width)]" data-testid="employee-access-table">
        <colgroup>
          <col className="w-[46%] md:w-60" />
          {columns.map(column => <col key={column.id}
            className={`${cellClass(column.id)} w-[54%] ${column.member ? "md:w-40" : "md:w-56"}`} />)}
        </colgroup>
        <thead className="sticky top-0 z-20">
          <tr>
            <th scope="col" className={`${rowHeader} border-b bg-surface-muted`}>
              <span className="sr-only">{t("settings.table.actions")}</span>
            </th>
            {columns.map(column => {
              const { member } = column;
              const draft = drafts[column.id];
              return <th key={column.id} scope="col" className={`${cellClass(column.id)} border-b border-r border-platforma-border
                px-2 text-left last:border-r-0 ${member ? "bg-surface-muted" : "bg-[var(--platforma-brand-soft)]"}`}>
                {member ? <button type="button" id={`employee-access-${member.id}`} disabled={busy || Boolean(draft)}
                  aria-haspopup="dialog" title={column.name}
                  className="platforma-focus-ring block min-h-10 w-full truncate text-left font-semibold text-brand-700 hover:underline disabled:opacity-50"
                  onClick={() => openMember(member.id)}>{column.name}</button>
                  : <p className="break-words py-2 font-semibold">{column.name}</p>}
              </th>;
            })}
          </tr>
        </thead>
        {inviting && <tbody>
          <tr>
            <th scope="row" className={`${rowHeader} border-b bg-surface-card p-3 align-top`}>{t("settings.table.invitationDetails")}</th>
            {columns.map(column => <td key={column.id} className={`${cellClass(column.id)} border-b border-r border-platforma-border p-2 align-top sm:p-3`}>
              {!column.member && <EmployeeInvitationFields value={inviteForm} positions={staffPositions} busy={busy}
                canGrant={canGrant} branches={allowedBranches} employees={members} error={issued.error} onChange={setInvitation} onSubmit={submitInvitation} />}
            </td>)}
          </tr>
        </tbody>}
        {groups.map(({ id: groupId, actions }) => {
          const groupLabel = permissionGroupLabel(groupId, t);
          return <tbody key={groupId}>
            <tr>
              <th scope="rowgroup" className={`${rowHeader} border-y bg-surface-muted px-2.5 py-1.5 font-semibold`}>{groupLabel}</th>
              {columns.map(column => <td key={column.id} className={`${cellClass(column.id)} border-y border-platforma-border bg-surface-muted`} />)}
            </tr>
            {actions.map(({ resource, action }) => <tr key={`${resource}:${action}`} className="group">
              <th scope="row" className={`${rowHeader} border-b bg-surface-card px-2.5 py-1 group-hover:bg-surface-muted`}>
                {actionLabel(resource, action, t)}
                {resource === "sensitive_fields" && <span className="mt-1 block text-xs font-normal text-platforma-subtle">
                  {t("settings.table.protectedHint")}
                </span>}
              </th>
              {columns.map(({ id, member, name }) => {
                const selected = cellFor(effectiveCells(member), resource, action)?.scope || "none";
                const previous = member && cellFor(drafts[id]?.baseline || member.access_cells || [], resource, action)?.scope;
                const allowed = selected !== "none";
                const editable = canGrant && (!member || member.is_active);
                return <td key={id} className={`${cellClass(id)} border-b border-r border-platforma-border text-center last:border-r-0
                  ${allowed ? "bg-[var(--platforma-brand-soft)]" : "group-hover:bg-surface-muted"}`}>
                  <label className="flex min-h-10 items-center justify-center px-1 md:min-h-8">
                    <input type="checkbox" aria-label={`${groupLabel} · ${actionLabel(resource, action, t)} · ${name}`}
                      checked={allowed} disabled={!editable || busy}
                      className="platforma-focus-ring size-4 shrink-0 rounded border-platforma-border accent-brand-700 disabled:opacity-60"
                      onChange={event => {
                        const scope = event.target.checked ? previous && previous !== "none" ? previous
                          : binaryPermission(resource, action) ? "business" : "own" : "none";
                        const cell = { resource, action, scope } as AccessCell;
                        if (member) updateMember(member, cell);
                        else updateInvitation(cell);
                      }} />
                  </label>
                </td>;
              })}
            </tr>)}
          </tbody>;
        })}
        {(inviting || columns.some(column => drafts[column.id])) && <tfoot className="sticky bottom-0 z-20">
          <tr>
            <td className={`${rowHeader} border-t bg-surface-muted`} />
            {columns.map(({ id, member, name }) => {
              const draft = drafts[id];
              return <td key={id} className={`${cellClass(id)} border-t border-r border-platforma-border bg-surface-muted p-1.5`}>
                {member && draft && <div className="flex flex-wrap gap-1">
                  <Button size="sm" type="button" disabled={busy} onClick={() => savedAccess.mutate({ id: member.id, draft })}
                    aria-label={`${t("common.save")} · ${name}`}>{t("common.save")}</Button>
                  <Button size="sm" type="button" variant="secondary" disabled={busy}
                    onClick={() => { clearDraft(member.id); savedAccess.reset(); }}>{t("common.cancel")}</Button>
                </div>}
                {!member && <div className="flex flex-wrap gap-1">
                  <Button size="sm" type="submit" form="employee-invitation-column-form" disabled={!canIssue || busy}
                    isLoading={issued.isPending}>{t("settings.direct.issue")}</Button>
                  <Button size="sm" type="button" variant="secondary" disabled={busy}
                    onClick={() => void cancelInvite()}>{t("common.cancel")}</Button>
                </div>}
              </td>;
            })}
          </tr>
        </tfoot>}
      </table>
    </div>}
  </div>;
}

function actionLabel(resource: string, action: string, t: ReturnType<typeof useI18n>["t"]) {
  const contextual = `settings.table.permission.${resource}.${action}`;
  const contextualLabel = t(contextual);
  if (contextual !== contextualLabel) return contextualLabel;
  const key = `settings.employeeMatrix.action.${resource}.${action}`;
  const label = t(key);
  return label === key ? roleActionLabel(action, t) : label;
}

function resourceLabel(resource: string, t: ReturnType<typeof useI18n>["t"]) {
  const key = resource === "clients" ? "medical.roles.resource.medical_patients" : `settings.dentalAccess.${resource}`;
  const label = t(key);
  return label === key ? permissionResourceLabel(resource, t) : label;
}

function permissionGroupLabel(group: string, t: ReturnType<typeof useI18n>["t"]) {
  const key = `settings.table.group.${group}`;
  const label = t(key);
  return label === key ? resourceLabel(group, t) : label;
}
