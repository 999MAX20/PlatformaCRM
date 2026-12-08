import { Check, ChevronRight, Copy, Plus, Search } from "lucide-react";
import { useQuery } from "@tanstack/react-query";
import { teamApi } from "../../../api/team";
import { branchesApi } from "../../../api/branches";
import { useEffect, useRef, useState, type FormEvent } from "react";
import { useLocation, useNavigate } from "react-router";
import { getApiFieldErrors } from "../../../api/client";
import { normalizeAppError } from "../../../api/appError";
import { Button } from "../../../components/ui/Button";
import { Input } from "../../../components/ui/Input";
import { Select } from "../../../components/ui/Select";
import { Dialog } from "../../../components/ui/Overlay";
import { ErrorState } from "../../../components/ui/StateViews";
import type { BranchAccessSelection, BusinessInvitation, BusinessMembershipSummary, TeamMember } from "../../../types";
import { RoleAccessPreview } from "../components/RoleAccessPreview";
import { EmployeeAccessMatrix, invitationAccessCells, type DentalAccessDraft, type InvitationMatrixColumn } from "../components/EmployeeAccessMatrix";
import { BranchAccessFields, BranchAccessSummary } from "../components/TeamBranchAccess";
import { SettingsFeedback, SettingsSection, SettingsTabs } from "../components/SettingsLayout";
import { SettingsQueryState } from "../components/SettingsQueryState";
import { SettingsRoleTemplates } from "../components/SettingsRoleTemplates";
import { TeamAccessControl } from "../components/TeamAccessControl";
import { canonicalBusinessRole } from "../../../lib/permissions";
import { isSettingsRole, settingsRoleName, systemRoleAccess } from "../roleAccess";
import type { LegacyTeamSettingsModel as SettingsModel } from "../useSettingsTeam";
import { FormyInvitationHint } from "../../voice/FormyInvitationHint";

export function TeamSection({ model }: { model: SettingsModel; }) {
  const { t, activeSettingsSection, canManageTeam, teamMembers, teamRoles, invitations, departments, members, roles, selectedMember, selectedMemberRole, setSelectedMemberId, editableTeamRoleOptions,
    inviteForm, setInviteForm, inviteMutation, lastCreatedInvite, setLastCreatedInvite, updateMemberMutation, departmentName, setDepartmentName, departmentMutation } = model;
  const dental = model.business?.business_type === "dentistry";
  const employeesTitle = t(dental ? "settings.redesign.employees" : "settings.section.team-access");
  const [tab, setTab] = useState<"members" | "invitations" | "departments" | "templates">("members");
  const [search, setSearch] = useState("");
  const [roleFilter, setRoleFilter] = useState("");
  const [branchFilter, setBranchFilter] = useState("");
  const location = useLocation();
  const navigate = useNavigate();
  const routeParams = new URLSearchParams(location.search);
  const inviteOpen = activeSettingsSection === "team-access" && canManageTeam && routeParams.get("team") === "invite";
  const inviteAccessOpen = activeSettingsSection === "team-access" && model.canCustomizeDentalAccess && routeParams.get("team") === "invite-access";
  const [inviteAccessDraft, setInviteAccessDraft] = useState<DentalAccessDraft>({});
  const [inviteBranches, setInviteBranches] = useState<{ business: number; value: BranchAccessSelection }>();
  const [inviteTemplateId, setInviteTemplateId] = useState("");
  const [dentalInviteRole, setDentalInviteRole] = useState("");
  const [editingBusiness, setEditingBusiness] = useState<number>();
  const [invitationHistoryOpen, setInvitationHistoryOpen] = useState(false);
  const inviteTriggerRef = useRef<HTMLButtonElement>(null);
  const returnInviteFocus = useRef(false);
  const [drawer, setDrawer] = useState<"invite" | "member" | null>(null);
  const [roleDrafts, setRoleDrafts] = useState<Record<number, string>>({});
  const [copyTarget, setCopyTarget] = useState<number | null>(null);
  const [submittedInvite, setSubmittedInvite] = useState<{ email: string; business: string } | null>(null);
  useEffect(() => {
    if (inviteOpen || inviteAccessOpen || !returnInviteFocus.current) return;
    returnInviteFocus.current = false;
    if (activeSettingsSection === "team-access") inviteTriggerRef.current?.focus();
  }, [activeSettingsSection, inviteOpen, inviteAccessOpen]);
  const duplicateInvite = normalizeAppError(inviteMutation.error).code === "pending_invitation_exists"
    && submittedInvite?.business === String(model.business?.id)
    && submittedInvite?.email === inviteForm.email.trim().toLocaleLowerCase();
  const customRoles = model.canManageSettingsRoles ? roles.filter(isSettingsRole) : [];
  const inviteTemplates = customRoles;
  const inviteTemplate = inviteTemplates.find(role => String(role.id) === inviteTemplateId);
  const inviteBaseRole = roles.find(role => role.is_system && role.preset_key === inviteForm.role);
  const inviteRole = inviteTemplate ?? inviteBaseRole;
  const canCustomizeInvitation = dental && model.canCustomizeDentalAccess;
  const inviteCatalog = useQuery({
    queryKey: ["team-permission-catalog"], queryFn: teamApi.catalog, staleTime: 300_000,
    enabled: dental && activeSettingsSection === "team-access",
  });
  const rolePresets = inviteCatalog.data?.role_presets;
  const draftBase = inviteBaseRole ?? systemRoleAccess(rolePresets, canonicalBusinessRole(inviteForm.role));
  const draftTarget = { role: inviteTemplate ?? draftBase, base: draftBase, preset: inviteForm.role, draft: inviteAccessDraft };
  const businessId = model.business?.id;
  const branchQuery = useQuery({
    queryKey: ["branches", businessId], queryFn: () => branchesApi.listAll({ business: businessId! }),
    enabled: activeSettingsSection === "team-access" && Boolean(businessId),
  });
  const activeBranches = (branchQuery.data ?? []).filter(branch => branch.is_active && !branch.archived_at);
  const branchChoice = inviteBranches && inviteBranches.business === businessId ? inviteBranches.value : {
    all_branches: false,
    branch_ids: activeBranches.length === 1 ? [activeBranches[0].id] : [],
  };
  const selectedBranchIds = branchChoice.branch_ids.filter(id => activeBranches.some(branch => branch.id === id));
  const branchAccess = {
    all_branches: branchChoice.all_branches,
    branch_ids: branchChoice.all_branches ? [] : selectedBranchIds,
  };
  const validBranchChoice = !canCustomizeInvitation || (branchQuery.isSuccess
    && (branchChoice.all_branches || (selectedBranchIds.length === branchChoice.branch_ids.length
      && (!activeBranches.length || selectedBranchIds.length > 0))));
  const createdInvite = invitations.data?.find(invitation => invitation.id === lastCreatedInvite?.id) || lastCreatedInvite;
  const assignedRole = roles.find(role => String(role.id) === String(selectedMember?.business_role));
  const currentChoice = isSettingsRole(assignedRole) ? `custom:${assignedRole?.id}` : selectedMemberRole;
  const choice = selectedMember ? roleDrafts[Number(selectedMember.id)] || currentChoice : currentChoice;
  const memberDraft = (choice.startsWith("custom:") ? selectedMemberRole : choice) as BusinessMembershipSummary["role"];
  const memberRole = choice.startsWith("custom:") ? roles.find(role => role.is_active && `custom:${role.id}` === choice)
    : selectedMember && choice === currentChoice
    ? assignedRole || roles.find(role => role.preset_key === memberDraft)
    : roles.find(role => role.is_system && role.preset_key === memberDraft);
  const inviteErrors = getApiFieldErrors(inviteMutation.error);
  const inviteHasFieldErrors = ["email", "full_name", "role", "delivery_channel", "phone", "telegram"].some(key => inviteErrors[key]?.length);
  const roleOptions = [...editableTeamRoleOptions, ...customRoles.map(role => ({ value: `custom:${role.id}`, label: role.name }))];
  const filtered = members.filter(member => (member.user.full_name + " " + member.user.email).toLocaleLowerCase().includes(search.trim().toLocaleLowerCase())
    && (!roleFilter || (roleFilter.startsWith("custom:") ? roleFilter === `custom:${member.business_role}` : roleFilter === member.role))
    && (!branchFilter || member.branch_access?.all_branches || member.branch_access?.branch_ids.some(id => String(id) === branchFilter)));
  function setInvitePage(open: boolean) {
    const next = new URLSearchParams(routeParams);
    if (open) next.set("team", "invite");
    else {
      next.delete("team");
      if (!dental && lastCreatedInvite) setTab("invitations");
      if (dental) returnInviteFocus.current = true;
    }
    navigate({ pathname: location.pathname, search: next.toString(), hash: "#team-access" }, { preventScrollReset: dental });
    if (!open && dental) {
      setDentalInviteRole("");
      setInviteAccessDraft({});
      setInviteTemplateId("");
      setInviteBranches(undefined);
      setInviteForm({ email: "", phone: "", telegram: "", full_name: "", role: "operator", delivery_channel: "email" });
      setLastCreatedInvite(null);
    }
  }
  function openInvitation() {
    setInviteAccessDraft({});
    setInviteTemplateId(""); setInviteBranches(undefined); setDentalInviteRole("");
    inviteMutation.reset(); setLastCreatedInvite(null); model.setCopyInviteError(""); setInvitePage(true);
  }
  function openMember(member: TeamMember) {
    setSelectedMemberId(Number(member.id));
    updateMemberMutation.reset();
    setDrawer("member");
  }
  function configureRole(roleId?: string | number) {
    if (!roleId) return;
    model.setSelectedRoleId(Number(roleId)); model.setRoleEditorSource(inviteOpen ? "invite" : drawer);
    model.setActiveSettingsSection("roles"); window.location.hash = "roles";
  }
  function closeMember() {
    if (updateMemberMutation.isPending) return;
    if (selectedMember) setRoleDrafts(current => {
      const next = { ...current };
      delete next[Number(selectedMember.id)];
      return next;
    });
    setDrawer(null);
  }
  function invitationActions(invitation: BusinessInvitation) {
    const id = Number(invitation.id);
    const canResend = invitation.status === "pending" || invitation.status === "expired";
    if (!canResend) {
      const completedAt = invitation.accepted_at || invitation.revoked_at;
      return completedAt ? <time className="text-xs text-platforma-subtle" dateTime={completedAt}>{new Date(completedAt).toLocaleString(model.locale, { dateStyle: "medium", timeStyle: "short" })}</time> : null;
    }
    const delivery = invitation.delivery_status || "not_requested";
    return <div className="space-y-2">
      <p role="status" className={delivery === "accepted" ? "inline-flex items-center gap-2 rounded-control bg-brand-50 px-3 py-2 text-sm font-semibold text-brand-700" : "text-sm text-platforma-subtle"}>{delivery === "accepted" && <Check size={16} aria-hidden="true" />}{t(`invite.delivery.${delivery}`)}</p>
      {delivery === "failed" && <p className="text-sm text-platforma-danger">{t("invite.deliveryHelp")}</p>}
      <p className="text-xs text-platforma-subtle">{t("invite.expires", { date: new Date(invitation.expires_at).toLocaleString(model.locale, { dateStyle: "medium", timeStyle: "short" }) })}</p>
      <div className="flex flex-wrap gap-2">
        {invitation.status === "pending" && new Date(invitation.expires_at).getTime() > Date.now() && <Button type="button" variant="secondary"
          onClick={() => { setCopyTarget(id); void model.copyInvitation({ id, invite_path: invitation.invite_path }); }}><Copy size={16} />{model.copiedInviteId === id ? t("settings.copied") : t("settings.copy")}</Button>}
        {canResend && <Button type="button" variant="secondary" disabled={model.resendInvitationMutation.isPending || model.revokeInvitationMutation.isPending}
          onClick={() => model.resendInvitationMutation.mutate({ id, revision: invitation.updated_at })}>{t("invite.resend")}</Button>}
        {canResend && <Button type="button" variant="ghost" className="text-platforma-danger" disabled={model.revokeInvitationMutation.isPending || model.resendInvitationMutation.isPending} onClick={async () => {
          if (await model.confirmDelete(invitation.full_name || invitation.email, "settings.revoke")) model.revokeInvitationMutation.mutate(invitation.id);
        }}>{t("settings.revoke")}</Button>}
      </div>
      <p className="text-xs text-platforma-subtle">{t("invite.resendHelp")}</p>
      {copyTarget === id && model.copyInviteError && <SettingsFeedback error={new Error(model.copyInviteError)} />}
      {model.resendInvitationMutation.variables?.id === id && <SettingsFeedback error={model.resendInvitationMutation.error} />}
      {model.revokeInvitationMutation.variables === invitation.id && <SettingsFeedback error={model.revokeInvitationMutation.error} />}
    </div>;
  }
  const memberChanged = Boolean(selectedMember && selectedMember.role !== "owner" && memberRole && (
    memberDraft !== selectedMemberRole || String(selectedMember.business_role) !== String(memberRole.id)
  ));
  const memberFeedback = <SettingsFeedback error={updateMemberMutation.error} saved={updateMemberMutation.isSuccess && !memberChanged} />;
  const memberActions = <>
    <Button type="button" variant="secondary" disabled={updateMemberMutation.isPending} onClick={closeMember}>{t("common.cancel")}</Button>
    {canManageTeam && selectedMember?.role !== "owner" && <Button type="button" isLoading={updateMemberMutation.isPending} disabled={!memberChanged || !memberRole || teamRoles.isError} onClick={() => {
      if (!selectedMember || !memberRole) return;
      updateMemberMutation.mutate({ id: selectedMember.id, payload: { role: memberDraft, business_role: memberRole.id } }, { onSuccess: () => setRoleDrafts(current => {
        const next = { ...current };
        delete next[Number(selectedMember.id)];
        return next;
      }) });
    }}>{t(dental ? "settings.dentalAccess.saveRole" : "common.save")}</Button>}
  </>;
  const memberOpen = drawer === "member" && activeSettingsSection === "team-access" && Boolean(selectedMember);
  const memberTitle = selectedMember?.user.full_name || selectedMember?.user.email || t("settings.redesign.employee");
  const memberContent = selectedMember && <div className="space-y-4">
        <p className="break-all text-sm text-platforma-subtle">{selectedMember.user.email}</p>
        <TeamAccessControl key={selectedMember.id} member={selectedMember} canManage={canManageTeam} showBranchSummary={dental} />
        <SettingsQueryState queries={[teamRoles]} />
    <Select data-testid="team-role-select" label={t(dental ? "settings.redesign.crmRole" : "settings.role")} value={choice} disabled={!canManageTeam || selectedMember.role === "owner" || updateMemberMutation.isPending || teamRoles.isError || (isSettingsRole(assignedRole) && !model.canManageSettingsRoles)}
          options={selectedMember.role === "owner" ? [{ value: "owner", label: t("settings.role.owner") }] : [
            ...roleOptions, ...(isSettingsRole(assignedRole) && !model.canManageSettingsRoles && assignedRole
              ? [{ value: currentChoice, label: assignedRole.name }] : []),
          ]}
          onChange={event => { setRoleDrafts(current => ({ ...current, [Number(selectedMember.id)]: event.target.value })); updateMemberMutation.reset(); }} />
        {!dental && canManageTeam && selectedMember.role !== "owner" && <Button type="button" variant="secondary" disabled={memberChanged || !memberRole || teamRoles.isLoading || teamRoles.isError || updateMemberMutation.isPending}
          onClick={() => configureRole(memberRole?.id)}>{t("settings.workflow.editRolePermissions")}</Button>}
        {memberChanged ? <p role="status" className="text-sm text-platforma-subtle">{t("settings.workflow.saveRoleFirst")}</p>
          : !dental && !teamRoles.isLoading && !teamRoles.isError && <RoleAccessPreview role={memberRole} baseRole={roles.find(role => role.preset_key === memberDraft)} />}
      </div>;
  function invitationRoleName(invitation: BusinessInvitation) {
    const role = roles.find(item => String(item.id) === String(invitation.source_role_id));
    return role ? settingsRoleName(role, t) : t(`settings.role.${invitation.role}`);
  }
  const inviteUnavailable = !validBranchChoice || teamRoles.isLoading || teamRoles.isError || Boolean(inviteTemplateId && !inviteTemplate)
    || (dental && !dentalInviteRole);
  const draftUnavailable = inviteUnavailable || !draftTarget.role || !inviteCatalog.isSuccess
    || !inviteForm.full_name.trim() || !inviteForm.email.trim();
  const draftColumn: InvitationMatrixColumn | undefined = inviteAccessOpen && !draftUnavailable ? {
    ...draftTarget,
    name: inviteForm.full_name.trim(),
    roleName: roleOptions.find(option => String(option.value) === dentalInviteRole)?.label ?? t(`settings.role.${inviteForm.role}`),
    branchLabel: branchAccess.all_branches ? t("settings.company.allBranches")
      : activeBranches.filter(branch => selectedBranchIds.includes(branch.id)).map(branch => branch.name).join(" · "),
    status: t("settings.employeeMatrix.invitationDraft"),
  } : undefined;
  function sendInvitation() {
    if (createdInvite || inviteMutation.isPending || inviteUnavailable) return;
    if (canCustomizeInvitation && (!draftColumn || !inviteCatalog.data)) return;
    const cells = canCustomizeInvitation && inviteCatalog.data ? invitationAccessCells(draftTarget, inviteCatalog.data.resources) : undefined;
    if (canCustomizeInvitation && !cells?.length) return;
    setSubmittedInvite({ email: inviteForm.email.trim().toLocaleLowerCase(), business: String(businessId) });
    inviteMutation.mutate({ templateId: inviteTemplate?.id, cells, branchAccess: canCustomizeInvitation ? branchAccess : undefined }, {
      onSuccess: () => { if (canCustomizeInvitation) setInvitePage(false); },
      onError: () => window.requestAnimationFrame(() => document.querySelector<HTMLElement>('#settings-invitation-form [aria-invalid="true"]')?.focus()),
    });
  }

  function submitInvitation(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (!inviteOpen) return;
    if (!canCustomizeInvitation) {
      sendInvitation();
      return;
    }
    if (draftUnavailable) return;
    const next = new URLSearchParams(routeParams);
    next.set("team", "invite-access");
    navigate({ pathname: location.pathname, search: next.toString(), hash: "#team-access" }, { preventScrollReset: true, replace: true });
  }
  const duplicateInviteHint = duplicateInvite && model.business && <FormyInvitationHint key={`${model.business.id}:${submittedInvite?.email}`}
    business={model.business.id} email={submittedInvite!.email} canViewStatus={canManageTeam} />;
  const inviteError = !inviteHasFieldErrors && !duplicateInvite ? inviteMutation.error : undefined;
  const inviteFooter = <div className="flex flex-wrap items-center justify-end gap-3 border-t border-platforma-border pt-3">
    {inviteError && <div className="mr-auto"><ErrorState error={inviteError} inFlow={dental} /></div>}
    <Button type="button" variant="secondary" disabled={inviteMutation.isPending} onClick={() => setInvitePage(false)}>{t(lastCreatedInvite ? "common.close" : "common.cancel")}</Button>
    {!createdInvite && <Button type="submit" form="settings-invitation-form" isLoading={inviteMutation.isPending}
      disabled={canCustomizeInvitation ? draftUnavailable : inviteUnavailable}>{t(canCustomizeInvitation ? "settings.employeeMatrix.configureInvitation" : "invite.send")}</Button>}
  </div>;
  const invitationHeading = createdInvite ? <div className="min-w-0 space-y-2" data-testid="invitation-dialog">
    <p role="status" className="font-semibold text-platforma-success">{t("settings.inviteCreatedTitle")}</p>
    <p className="break-all text-xs font-normal">{createdInvite.email} · {invitationRoleName(createdInvite)} · {t(`status.${createdInvite.status}`)}</p>
    {createdInvite.branch_access && <BranchAccessSummary value={createdInvite.branch_access} branches={activeBranches} />}
    {invitationActions(createdInvite)}
  </div> : <fieldset disabled={inviteMutation.isPending} className="min-w-0 space-y-2 font-normal" data-testid="invitation-dialog">
    <Input label={t("settings.fullName")} name="full_name" autoFocus required={canCustomizeInvitation} value={inviteForm.full_name} error={inviteErrors.full_name?.join(" ")}
      onChange={event => setInviteForm({ ...inviteForm, full_name: event.target.value })} />
    <Input label={t("settings.loginEmail")} type="email" name="email" required value={inviteForm.email} error={inviteErrors.email?.join(" ")}
      onChange={event => setInviteForm({ ...inviteForm, email: event.target.value })} />
    <Select portal density="compact" label={t("settings.redesign.crmRole")} value={dentalInviteRole} error={inviteErrors.role?.join(" ")}
      options={[{ value: "", label: t("settings.employeeMatrix.chooseRole") }, ...roleOptions]}
      onChange={event => {
        const role = event.target.value;
        if (role !== dentalInviteRole) setInviteAccessDraft({});
        setDentalInviteRole(role);
        setInviteTemplateId(role.startsWith("custom:") ? role.slice(7) : "");
        setInviteForm({ ...inviteForm, role: (role.startsWith("custom:") || !role ? "operator" : role) as BusinessMembershipSummary["role"] });
      }} />
    {canCustomizeInvitation && <>
      <SettingsQueryState queries={[branchQuery]} />
      {branchQuery.isSuccess && <>
        <fieldset className="min-w-0 border-t border-platforma-border pt-2">
          <legend className="pr-2 text-sm font-semibold">{t("settings.company.branch")}</legend>
          <BranchAccessFields value={branchChoice} branches={activeBranches} canGrantAll
            onChange={value => { if (businessId) setInviteBranches({ business: businessId, value }); }} />
        </fieldset>
        {!validBranchChoice && <p className="text-xs text-platforma-subtle">{t("settings.dentalAccess.chooseBranch")}</p>}
      </>}
    </>}
    {canCustomizeInvitation && <SettingsQueryState queries={[inviteCatalog]} />}
    {canCustomizeInvitation && dentalInviteRole && inviteCatalog.isSuccess && !draftTarget.role &&
      <p className="text-xs text-platforma-subtle">{t("settings.employeeMatrix.previewUnavailable")}</p>}
  </fieldset>;
  const historyTitle = t("settings.redesign.invitations");
  return <SettingsSection id="team-access" active={activeSettingsSection} title={!dental && inviteOpen ? t("settings.redesign.invite") : employeesTitle}
    singleLineHeader={dental}
    fillViewport={dental}
    actions={dental ? canManageTeam && <div className="flex min-w-0 items-center gap-1.5 sm:gap-2">
      <Button type="button" variant="ghost" size="sm" aria-haspopup="dialog" data-focus-return-id="team-invitation-history"
        className="shrink-0 max-sm:min-h-11 max-sm:px-1 max-sm:text-xs"
        onClick={() => setInvitationHistoryOpen(true)}>{historyTitle}</Button>
      <Button ref={inviteTriggerRef} type="button" variant="secondary" size="sm" className="min-w-0 max-sm:min-h-11 max-sm:px-2 max-sm:text-xs"
        disabled={inviteOpen || inviteAccessOpen || Boolean(businessId && editingBusiness === businessId)}
        onClick={openInvitation}><Plus size={16} className="hidden shrink-0 sm:block" aria-hidden="true" />{t("settings.redesign.invite")}</Button>
    </div>
      : inviteOpen ? <Button type="button" variant="ghost" disabled={inviteMutation.isPending}
      onClick={() => setInvitePage(false)}>{employeesTitle}</Button>
      : canManageTeam && <Button type="button"
        onClick={openInvitation}><Plus size={16} />{t("settings.redesign.invite")}</Button>}>
    {dental ? <div className="flex min-h-0 min-w-0 flex-1 flex-col">
      <EmployeeAccessMatrix key={businessId} model={model} branches={activeBranches}
        roleOptions={roleOptions} onOpenMember={openMember} onEditingChange={editing => setEditingBusiness(editing ? businessId : undefined)}
        inviteDraft={draftColumn} invitePending={inviteMutation.isPending}
        onInviteCellChange={(key, scope) => setInviteAccessDraft(previous => ({ ...previous, [key]: scope }))} />
      {inviteMutation.isSuccess && !inviteOpen && !inviteAccessOpen && <p role="status" className="shrink-0 border-t border-platforma-border px-3 py-2 text-sm font-semibold text-platforma-success sm:px-5">
        {t("settings.inviteCreatedTitle")}
      </p>}
      {inviteAccessOpen && <div className="shrink-0 space-y-2 border-t border-platforma-border p-3 sm:px-5">
        {duplicateInviteHint}
        {inviteMutation.error && !duplicateInvite && <ErrorState error={inviteMutation.error} inFlow />}
        <SettingsQueryState queries={[inviteCatalog]} />
        <div className="flex flex-wrap items-center justify-between gap-2">
          <p className="text-sm text-platforma-subtle">{t("settings.employeeMatrix.sendHint")}</p>
          <div className="ml-auto flex flex-wrap justify-end gap-2">
            <Button type="button" variant="ghost" disabled={inviteMutation.isPending} onClick={() => setInvitePage(false)}>{t("common.cancel")}</Button>
            <Button type="button" variant="secondary" disabled={inviteMutation.isPending} onClick={() => setInvitePage(true)}>{t("common.back")}</Button>
            <Button type="button" disabled={!draftColumn} isLoading={inviteMutation.isPending} onClick={sendInvitation}>{t("invite.send")}</Button>
          </div>
        </div>
      </div>}
      <Dialog open={inviteOpen} title={t("settings.redesign.invite")} size="sm" backdropBlur={false} footer={inviteFooter}
        onClose={() => { if (!inviteMutation.isPending) setInvitePage(false); }}>
        <form id="settings-invitation-form" onSubmit={submitInvitation} className="space-y-3">
          {duplicateInviteHint}
          {invitationHeading}
          {!createdInvite && !canCustomizeInvitation && <p className="text-xs text-platforma-subtle">{t("invite.emailHelp")}</p>}
        </form>
      </Dialog>
      <Dialog open={invitationHistoryOpen && canManageTeam && activeSettingsSection === "team-access"}
        title={historyTitle} size="md" backdropBlur={false} focusReturnId="team-invitation-history"
        onClose={() => setInvitationHistoryOpen(false)}>
        <SettingsQueryState queries={[invitations]} />
        <div className="divide-y divide-platforma-border">
          {invitations.data?.map(invitation => <div key={invitation.id} className="flex flex-wrap items-start justify-between gap-2 py-3 first:pt-0 last:pb-0">
            <div className="min-w-0">
              <p className="break-words text-sm font-semibold">{invitation.full_name || invitation.email}</p>
              <p className="break-words text-xs text-platforma-subtle">{invitation.email}</p>
              <p className="text-xs text-platforma-subtle">{invitationRoleName(invitation)}</p>
              <p className="text-xs font-semibold">{t(invitation.status === "pending" ? "settings.employeeMatrix.invitationPending" : `status.${invitation.status}`)}</p>
              {invitation.branch_access && branchQuery.isSuccess && <BranchAccessSummary value={invitation.branch_access} branches={activeBranches} />}
            </div>
            {invitationActions(invitation)}
          </div>)}
          {invitations.isSuccess && !invitations.data?.length && <p className="text-sm text-platforma-subtle">{t("settings.noInvites")}</p>}
        </div>
      </Dialog>
    </div> : !inviteOpen && <div className="space-y-4 p-4 sm:p-5">
      <SettingsTabs value={tab} onChange={setTab} label={t("settings.section.team-access")} items={[
        { value: "members", label: t("settings.redesign.employees") },
        ...(canManageTeam ? [{ value: "invitations" as const, label: t("settings.redesign.invitations") }] : []),
        { value: "departments" as const, label: t("settings.departments") },
        ...(model.canManageSettingsRoles ? [{ value: "templates" as const, label: t("settings.company.roleTemplates") }] : []),
      ]} />
      {tab === "templates" && model.canManageSettingsRoles && <SettingsRoleTemplates model={model} />}
      {tab === "members" && <>
        <div className="grid gap-2 sm:grid-cols-3">
          <Input label={t("common.search")} placeholder={t("settings.redesign.searchEmployees")} leftIcon={<Search size={16} />} value={search} onChange={event => setSearch(event.target.value)} />
          <Select label={t("settings.role")} value={roleFilter} onChange={event => setRoleFilter(event.target.value)}
            options={[{ value: "", label: t("settings.company.allRoles") }, { value: "owner", label: t("settings.role.owner") }, ...roleOptions]} />
          <Select label={t("settings.company.branch")} value={branchFilter} onChange={event => setBranchFilter(event.target.value)}
            options={[{ value: "", label: t("settings.company.allBranches") }, ...activeBranches.map(branch => ({ value: String(branch.id), label: branch.name }))]} />
        </div>
        <SettingsQueryState queries={[teamMembers]} />
        {!teamMembers.isLoading && !teamMembers.isError && <div>
          <div className="hidden grid-cols-[minmax(0,1.3fr)_minmax(0,1fr)_minmax(0,1fr)_minmax(0,0.6fr)_24px] gap-4 border-b border-platforma-border bg-surface-muted px-3 py-2 text-xs text-platforma-subtle md:grid">
            <span>{t("settings.redesign.employee")}</span><span>{t("settings.role")}</span><span>{t("settings.company.branch")}</span><span>{t("settings.redesign.loginAccess")}</span><span />
          </div>
          {filtered.map(member => <button key={member.id} type="button" onClick={() => openMember(member)}
            className="platforma-focus-ring grid w-full gap-2 border-b border-platforma-border px-3 py-2 text-left text-sm hover:bg-surface-hover md:grid-cols-[minmax(0,1.3fr)_minmax(0,1fr)_minmax(0,1fr)_minmax(0,0.6fr)_24px] md:items-center md:gap-4">
            <span className="min-w-0"><span className="block font-semibold">{member.user.full_name || member.user.email}</span><span className="mt-1 block break-all text-xs text-platforma-subtle">{member.user.email}</span></span>
            <span>{(() => {
              const role = roles.find(item => String(item.id) === String(member.business_role));
              return role ? settingsRoleName(role, t) : member.business_role_name || t(`settings.role.${member.role}`);
            })()}</span>
            <div>{member.branch_access && branchQuery.isSuccess ? <BranchAccessSummary value={member.branch_access} branches={activeBranches} /> : "—"}</div>
            <span className={member.is_active ? "text-platforma-success" : "text-platforma-subtle"}>{t(member.is_active ? "settings.active" : "settings.inactive")}</span>
            <ChevronRight aria-hidden="true" className="hidden text-platforma-subtle md:block" size={16} />
          </button>)}
          {!filtered.length && <p className="py-8 text-center text-sm text-platforma-subtle">{t(search.trim() ? "settings.redesign.noMatches" : "settings.teamEmpty")}</p>}
        </div>}
      </>}
      {tab === "invitations" && canManageTeam && <>
        <SettingsQueryState queries={[invitations]} />
        {!invitations.isError && <div className="divide-y divide-platforma-border">
          {(invitations.data || []).map(invitation => <div key={invitation.id} className="flex flex-wrap items-center justify-between gap-3 py-4">
            <div className="min-w-0"><p className="text-sm font-semibold">{invitation.full_name || invitation.email}</p><p className="mt-1 break-all text-xs text-platforma-subtle">{invitation.email} · {invitationRoleName(invitation)} · {t(`status.${invitation.status}`)}</p></div>
            {invitationActions(invitation)}
          </div>)}
          {invitations.isSuccess && !invitations.data?.length && <p className="py-8 text-sm text-platforma-subtle">{t("settings.noInvites")}</p>}
        </div>}
      </>}
      {!dental && tab === "departments" && <>
        <SettingsQueryState queries={[departments]} />
        {canManageTeam && <form onSubmit={event => { event.preventDefault(); if (departmentName.trim()) departmentMutation.mutate(); }} className="space-y-3">
          <div className="flex flex-wrap items-end gap-3">
            <div className="min-w-0 flex-1"><Input label={t("settings.redesign.name")} value={departmentName} disabled={departmentMutation.isPending} required onChange={event => { setDepartmentName(event.target.value); departmentMutation.reset(); }} /></div>
            <Button type="submit" isLoading={departmentMutation.isPending}>{t("settings.add")}</Button>
          </div>
          <SettingsFeedback error={departmentMutation.error} saved={departmentMutation.isSuccess} />
        </form>}
        {!departments.isError && <div className="divide-y divide-platforma-border">{(departments.data || []).map(department => <div key={department.id} className="flex items-center justify-between gap-3 py-4 text-sm"><span className="font-semibold">{department.name}</span><span className="text-platforma-subtle">{department.members_count || 0} {t("settings.members")}</span></div>)}</div>}
        {departments.isSuccess && !departments.data?.length && <p className="py-4 text-sm text-platforma-subtle">{t("settings.noDepartments")}</p>}
      </>}
    </div>}
    {!dental && inviteOpen && <div data-testid="invitation-dialog" className="space-y-4 p-4 sm:p-5">
      {createdInvite ? <div className="space-y-4"><p role="status" className="text-base font-semibold text-platforma-success">{t("settings.inviteCreatedTitle")}</p><p className="break-all text-sm">{createdInvite.email} · {invitationRoleName(createdInvite)} · {t(`status.${createdInvite.status}`)}</p>
        {createdInvite.branch_access && <BranchAccessSummary value={createdInvite.branch_access} branches={activeBranches} />}
        {invitationActions(createdInvite)}</div> : <form id="settings-invitation-form" onSubmit={submitInvitation}>
        {duplicateInviteHint}
        <fieldset disabled={!canManageTeam || inviteMutation.isPending} className="grid items-start gap-6 md:grid-cols-[minmax(0,0.85fr)_minmax(0,1.15fr)]">
          <div className="min-w-0 space-y-4">
          <Input label={t("settings.fullName")} name="full_name" value={inviteForm.full_name} error={inviteErrors.full_name?.join(" ")} onChange={event => setInviteForm({ ...inviteForm, full_name: event.target.value })} />
          <Input label={t("settings.loginEmail")} type="email" name="email" required value={inviteForm.email} error={inviteErrors.email?.join(" ")} onChange={event => setInviteForm({ ...inviteForm, email: event.target.value })} />
          <SettingsQueryState queries={[teamRoles]} />
          <Select label={t(dental ? "settings.redesign.crmRole" : "settings.role")} value={inviteForm.role} error={inviteErrors.role?.join(" ")} options={editableTeamRoleOptions} onChange={event => { setInviteForm({ ...inviteForm, role: event.target.value as BusinessMembershipSummary["role"] }); }} />
          {inviteTemplates.length > 0 && <Select label={t("settings.redesign.inviteTemplates")} value={inviteTemplate ? String(inviteTemplate.id) : ""}
            options={[{ value: "", label: t("settings.redesign.noInviteTemplate") }, ...inviteTemplates.map(role => ({ value: String(role.id), label: role.name }))]}
            onChange={event => setInviteTemplateId(event.target.value)} />}
          <p className="text-sm leading-6 text-platforma-subtle sm:col-span-2">{t("invite.emailHelp")}</p>
          </div>
          <div className="min-w-0 border-t border-platforma-border pt-4 md:border-l md:border-t-0 md:pl-6 md:pt-0">
            <div className="mb-2 flex flex-wrap items-center justify-between gap-2"><h3 className="text-sm font-bold">{t("settings.redesign.rolePreview")}</h3>{!dental && <Button variant="ghost" type="button" disabled={!inviteRole} onClick={() => configureRole(inviteRole?.id)}>{t("invite.configureSharedRole")}</Button>}</div>
            {!dental && <p className="mb-3 text-xs leading-5 text-platforma-subtle">{t("invite.sharedRoleHelp")}</p>}
            {!teamRoles.isLoading && !teamRoles.isError && <RoleAccessPreview role={inviteRole} baseRole={inviteBaseRole} />}
          </div>
        </fieldset>
      </form>}
      {inviteFooter}
    </div>}
    <Dialog open={memberOpen} onClose={closeMember} title={memberTitle} size="lg"
      mobileFullScreen closeOnBackdrop={false} footer={<div className="flex flex-wrap items-center justify-end gap-3">
        <div className="mr-auto">{memberFeedback}</div>{memberActions}
      </div>}>{memberContent}</Dialog>
  </SettingsSection>;
}
