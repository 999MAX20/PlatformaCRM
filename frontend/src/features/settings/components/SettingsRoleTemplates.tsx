import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { Plus } from "lucide-react";
import { useState } from "react";
import { teamApi, type AccessCell } from "../../../api/team";
import { Button } from "../../../components/ui/Button";
import { Input } from "../../../components/ui/Input";
import { Dialog } from "../../../components/ui/Overlay";
import { Select } from "../../../components/ui/Select";
import { permissionResourceLabel } from "../../../lib/permissions";
import type { BusinessRole, RolePermission } from "../../../types";
import { configuredRoleScope, isSettingsRole, roleActionLabel, settingsRoleName } from "../roleAccess";
import { translatedVisibilityLabel } from "../settingsUtils";
import type { LegacyTeamSettingsModel as SettingsModel } from "../useSettingsTeam";
import { SettingsFeedback } from "./SettingsLayout";
import { SettingsQueryState } from "./SettingsQueryState";

const detailParents: Record<string, Record<string, string[]>> = {
  appointments: { reschedule: ["update"], cancel: ["update"] }, payments: { refund: ["manage"] },
  clients: { view_notes: ["view"], edit_notes: ["update", "create"] },
};

const notesRestrictedRoles = new Set(["operator", "support", "specialist", "staff", "doctor"]);
function notesRestricted(role: BusinessRole | undefined, action: string) {
  return Boolean(role?.is_system && notesRestrictedRoles.has(role.preset_key) && ["view_notes", "edit_notes"].includes(action));
}

function actionScope(role: BusinessRole | undefined, resource: string, action: string) {
  if (!role || notesRestricted(role, action)) return "none";
  const parents = detailParents[resource]?.[action];
  if (!parents) return configuredRoleScope(role, resource, action) ?? "none";
  const rule = role.permissions.find(item => item.resource === resource && item.action === action);
  return rule ? rule.is_allowed ? rule.scope : "none"
    : parents.some(parent => configuredRoleScope(role, resource, parent) !== "none") ? "business" : "none";
}

export function SettingsRoleTemplates({ model }: { model: SettingsModel }) {
  const { business, roles, teamRoles, t } = model;
  const [editor, setEditor] = useState<"new" | BusinessRole | null>(null);
  const [name, setName] = useState("");
  const [draft, setDraft] = useState<Record<string, AccessCell>>({});
  const [removing, setRemoving] = useState(false);
  const [replacement, setReplacement] = useState("");
  const [expanded, setExpanded] = useState(new Set(["appointments", "clients"]));
  const cache = useQueryClient();
  const catalog = useQuery({ queryKey: ["team-permission-catalog"], queryFn: teamApi.catalog, staleTime: 300_000 });
  const current = typeof editor === "object" && editor ? editor : undefined;
  const usage = useQuery({
    queryKey: ["settings-role-usage", business?.id, current?.id],
    queryFn: () => teamApi.settingsRoleUsage(current!.id),
    enabled: removing && Boolean(current),
    staleTime: 0,
  });
  const replacementRequired = Boolean(usage.data && (usage.data.members.length || usage.data.invitations.length));
  const assignable = roles.filter(role => isSettingsRole(role) || (role.is_active && role.is_system &&
    model.editableTeamRoleOptions.some(option => option.value === role.preset_key)));
  const businessRoles = roles.filter(isSettingsRole);
  const columns = [...roles.filter(role => role.is_system && role.is_active &&
    (role.preset_key === "owner" || model.editableTeamRoleOptions.some(option => option.value === role.preset_key))), ...businessRoles];
  const groups = (catalog.data?.resources ?? []).filter(group => !group.resource.startsWith("medical_") &&
    (business?.business_type === "dentistry" || !group.resource.startsWith("clinic_"))).map(group => ({
    ...group, actions: [...new Set([...(group.resource.startsWith("clinic_") ? ["update"] : group.actions),
      ...(business?.business_type === "dentistry" ? Object.keys(detailParents[group.resource] ?? {}) : [])])],
  }));
  const save = useMutation({
    mutationFn: async () => current
      ? teamApi.editSettingsRole({ id: current.id, name: current.is_system ? undefined : name.trim(), cells: Object.values(draft) })
      : teamApi.createSettingsRole({ business: business!.id, name: name.trim(), cells: Object.values(draft) }),
    onSuccess: closeAndRefresh,
  });
  const remove = useMutation({
    mutationFn: () => teamApi.removeSettingsRole({
      id: current!.id, replacement: replacement ? Number(replacement) : undefined,
      members: usage.data!.members.map(item => item.id), invitations: usage.data!.invitations.map(item => item.id),
    }),
    onSuccess: closeAndRefresh,
    onError: () => void usage.refetch(),
  });
  async function closeAndRefresh() {
    setEditor(null);
    await Promise.all(["team-roles", "team-members", "team-invitations", "auth-me"].map(key =>
      cache.invalidateQueries({ queryKey: [key] })));
  }
  function open(role?: BusinessRole) {
    save.reset(); remove.reset();
    setName(role?.name ?? "");
    setDraft({}); setRemoving(false); setReplacement("");
    setEditor(role ?? "new");
  }
  const pending = save.isPending || remove.isPending;
  return <div className="space-y-4">
    <div className="flex flex-wrap items-center justify-between gap-3">
      <p className="text-sm text-platforma-subtle">{t("settings.company.roleScope")}</p>
      <Button type="button" onClick={() => open()}><Plus size={16} />{t("settings.company.createRole")}</Button>
    </div>
    <SettingsQueryState queries={[teamRoles, catalog]} />
    {columns.length > 0 && catalog.isSuccess && !teamRoles.isError && <div tabIndex={0}
      aria-label={t("settings.company.roleTemplates")} className="max-h-[58vh] overflow-auto rounded-control border border-platforma-border">
      <table className="w-full border-separate border-spacing-0 text-left text-sm">
        <thead className="sticky top-0 z-20 bg-surface-muted">
          <tr><th scope="col" className="sticky left-0 min-w-36 bg-surface-muted px-3 py-2">{t("settings.redesign.action")}</th>
            {columns.map(role => <th scope="col" key={role.id} className="min-w-28 px-2 py-2 text-center">
              {role.preset_key !== "owner" ? <button type="button" className="platforma-focus-ring text-brand-700 underline underline-offset-2"
                onClick={() => open(role)}>{settingsRoleName(role, t)}</button> : settingsRoleName(role, t)}</th>)}</tr>
        </thead>
        {groups.map(({ resource, actions }) => <tbody key={resource}>
          <tr className="bg-surface-muted"><th colSpan={columns.length + 1}>
            <button type="button" aria-expanded={expanded.has(resource)} className="platforma-focus-ring sticky left-0 px-3 py-2"
              onClick={() => setExpanded(previous => {
                const next = new Set(previous); if (next.has(resource)) next.delete(resource); else next.add(resource); return next;
              })}>{permissionResourceLabel(resource, t)}</button></th></tr>
          {expanded.has(resource) && actions.map(action => <tr key={action}>
            <th scope="row" className="sticky left-0 z-10 border-b border-platforma-border bg-surface-card px-3 py-2 font-medium">{roleActionLabel(action, t)}</th>
            {columns.map(role => <td key={role.id} className="border-b border-platforma-border px-2 py-2 text-center text-xs text-platforma-subtle">
              {translatedVisibilityLabel(actionScope(role, resource, action), t)}</td>)}
          </tr>)}
        </tbody>)}
      </table>
    </div>}
    <Dialog open={editor !== null} onClose={() => { if (!pending) setEditor(null); }}
      size="lg" title={removing ? t("settings.company.removeRole") : current ? settingsRoleName(current, t) : t("settings.company.createRole")}
      footer={<div className="flex flex-wrap justify-end gap-2">
        {current && isSettingsRole(current) && !removing && <Button type="button" variant="ghost" className="mr-auto" disabled={pending}
          onClick={() => { setRemoving(true); void cache.invalidateQueries({ queryKey: ["settings-role-usage", business?.id, current.id] }); }}>{t("settings.company.removeRole")}</Button>}
        <Button type="button" variant="secondary" disabled={pending} onClick={() => removing ? setRemoving(false) : setEditor(null)}>{t("common.cancel")}</Button>
        {removing ? <Button type="button" variant="danger" isLoading={remove.isPending}
          disabled={!usage.isSuccess || usage.isFetching || (replacementRequired && !replacement)} onClick={() => remove.mutate()}>{t("settings.company.removeRole")}</Button>
          : <Button type="submit" form="settings-role-editor" isLoading={save.isPending} disabled={!name.trim() || !catalog.isSuccess}>{t("common.save")}</Button>}
      </div>}>
      {removing ? <div className="space-y-4">
        <SettingsQueryState queries={[usage]} />
        <SettingsFeedback error={remove.error} />
        {usage.data && <div className="space-y-3">
          {([["settings.redesign.employees", usage.data.members], ["settings.redesign.invitations", usage.data.invitations]] as const)
            .map(([label, items]) => <section key={label} className="rounded-control border border-platforma-border p-3">
              <h3 className="text-sm font-semibold">{t(label)} ({items.length})</h3>
              <ul className="mt-1 space-y-1 text-sm">{items.map(item => <li className="break-all" key={item.id}>{item.name}</li>)}</ul>
            </section>)}
          <p className="text-sm text-platforma-subtle">{t(replacementRequired ? "settings.company.replaceHelp" : "settings.company.removeUnused")}</p>
          {replacementRequired && <Select label={t("settings.company.replacement")} value={replacement}
            options={[{ value: "", label: t("settings.company.chooseRole") },
              ...assignable.filter(role => role.id !== current?.id).map(role => ({ value: String(role.id), label: settingsRoleName(role, t) }))]}
            disabled={pending} onChange={event => setReplacement(event.target.value)} />}
        </div>}
      </div> : <form id="settings-role-editor" className="space-y-3" onSubmit={event => {
        event.preventDefault();
        if (name.trim() && !pending && catalog.isSuccess) save.mutate();
      }}>
        {!current?.is_system && <Input label={t("settings.redesign.name")} value={name} required maxLength={128} disabled={pending}
          onChange={event => setName(event.target.value)} />}
        <SettingsFeedback error={save.error} />
        <div className="divide-y divide-platforma-border rounded-control border border-platforma-border">
          {groups.map(group => <details key={group.resource} className="px-3">
            <summary className="cursor-pointer py-3 text-sm font-semibold">{permissionResourceLabel(group.resource, t)}</summary>
            {group.actions.map(action => {
              const key = group.resource + ":" + action;
              const limited = group.resource.startsWith("clinic_") || (group.resource === "settings" && action === "update") ||
                detailParents[group.resource]?.[action];
              const options: RolePermission["scope"][] = limited ? ["none", "business"] : ["none", "own", "team", "business"];
              return <div className="grid items-center gap-1 border-t border-platforma-border py-2 sm:grid-cols-2" key={key}>
                <span className="text-sm">{roleActionLabel(action, t)}</span>
                <Select value={draft[key]?.scope ?? actionScope(current, group.resource, action)}
                  aria-label={permissionResourceLabel(group.resource, t) + " · " + roleActionLabel(action, t)}
                  options={options.map(scope => ({ value: scope, label: translatedVisibilityLabel(scope, t) }))}
                  disabled={pending || notesRestricted(current, action)} onChange={event => {
                    const scope = event.target.value as RolePermission["scope"];
                    setDraft(previous => ({ ...previous, [key]: { resource: group.resource, action, scope } }));
                  }} />
              </div>;
            })}
          </details>)}
        </div>
      </form>}
    </Dialog>
  </div>;
}
