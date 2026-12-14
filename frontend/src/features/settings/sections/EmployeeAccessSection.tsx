import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { History, Plus } from "lucide-react";
import { useEffect, useState } from "react";
import { Link, useSearchParams } from "react-router";
import { branchesApi } from "../../../api/branches";
import { financePreferencesApi, payrollVisibilityKey } from "../../../api/financePreferences";
import { teamApi, type AccessCell } from "../../../api/team";
import { DraftGuard } from "../../../components/actions/DraftGuard";
import { useActionConfirm } from "../../../components/actions/ActionConfirmProvider";
import { Button } from "../../../components/ui/Button";
import { Input } from "../../../components/ui/Input";
import { Dialog } from "../../../components/ui/Overlay";
import { Select } from "../../../components/ui/Select";
import { ErrorState } from "../../../components/ui/StateViews";
import { useI18n } from "../../../lib/i18n";
import { getPermissionScope } from "../../../lib/permissions";
import { memberPosition, staffPositions } from "../../../lib/staffPosition";
import type { BranchAccessSelection, Business, BusinessInvitation, Id, StaffPosition, TeamMember } from "../../../types";
import type { ColleagueGrant } from "../../../types/identity";
import { ReceptionDutyAction } from "../../medical/ReceptionDutyForm";
import { useAuth } from "../../auth/AuthProvider";
import { IndividualAccessSummary, IndividualPermissions } from "../components/IndividualPermissions";
import { SettingsSection } from "../components/SettingsLayout";
import { SettingsQueryState } from "../components/SettingsQueryState";
import { TeamAccessControl } from "../components/TeamAccessControl";
import { BranchAccessFields } from "../components/TeamBranchAccess";
import { EmployeeAccessTable } from "../components/EmployeeAccessTable";
import { maySelectColleagueCharts, withoutColleagueCharts } from "../components/dentalAccessDraft";
import { ColleagueGrantFields } from "../components/ColleagueGrantFields";
import type { SettingsModel } from "../useSettingsModel";

const section = "team-access";

export function EmployeeAccessSection({ model }: { model: SettingsModel }) {
  const { business, activeSettingsSection } = model;
  if (!business || activeSettingsSection !== section) return null;
  return <EmployeeList key={business.id} model={model} business={business} />;
}

function EmployeeList({ model, business }: { model: SettingsModel; business: Business }) {
  const { t, locale, canManageTeam, canGrantEmployeeAccess: isOwner } = model;
  const cache = useQueryClient();
  const confirm = useActionConfirm();
  const [memberId, setMemberId] = useState<Id | null>(null);
  const [historyOpen, setHistoryOpen] = useState(false);
  const [tableDraft, setTableDraft] = useState({ dirty: false, pending: false });
  const [dutyDraft, setDutyDraft] = useState({ dirty: false, pending: false });
  const { setEmployeeDraftState } = model;
  useEffect(() => {
    setEmployeeDraftState({ dirty: tableDraft.dirty || dutyDraft.dirty, pending: tableDraft.pending || dutyDraft.pending });
  }, [tableDraft, dutyDraft, setEmployeeDraftState]);
  useEffect(() => () => setEmployeeDraftState({ dirty: false, pending: false }), [setEmployeeDraftState]);
  const [params, setParams] = useSearchParams();
  const [inviting, setInviting] = useState(canManageTeam && ["invite", "invite-access"].includes(params.get("team") || ""));
  useEffect(() => {
    if (params.has("team")) {
      const next = new URLSearchParams(params);
      next.delete("team");
      setParams(next, { replace: true });
    }
  }, [params, setParams]);
  const closeInvite = () => setInviting(false);
  const [copied, setCopied] = useState<Id | null>(null);
  const [copyError, setCopyError] = useState(false);
  const members = useQuery({
    queryKey: ["team-members", business.id], queryFn: () => teamApi.allMembers(business.id),
  });
  const invitations = useQuery({
    queryKey: ["team-invitations", business.id], queryFn: () => teamApi.allInvitations(business.id),
    enabled: canManageTeam && historyOpen,
  });
  const mutateInvitation = useMutation({
    mutationFn: ({ invitation, revoke }: { invitation: BusinessInvitation; revoke: boolean }) => revoke
      ? teamApi.revokeInvitation(invitation.id)
      : teamApi.resendInvitation({ id: invitation.id, revision: invitation.updated_at }),
    onSettled: () => cache.invalidateQueries({ queryKey: ["team-invitations", business.id] }),
  });
  const member = members.data?.find(row => row.id === memberId);
  const dental = business.business_type === "dentistry";
  const dateTime = new Intl.DateTimeFormat(locale, { dateStyle: "medium", timeStyle: "short", timeZone: business.timezone });

  async function copy(invitation: BusinessInvitation) {
    setCopyError(false);
    try {
      await navigator.clipboard.writeText(new URL(invitation.invite_path, window.location.origin).href);
      setCopied(invitation.id);
    } catch {
      setCopyError(true);
    }
  }

  async function changeInvitation(invitation: BusinessInvitation, revoke: boolean) {
    const label = t(revoke ? "settings.direct.revoke" : "settings.direct.resend");
    const decision = await confirm({ title: label,
      description: revoke ? invitation.email : t("settings.direct.replaceLink"), confirmLabel: label,
      tone: revoke ? "warning" : "brand" });
    if (decision.confirmed) mutateInvitation.mutate({ invitation, revoke });
  }

  return <SettingsSection id={section} active={section} title={t("settings.redesign.employees")} actions={canManageTeam &&
    <div className="flex flex-wrap items-center gap-2">
      {dental && isOwner && <ReceptionDutyAction businessId={business.id} onDraft={setDutyDraft} />}
      <Button id="invite-history-trigger" type="button" variant="secondary" onClick={() => setHistoryOpen(true)}>
        <History size={16} aria-hidden="true" />{t("settings.table.inviteHistory")}
      </Button>
      <Button id="direct-invite-trigger" type="button" disabled={inviting} onClick={() => setInviting(true)}>
        <Plus size={16} aria-hidden="true" />{t("settings.redesign.invite")}
      </Button>
    </div>}>
    <div className="space-y-5 p-4 sm:p-5">
      <SettingsQueryState queries={[members]} />
      {dental && members.isSuccess && <EmployeeAccessTable business={business} members={members.data}
        canGrant={isOwner} inviting={inviting} closeInvite={closeInvite} openMember={setMemberId}
        onDraftState={setTableDraft} />}
      {!dental && members.isSuccess && <ul className="divide-y divide-platforma-border rounded-control border border-platforma-border">
        {members.data.map(row => {
          const owner = String(row.user.id) === String(business.owner);
          return <li key={row.id} className="flex flex-wrap items-center justify-between gap-x-5 gap-y-2 p-3 sm:px-4">
            <div className="min-w-0">
              <p className="break-words font-semibold">{row.user.full_name || row.user.email}</p>
              <p className="break-all text-sm text-platforma-subtle">{row.user.email}</p>
            </div>
            <div className="flex flex-wrap items-center gap-x-4 gap-y-2">
              <span className="text-sm text-platforma-subtle">{t(owner ? "settings.role.owner" : row.is_active ? "settings.direct.loginActive" : "settings.direct.loginDisabled")}</span>
              {!owner && <Button id={`employee-access-${row.id}`} type="button" variant="secondary"
                onClick={() => setMemberId(row.id)}>{t("settings.direct.permissions")}</Button>}
            </div>
          </li>;
        })}
      </ul>}
    </div>
    {canManageTeam && historyOpen && <Dialog open size="lg" mobileFullScreen title={t("settings.table.inviteHistory")}
      testId="staff-invitation-history" focusReturnId="invite-history-trigger" onClose={() => setHistoryOpen(false)}>
      <div className="space-y-3">
        <SettingsQueryState queries={[invitations]} />
        {copyError && <p role="alert" className="text-sm text-platforma-danger">{t("settings.copyUnavailable")}</p>}
        {mutateInvitation.error && <ErrorState error={mutateInvitation.error} />}
        {invitations.isSuccess && !invitations.data.length && <p className="text-sm text-platforma-subtle">{t("settings.table.noInvitations")}</p>}
        {Boolean(invitations.data?.length) && <ul className="divide-y divide-platforma-border rounded-control border border-platforma-border">
          {invitations.data?.map(invitation => <li key={invitation.id} className="space-y-2 p-3 sm:px-4">
            <div className="flex flex-wrap items-center justify-between gap-2">
              <div className="min-w-0">
                <p className="break-words font-semibold">{invitation.full_name || invitation.email}</p>
                <p className="break-all text-sm text-platforma-subtle">{invitation.email}</p>
                {dental && invitation.staff_position && <p className="text-sm text-platforma-subtle">
                  {t(`settings.table.position.${invitation.staff_position}`)}
                </p>}
                <p className="flex flex-wrap items-baseline gap-x-2 text-xs text-platforma-subtle">
                  <span className="font-semibold">{t(`settings.direct.${invitation.status}`)}</span>
                  <time dateTime={invitation.created_at}>{dateTime.format(new Date(invitation.created_at))}</time>
                </p>
              </div>
              {(invitation.status === "pending" || invitation.status === "expired") && <div className="flex flex-wrap gap-2">
                {invitation.status === "pending" && invitation.invite_path && <Button type="button" variant="secondary"
                  onClick={() => void copy(invitation)}>{t(copied === invitation.id ? "settings.direct.copied" : "settings.direct.copyLink")}</Button>}
                {invitation.status === "pending" && invitation.invite_path && invitation.delivery_channel === "whatsapp" && invitation.phone &&
                  <a className="platforma-focus-ring inline-flex min-h-11 items-center rounded-control px-3 text-sm font-semibold text-brand-700"
                    href={whatsappInvitation(invitation)} target="_blank" rel="noreferrer">WhatsApp</a>}
                {invitation.status === "pending" && invitation.invite_path && invitation.delivery_channel === "telegram" &&
                  <a className="platforma-focus-ring inline-flex min-h-11 items-center rounded-control px-3 text-sm font-semibold text-brand-700"
                    href={telegramInvitation(invitation)} target="_blank" rel="noreferrer">Telegram</a>}
                <Button type="button" variant="secondary" disabled={mutateInvitation.isPending}
                  onClick={() => void changeInvitation(invitation, false)}>{t("settings.direct.resend")}</Button>
                <Button type="button" variant="secondary" disabled={mutateInvitation.isPending}
                  onClick={() => void changeInvitation(invitation, true)}>{t("settings.direct.revoke")}</Button>
              </div>}
            </div>
            {invitation.granted_access && <details>
              <summary className="platforma-focus-ring min-h-11 cursor-pointer content-center text-sm font-semibold">{t("settings.direct.permissions")}</summary>
              <IndividualAccessSummary cells={invitation.granted_access} />
            </details>}
          </li>)}
        </ul>}
      </div>
    </Dialog>}
    {member && <PersonAccessDialog key={member.id} business={business} member={member} employees={members.data}
      canManage={canManageTeam} canGrant={isOwner} matrixDetails={dental} close={() => setMemberId(null)} />}
    {inviting && !dental && <PersonAccessDialog business={business} canManage={canManageTeam} canGrant={isOwner}
      close={closeInvite} />}
  </SettingsSection>;
}

function PersonAccessDialog({ business, member, employees = [], canManage, canGrant, matrixDetails = false, close }: {
  business: Business; member?: TeamMember; employees?: TeamMember[]; canManage: boolean; canGrant: boolean; matrixDetails?: boolean; close: () => void;
}) {
  const { t } = useI18n();
  const { user } = useAuth();
  const cache = useQueryClient();
  const confirm = useActionConfirm();
  const editing = canGrant && (!member || member.is_active);
  const [email, setEmail] = useState("");
  const [name, setName] = useState("");
  const [phone, setPhone] = useState("");
  const [telegram, setTelegram] = useState("");
  const [delivery, setDelivery] = useState<BusinessInvitation["delivery_channel"]>("email");
  const [branches, setBranches] = useState<BranchAccessSelection>({ all_branches: false, branch_ids: [] });
  const [changes, setChanges] = useState<AccessCell[]>([]);
  const [colleagueAccess, setColleagueAccess] = useState<ColleagueGrant[] | undefined>();
  const [position, setPosition] = useState<StaffPosition | "">(memberPosition(member));
  const [useEmployeeBranches, setUseEmployeeBranches] = useState(false);
  const positionChanged = matrixDetails && position !== memberPosition(member);
  const [revision] = useState(member?.updated_at);
  const [baseline] = useState(member?.access_cells || []);
  const catalog = useQuery({ queryKey: ["team-permission-catalog"], queryFn: teamApi.catalog, enabled: editing && !matrixDetails, staleTime: 300_000 });
  const branchQuery = useQuery({ queryKey: ["branches", business.id], queryFn: () => branchesApi.listAll({ business: business.id }),
    enabled: (!member || Boolean(member.clinical_branch_ids)) && canGrant });
  const assignableBranches = branchQuery.data?.filter(branch => branch.is_active && !branch.archived_at) || [];
  const cells = [...baseline.filter(cell => !changes.some(change => sameAction(cell, change))), ...changes];
  const colleagues = colleagueAccess ?? member?.colleague_access ?? [];
  const visibleColleagues = positionChanged ? withoutColleagueCharts(colleagues) : colleagues;
  const allowCharts = !positionChanged && user?.capabilities?.[String(business.id)]?.modules.medical_records === true
    && maySelectColleagueCharts(position, cells);
  const dirty = changes.length > 0 || useEmployeeBranches || positionChanged || colleagueAccess !== undefined || !member && Boolean(email || name || phone || telegram || delivery !== "email" ||
    branches.all_branches || branches.branch_ids.length);
  const canOpenPayroll = canGrant && business.currency === "KZT" &&
    getPermissionScope(user, business.id, "payments", "manage") === "business";
  const payrollVisibility = useQuery({
    queryKey: payrollVisibilityKey(business.id),
    queryFn: ({ signal }) => financePreferencesApi.payrollVisibility(business.id, signal),
    enabled: Boolean(member) && canOpenPayroll,
    retry: false,
  });
  const save = useMutation({
    mutationFn: async () => member && revision
      ? teamApi.updateIndividualAccess({ id: member.id, updatedAt: revision, cells: changes,
        position: positionChanged ? position : undefined,
        colleagueAccess: position === "accountant" || colleagueAccess === undefined ? undefined : visibleColleagues,
        useEmployeeBranches: position !== "accountant" && useEmployeeBranches || undefined })
      : teamApi.createInvitation({ business: business.id, full_name: name.trim(), email: email.trim(), phone, telegram,
        delivery_channel: delivery, access_cells: cells, branch_access: canGrant ? branches : undefined }),
    onSuccess: async () => {
      await Promise.all([cache.invalidateQueries({ queryKey: ["team-members", business.id] }),
        cache.invalidateQueries({ queryKey: ["team-invitations", business.id] }), cache.invalidateQueries({ queryKey: ["auth-me"] })]);
      close();
    },
  });
  const ready = (matrixDetails || !editing || catalog.isSuccess) && (Boolean(member) || !canGrant || branchQuery.isSuccess);

  function update(cell: AccessCell) {
    const unchanged = (baseline.find(item => sameAction(item, cell))?.scope || "none") === cell.scope;
    setChanges(previous => [...previous.filter(item => !sameAction(item, cell)), ...(unchanged ? [] : [cell])]);
  }

  async function dismiss() {
    if (save.isPending) return;
    if (dirty && !(await confirm({ title: t("taskWorkspace.discardTitle"), confirmLabel: t("taskWorkspace.discard"),
      cancelLabel: t("taskWorkspace.keepEditing"), tone: "warning" })).confirmed) return;
    close();
  }

  return <Dialog open title={member ? member.user.full_name || member.user.email : t("settings.redesign.invite")}
    onClose={() => void dismiss()} size="lg" mobileFullScreen
    testId={member ? "employee-individual-access" : "invite-individual-access"}
    focusReturnId={member ? `employee-access-${member.id}` : "direct-invite-trigger"}
    footer={<div className="flex flex-wrap justify-end gap-2">
      <Button type="button" variant="secondary" disabled={save.isPending} onClick={() => void dismiss()}>{t("common.close")}</Button>
      {(!member || editing) && <Button type="submit" form="save-direct-access" disabled={!ready || Boolean(member && !dirty)}
        isLoading={save.isPending}>{t(member ? (matrixDetails ? "settings.dentalAccess.savePermissions" : "common.save") : "settings.direct.issue")}</Button>}
    </div>}>
    <DraftGuard dirty={dirty} pending={save.isPending} />
    <form id="save-direct-access" className="space-y-4" onSubmit={event => {
      event.preventDefault();
      if (ready && !save.isPending && (!member || editing && dirty)) save.mutate();
    }}>
      {member ? <p className="break-all text-sm text-platforma-subtle">{member.user.email}</p> :
        <fieldset disabled={save.isPending} className="grid gap-3 sm:grid-cols-2">
          <Input label={t("invite.name")} autoComplete="name" value={name} maxLength={255} onChange={event => setName(event.target.value)} />
          <Input label={t("invite.email")} type="email" autoComplete="email" value={email} required onChange={event => setEmail(event.target.value)} />
          <Select label={t("settings.direct.delivery")} value={delivery} onChange={event => setDelivery(event.target.value as typeof delivery)}
            options={["email", "manual", "whatsapp", "telegram"].map(value => ({ value, label: t(`settings.direct.delivery.${value}`) }))} />
          {delivery === "whatsapp" && <Input label={t("invite.phone")} type="tel" required value={phone} onChange={event => setPhone(event.target.value)} />}
          {delivery === "telegram" && <Input label="Telegram" required value={telegram} onChange={event => setTelegram(event.target.value)} />}
        </fieldset>}
      {member && canOpenPayroll && !payrollVisibility.isPending && payrollVisibility.data?.visible !== false && !dirty && !save.isPending &&
        <Link className="platforma-focus-ring inline-flex min-h-11 items-center text-sm underline underline-offset-4"
          to={`/app/finance/payroll/terms?member=${member.id}`}>{t("payrollFixedTerms.title")}</Link>}
      {!member && canGrant && <fieldset disabled={save.isPending}>
        <legend className="text-base font-semibold">{t("branches.access")}</legend>
        <SettingsQueryState queries={[branchQuery]} />
        {branchQuery.isSuccess && <BranchAccessFields value={branches} branches={assignableBranches} canGrantAll onChange={setBranches} />}
      </fieldset>}
      {matrixDetails && editing && <Select label={t("settings.table.position")} value={position} disabled={save.isPending}
        options={[...(member?.suggested_staff_position ? [] : [{ value: "", label: t("settings.table.unclassified") }]),
          ...staffPositions.map(value => ({ value, label: t(`settings.table.position.${value}`) }))]}
        onChange={event => setPosition(event.target.value as typeof position)} />}
      {positionChanged && <p role="status" className="text-sm text-platforma-subtle">
        {t(position === "accountant" ? "settings.table.changeToAccountant" : "settings.table.changePosition")}
      </p>}
      {matrixDetails && editing && member?.clinical_branch_ids && position !== "accountant" &&
        <fieldset className="space-y-2 text-sm" disabled={save.isPending}>
          <legend className="font-semibold">{t("settings.table.importedArea")}</legend>
          <p>{assignableBranches.filter(branch => member.clinical_branch_ids?.includes(Number(branch.id)))
            .map(branch => branch.name).join(", ") || t("settings.table.noClinicalBranches")}</p>
          <label className="flex min-h-10 items-center gap-2">
            <input className="platforma-focus-ring size-4 shrink-0 accent-brand-700" type="checkbox"
              checked={useEmployeeBranches} onChange={event => setUseEmployeeBranches(event.target.checked)} />
            {t("settings.table.useEmployeeBranches")}
          </label>
        </fieldset>}
      {matrixDetails && !editing && <p className="text-sm text-platforma-subtle">
        {t(position ? `settings.table.position.${position}` : "settings.table.unclassified")}
      </p>}
      {matrixDetails && editing && position !== "accountant" && <fieldset disabled={save.isPending}>
        <ColleagueGrantFields employees={employees} recipient={member?.id}
          directorId={business.owner} allowCharts={allowCharts} value={visibleColleagues} onChange={setColleagueAccess} />
      </fieldset>}
      {!matrixDetails && editing && <SettingsQueryState queries={[catalog]} />}
      {!matrixDetails && editing && catalog.data && <fieldset disabled={save.isPending}><IndividualPermissions catalog={catalog.data} cells={cells} onChange={update} /></fieldset>}
      {!matrixDetails && !editing && <IndividualAccessSummary cells={cells} />}
      {!member && editing && <details className="rounded-control border border-platforma-border p-3">
        <summary className="platforma-focus-ring min-h-11 cursor-pointer content-center text-sm font-semibold">{t("settings.direct.summary")}</summary>
        <IndividualAccessSummary cells={cells} />
      </details>}
      {save.error && <ErrorState error={save.error} />}
    </form>
    {member && <TeamAccessControl member={member} canManage={canManage} showBranchSummary />}
  </Dialog>;
}

function sameAction(first: AccessCell, second: AccessCell) {
  return first.resource === second.resource && first.action === second.action;
}

function whatsappInvitation(invitation: BusinessInvitation) {
  const link = new URL(invitation.invite_path, window.location.origin).href;
  const phone = invitation.phone.replace(/\D/g, "");
  return "https://wa.me/" + phone + "?text=" + encodeURIComponent(link);
}

function telegramInvitation(invitation: BusinessInvitation) {
  const link = new URL(invitation.invite_path, window.location.origin).href;
  return "https://t.me/share/url?url=" + encodeURIComponent(link);
}
