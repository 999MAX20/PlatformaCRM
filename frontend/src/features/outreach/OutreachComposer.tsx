import { ArrowLeft, ArrowRight, Pencil } from "lucide-react";
import { useRef, useState } from "react";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";

import { getApiFieldErrors } from "../../api/client";
import { outreachWorkspaceApi, type ServiceCampaign, type WorkspaceAudience, type WorkspaceDraft, type WorkspaceMessagePreview } from "../../api/outreach";
import { DraftGuard } from "../../components/actions/DraftGuard";
import { MessageTemplateVariables } from "../../components/forms/MessageTemplateControls";
import { Badge } from "../../components/ui/Badge";
import { Button } from "../../components/ui/Button";
import { Card, CardBody, CardHeader } from "../../components/ui/Card";
import { Input } from "../../components/ui/Input";
import { Dialog } from "../../components/ui/Overlay";
import { Select } from "../../components/ui/Select";
import { ErrorState, LoadingState } from "../../components/ui/StateViews";
import { Textarea } from "../../components/ui/Textarea";
import { useDebouncedValue } from "../../hooks/useDebouncedValue";
import { todayISO } from "../../lib/format";
import { useI18n } from "../../lib/i18n";
import { hasPermission } from "../../lib/permissions";
import type { Id } from "../../types";
import { useAuth } from "../auth/AuthProvider";
import { OutreachAudience, type AudienceFilters } from "./OutreachAudience";
import { OutreachMessagePreview, OutreachMessageReview } from "./OutreachMessagePreview";
import { OutreachPatientDrawer } from "./OutreachPatientDrawer";

const steps = ["audience", "message", "review"] as const;
const reasonKeys = ["opted_out", "missing_number", "duplicate"] as const;
type ReviewedCampaign = { ids: number[]; revision: string; messageRevision: string };
type LaunchConfirmation = { reviewed: ReviewedCampaign; excluded: number; preview: WorkspaceMessagePreview };

export function OutreachComposer({ business, userId, campaign, onClose, onLaunch }:
  { business: { id: Id; name: string }; userId: Id; campaign?: ServiceCampaign; onClose: () => void; onLaunch: (id: Id) => void }) {
  const { t } = useI18n();
  const { user } = useAuth();
  const cache = useQueryClient();
  const [saved, setSaved] = useState(campaign);
  const [draft, setDraft] = useState<WorkspaceDraft>(() => ({
    name: campaign?.name ?? "", message_text: campaign?.message_text ?? "",
    client_ids: campaign?.draft_client_ids ?? [], template: campaign?.template ? Number(campaign.template) : null,
  }));
  const [dirty, setDirty] = useState(false);
  const navigatingAfterSave = useRef(false);
  const [step, setStep] = useState(0);
  const [launchConfirmation, setLaunchConfirmation] = useState<LaunchConfirmation>();
  const [previewRecipient, setPreviewRecipient] = useState<number>();
  const stepHeading = useRef<HTMLHeadingElement>(null);
  const textarea = useRef<HTMLTextAreaElement>(null);
  const [filters, setFilters] = useState<AudienceFilters>({ term: "", branch: "", tag: "", segment: "", source: "", page: 1,
    lastVisit: { from: "", to: "" }, lastCampaign: { from: "", to: "" } });
  const [patientOpen, setPatientOpen] = useState(false);
  const [patientForm, setPatientForm] = useState({ dirty: false, pending: false });
  const [patientFocus, setPatientFocus] = useState<{ id: Id; created: boolean }>();
  const canAddPatient = hasPermission(user, business.id, "clients", "create");
  const canViewAppointments = hasPermission(user, business.id, "appointments");
  const term = useDebouncedValue(filters.term.trim());
  const choices = useQuery({ queryKey: ["outreach-choices", userId, business.id], queryFn: () => outreachWorkspaceApi.choices(business.id) });
  const lookup = {
    client: patientFocus?.id, q: patientFocus ? "" : term, page: patientFocus ? 1 : filters.page,
    branch: !patientFocus && canViewAppointments && filters.branch ? Number(filters.branch) : undefined,
    tag: !patientFocus && filters.tag ? Number(filters.tag) : undefined,
    segment: !patientFocus && filters.segment ? Number(filters.segment) : undefined,
    source: !patientFocus && filters.source ? filters.source : undefined,
    last_visit_from: !patientFocus && canViewAppointments ? filters.lastVisit.from || undefined : undefined,
    last_visit_to: !patientFocus && canViewAppointments ? filters.lastVisit.to || undefined : undefined,
    last_campaign_from: !patientFocus ? filters.lastCampaign.from || undefined : undefined,
    last_campaign_to: !patientFocus ? filters.lastCampaign.to || undefined : undefined,
    client_ids: draft.client_ids, template: draft.template,
  };
  const audienceQuery = useQuery({ queryKey: ["outreach-audience", userId, business.id, lookup],
    queryFn: ({ signal }) => outreachWorkspaceApi.audience(business.id, lookup, signal),
    placeholderData: (data, previous) => {
      const prior = previous?.queryKey[3] as typeof lookup | undefined;
      return previous?.queryKey[1] === userId && previous?.queryKey[2] === business.id && prior
        && prior.client === lookup.client && prior.q === lookup.q && prior.page === lookup.page && prior.branch === lookup.branch
        && prior.tag === lookup.tag && prior.segment === lookup.segment && prior.source === lookup.source
        && prior.last_visit_from === lookup.last_visit_from && prior.last_visit_to === lookup.last_visit_to
        && prior.last_campaign_from === lookup.last_campaign_from && prior.last_campaign_to === lookup.last_campaign_to ? data : undefined;
    },
  });
  const contactPage = audienceQuery.isError ? undefined : audienceQuery.data;
  const audience = audienceQuery.isPlaceholderData ? undefined : contactPage;
  const eligible = audience?.selected.filter(({ reason }) => !reason) ?? [];
  const activeStep = steps[step];
  const availableChoices = choices.isError ? undefined : choices.data;
  const template = availableChoices?.templates.find(({ id }) => id === draft.template);
  const text = draft.message_text;
  const debouncedText = useDebouncedValue(text);
  const recipient = eligible.find(({ id }) => id === previewRecipient)?.id ?? eligible[0]?.id ?? null;
  const previewInput = { client_ids: draft.client_ids, template: draft.template, message_text: debouncedText, recipient };
  const previewEnabled = activeStep !== "audience" && Boolean(audience) && debouncedText === text;
  const previewQuery = useQuery({
    queryKey: ["outreach-message-preview", userId, business.id, activeStep, audience?.audience_revision, previewInput],
    queryFn: ({ signal }) => outreachWorkspaceApi.messagePreview(business.id, previewInput, signal),
    enabled: previewEnabled,
    gcTime: 0,
  });
  const preview = previewEnabled && !previewQuery.isError && !previewQuery.isFetching ? previewQuery.data : undefined;
  const previewLoading = !audienceQuery.isError && (!previewEnabled || previewQuery.isFetching || previewQuery.isPending);

  function change(patch: Partial<WorkspaceDraft>) {
    setDraft((current) => ({ ...current, ...patch }));
    setDirty(true);
    mutation.reset();
  }
  function goTo(next: number) {
    setStep(next);
    requestAnimationFrame(() => stepHeading.current?.focus());
  }
  function addedPatient(id: Id) {
    setPatientFocus({ id, created: true });
    setPatientOpen(false);
    void cache.invalidateQueries({ queryKey: ["clients"] });
    void cache.invalidateQueries({ queryKey: ["outreach-audience", userId, business.id] });
  }
  async function chooseExistingPatient(id: Id) {
    const result = await outreachWorkspaceApi.audience(business.id, {
      q: "", page: 1, client: id, client_ids: draft.client_ids, template: draft.template,
    });
    const patient = result.clients.find((contact) => contact.id === id);
    if (patient && !patient.reason && !draft.client_ids.includes(id) && draft.client_ids.length < result.limit) {
      change({ client_ids: [...draft.client_ids, id] });
    }
    setPatientFocus({ id, created: false });
    setPatientOpen(false);
  }
  const mutation = useMutation({ mutationFn: async (reviewed: ReviewedCampaign | null) => {
    const current = saved && !dirty ? saved : await outreachWorkspaceApi.save(business.id, {
      ...draft, message_text: text, name: draft.name.trim() || t("outreach.defaultCampaignName"),
    }, saved);
    setSaved(current);
    setDirty(false);
    void cache.invalidateQueries({ queryKey: ["outreach-workspace", userId, business.id] });
    if (reviewed) await outreachWorkspaceApi.launch(current, reviewed);
    return { id: current.id, launched: reviewed !== null };
  }, onSuccess: ({ id, launched }) => {
    void cache.invalidateQueries({ queryKey: ["outreach-campaign", userId, business.id, id] });
    void cache.invalidateQueries({ queryKey: ["outreach-workspace", userId, business.id] });
    navigatingAfterSave.current = true;
    if (launched) onLaunch(id); else onClose();
  }, onError: () => {
    void audienceQuery.refetch();
    void choices.refetch();
    if (previewEnabled) void previewQuery.refetch();
  } });
  const errors = mutation.isError ? getApiFieldErrors(mutation.error) : {};
  const verifying = audienceQuery.isFetching || choices.isPending;
  const unavailable = Boolean(audience?.unavailable_ids.length);
  const canLaunch = !verifying && !choices.isError && !unavailable && eligible.length > 0
    && Boolean(preview?.message_revision) && preview?.audience_revision === audience?.audience_revision;

  function openLaunchConfirmation() {
    if (!canLaunch || !audience || !preview?.message_revision) return;
    const reviewed = { ids: eligible.map(({ id }) => id), revision: audience.audience_revision, messageRevision: preview.message_revision };
    setLaunchConfirmation({ reviewed, preview, excluded: draft.client_ids.length - eligible.length });
  }

  const confirmationCurrent = canLaunch && launchConfirmation?.reviewed.messageRevision === preview?.message_revision;
  const removeRecipients = (ids: number[]) => change({ client_ids: draft.client_ids.filter((id) => !ids.includes(id)) });

  return <div className="min-w-0 space-y-3">
    <DraftGuard dirty={dirty || patientForm.dirty} pending={mutation.isPending || patientForm.pending} saved={navigatingAfterSave} />
    <div className="flex min-w-0 flex-wrap items-end justify-between gap-x-5 gap-y-3">
      <div className="min-w-0 flex-[1_1_22rem]">
        <Button size="sm" variant="ghost" className="-ms-2" onClick={onClose} disabled={mutation.isPending}>
          <ArrowLeft size={16} aria-hidden="true" />{t("outreach.workspace.backToCampaigns")}
        </Button>
        <div className="flex min-w-0 flex-wrap items-center gap-2">
          <h2 className="sr-only">{draft.name.trim() || t("outreach.defaultCampaignName")}</h2>
          <div className="w-full max-w-md min-w-0 flex-1">
            <Input aria-label={t("outreach.nameLabel")} placeholder={t("outreach.defaultCampaignName")} maxLength={180}
              value={draft.name} error={errors.name?.[0]} disabled={mutation.isPending}
              rightIcon={<Pencil size={16} aria-hidden="true" className="pointer-events-none text-platforma-subtle" />}
              className="min-h-12 text-xl font-semibold placeholder:text-platforma-text sm:text-2xl"
              onChange={(event) => change({ name: event.target.value })} />
          </div>
          <Badge variant="neutral">{t("outreach.status.draft")}</Badge>
        </div>
      </div>
      <ol className="flex max-w-full flex-wrap items-center gap-1 text-sm" aria-label={t("outreach.workspace.steps")}>
        {steps.map((item, index) => <li key={item} aria-current={step === index ? "step" : undefined}>
          {index < step ? <Button variant="ghost" size="sm" disabled={mutation.isPending} onClick={() => goTo(index)}>
            {index + 1}. {t(`outreach.workspace.${item}`)}
          </Button> : <span className={`block rounded-control px-3 py-2.5 ${step === index ? "bg-brand-50 font-semibold" : "text-platforma-subtle"}`}>
            {index + 1}. {t(`outreach.workspace.${item}`)}
          </span>}
        </li>)}
      </ol>
    </div>
    <h3 ref={stepHeading} tabIndex={-1} className="sr-only">{t(`outreach.workspace.${activeStep}`)}</h3>

    <fieldset disabled={mutation.isPending} className="grid min-w-0 items-start gap-4 lg:gap-6 lg:grid-cols-[minmax(0,1fr)_minmax(16rem,21rem)] xl:min-h-[21rem]">
      <div className="min-w-0 space-y-4">
        {choices.isError ? <ErrorState error={choices.error} onReadRetry={() => void choices.refetch()} /> : null}
        {audienceQuery.isError ? <ErrorState error={audienceQuery.error} onReadRetry={() => void audienceQuery.refetch()} /> : null}
        {activeStep === "audience" ? <>
          <OutreachAudience filters={filters} setFilters={setFilters} choices={availableChoices} audience={contactPage}
            today={todayISO()}
            selected={draft.client_ids} onSelect={(client_ids) => change({ client_ids })} limit={audience?.limit ?? 100}
            canViewAppointments={canViewAppointments} onAddPatient={canAddPatient ? () => setPatientOpen(true) : undefined}
            patientFocus={patientFocus} onClearPatientFocus={() => setPatientFocus(undefined)} />
          {audienceQuery.isPending ? <LoadingState /> : null}
        </> : null}
        {activeStep === "message" ? <Card variant="outlined">
          <CardHeader><h3 className="font-semibold">{t("outreach.workspace.message")}</h3></CardHeader>
          <CardBody className="space-y-3">
            <div className="grid items-start gap-3 sm:grid-cols-[minmax(0,1.5fr)_repeat(2,minmax(0,1fr))]">
              <Select label={t("outreach.whatsappTemplate")} value={draft.template ?? ""} error={errors.template?.[0]}
                options={[{ value: "", label: t("outreach.workspace.noTemplate") }, ...(availableChoices?.templates ?? []).map(({ id, name, language_code }) => ({ value: id, label: `${name} · ${language_code.toUpperCase()}` }))]}
                onChange={(event) => {
                  const next = availableChoices?.templates.find(({ id }) => id === Number(event.target.value));
                  change({ template: next?.id ?? null, message_text: next?.body ?? text });
                }} />
              <dl className="contents text-sm">
                <div><dt className="mb-2 font-semibold text-platforma-subtle">{t("outreach.workspace.sender")}</dt>
                  <dd className="flex min-h-11 min-w-0 items-center rounded-control border border-platforma-border bg-surface-muted px-3"><bdi dir="ltr">{preview?.sender?.number || "—"}</bdi></dd></div>
                <div><dt className="mb-2 font-semibold text-platforma-subtle">{t("outreach.workspace.templateCode")}</dt>
                  <dd className="flex min-h-11 min-w-0 items-center break-all rounded-control border border-platforma-border bg-surface-muted px-3">{preview?.template?.code || "—"}</dd></div>
              </dl>
            </div>
            <Textarea ref={textarea} label={t("outreach.messageText")} rows={3} maxLength={16384} value={text} readOnly={Boolean(template)}
              error={errors.message_text?.[0]} onChange={(event) => change({ message_text: event.target.value })} />
            {!template ? <MessageTemplateVariables inline names={["client_name"]} textarea={textarea} text={text}
              onChange={(message_text) => change({ message_text })} /> : null}
            {template && text !== template.body ? <Button variant="secondary" onClick={() => change({ message_text: template.body })}>
              {t("outreach.workspace.reloadTemplate")}
            </Button> : null}
          </CardBody>
        </Card> : null}
        {activeStep !== "audience" && previewQuery.isError ? <ErrorState error={previewQuery.error}
          onReadRetry={() => { void audienceQuery.refetch(); void previewQuery.refetch(); }} /> : null}
        {activeStep === "review" ? <>
          <OutreachMessageReview preview={preview} loading={previewLoading && !previewQuery.isError}
            onRecheck={() => void previewQuery.refetch()} />
          <AudienceSummary compact audience={audience} ids={draft.client_ids} onRemove={removeRecipients} />
        </> : null}
        {errors.message_revision?.length ? <p role="alert" className="rounded-control bg-surface-muted p-3 text-sm">
          {t("outreach.workspace.reviewChanged")}
        </p> : mutation.isError ? <ErrorState error={mutation.error} /> : null}
      </div>
      <aside className="min-w-0 space-y-4">
        {activeStep !== "audience" ? <OutreachMessagePreview preview={preview} eligible={eligible} recipient={recipient}
          onRecipient={setPreviewRecipient} loading={previewLoading} /> : null}
        {activeStep === "audience" ? <AudienceSummary audience={audience} ids={draft.client_ids} onRemove={removeRecipients} /> : null}
      </aside>
    </fieldset>

    <div data-mobile-notification-clearance className="flex flex-wrap items-center justify-between gap-3 border-t border-platforma-border pt-3">
      {step > 0 ? <Button variant="secondary" disabled={mutation.isPending} onClick={() => goTo(step - 1)}>{t("common.back")}</Button> : <div />}
      <div className="flex w-full flex-wrap justify-end gap-2 sm:w-auto">
        <Button variant="secondary" disabled={unavailable} isLoading={mutation.isPending} onClick={() => mutation.mutate(null)}>{t("outreach.workspace.saveDraft")}</Button>
        {activeStep === "review" ? <Button disabled={!canLaunch} isLoading={mutation.isPending} onClick={openLaunchConfirmation}>{t("outreach.workspace.launch")}</Button> : (
          <Button disabled={mutation.isPending || (step === 0 ? verifying || !eligible.length || unavailable : !text.trim())}
            onClick={() => goTo(step + 1)}>{t(activeStep === "audience" ? "outreach.workspace.toMessage" : "outreach.workspace.toReview")}<ArrowRight size={16} aria-hidden="true" /></Button>
        )}
      </div>
    </div>
    {patientOpen && canAddPatient ? <OutreachPatientDrawer businessId={business.id} formState={patientForm} setFormState={setPatientForm}
      onClose={() => setPatientOpen(false)} onCreated={addedPatient} onChoose={chooseExistingPatient} /> : null}
    {launchConfirmation ? <Dialog title={t("outreach.workspace.launchTitle")} open size="sm"
      onClose={() => setLaunchConfirmation(undefined)}
      footer={<div className="flex flex-wrap justify-end gap-2">
        <Button variant="secondary" onClick={() => setLaunchConfirmation(undefined)}>{t("common.back")}</Button>
        <Button disabled={!confirmationCurrent} onClick={() => {
          if (!confirmationCurrent) return;
          setLaunchConfirmation(undefined);
          mutation.mutate(launchConfirmation.reviewed);
        }}>{t("outreach.workspace.queueConfirm")}</Button>
      </div>}>
      <p className="mb-4 text-sm text-platforma-subtle">{t("outreach.workspace.launchConfirm", { count: launchConfirmation.reviewed.ids.length })}</p>
      <dl className="grid grid-cols-2 gap-3 text-sm">
        <div><dt className="text-platforma-subtle">{t("outreach.workspace.sender")}</dt>
          <dd className="font-semibold"><bdi dir="ltr">{launchConfirmation.preview.sender?.number}</bdi></dd></div>
        <div className="min-w-0"><dt className="text-platforma-subtle">{t("outreach.whatsappTemplate")}</dt>
          <dd className="break-words font-semibold">{launchConfirmation.preview.template?.name} · {launchConfirmation.preview.template?.language.toUpperCase()}</dd></div>
        <div><dt className="text-platforma-subtle">{t("outreach.workspace.excluded")}</dt>
          <dd className="font-semibold tabular-nums">{launchConfirmation.excluded}</dd></div>
      </dl>
      {!confirmationCurrent ? <p role="status" className="mt-4 text-sm">{t("outreach.workspace.reviewChanged")}</p> : null}
    </Dialog> : null}
  </div>;
}

function AudienceSummary({ audience, ids, onRemove, compact = false }: {
  audience?: WorkspaceAudience; ids: number[]; onRemove: (ids: number[]) => void; compact?: boolean;
}) {
  const { t } = useI18n();
  const allowed = audience?.selected.filter(({ reason }) => !reason).length;
  const selected = audience?.selected ?? [];
  return <Card variant="outlined" className="min-w-0" aria-label={t("outreach.workspace.recipients")}>
    <CardHeader><h3 className="font-semibold">{t("outreach.workspace.recipients")}</h3></CardHeader>
    <CardBody className="pt-2">
      <dl aria-live="polite" className={compact ? "grid grid-cols-3 gap-2 text-sm" : "divide-y divide-platforma-border text-sm"}>
        {[[t("outreach.workspace.selected"), ids.length], [t("outreach.workspace.allowed"), allowed ?? "–"],
          [t("outreach.workspace.excluded"), allowed === undefined ? "–" : ids.length - allowed]].map(([label, count]) => (
          <div key={label} className={compact ? "space-y-1" : "flex justify-between gap-2 py-2"}>
            <dt>{label}</dt><dd className="font-semibold tabular-nums">{count}</dd>
          </div>
        ))}
      </dl>
      {reasonKeys.map((reason) => {
        const count = selected.filter((client) => client.reason === reason).length;
        return count > 0 ? <p key={reason} className="text-sm text-platforma-subtle">{t(`outreach.workspace.reason.${reason}`)} · {count}</p> : null;
      })}
      {audience && ids.length >= audience.limit ? <p role="status" className="mt-2 text-sm text-platforma-subtle">{t("outreach.workspace.limit", { count: audience.limit })}</p> : null}
      {audience?.unavailable_ids.length ? <div className="mt-2 text-sm">
        <p>{t("outreach.workspace.unavailable", { count: audience.unavailable_ids.length })}</p>
        <Button variant="ghost" size="sm" onClick={() => onRemove(audience.unavailable_ids)}>{t("outreach.workspace.removeUnavailable")}</Button>
      </div> : null}
      {selected.length ? <details className="mt-2 border-t border-platforma-border pt-2">
        <summary className="platforma-focus-ring cursor-pointer text-sm font-semibold">{t("outreach.workspace.selectedContacts")}</summary>
        <ul className="mt-2 max-h-64 divide-y divide-platforma-border overflow-y-auto">
          {selected.map((client) => <li key={client.id} className="flex items-center justify-between gap-2 py-1 text-sm">
            <span className="min-w-0 break-words">{client.name}</span>
            <Button variant="ghost" size="sm" onClick={() => onRemove([client.id])} aria-label={`${t("outreach.workspace.remove")} ${client.name}`}>{t("outreach.workspace.remove")}</Button>
          </li>)}
        </ul>
      </details> : null}
      {!compact && audience ? <p className="mt-3 border-t border-platforma-border pt-3 text-sm text-platforma-subtle">
        {t(audience.channel_ready ? "outreach.workspace.channelConnected" : "outreach.workspace.channelUnavailable")}
      </p> : null}
    </CardBody>
  </Card>;
}
