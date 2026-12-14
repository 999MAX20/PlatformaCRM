import { useCrmConfirm } from "../../components/actions/useCrmConfirm";
import { Fragment, useContext, useEffect, useImperativeHandle, useRef, useState, type Ref, type ReactNode } from "react";
import { createPortal } from "react-dom";
import { ClinicalPageSlots } from "./clinicalPageSlots";
import { AppointmentExamOverview } from "./AppointmentExamOverview";
import { AppointmentTreatmentTable } from "./AppointmentTreatmentTable";
import { Modal } from "../../components/ui/Modal";
import axios from "axios";
import { clinicalFields, medicalClinicalApi, type AppointmentClinicalContext, type ClinicalContent, type ClinicalField } from "../../api/medicalClinical";
import { getApiErrorMessage } from "../../api/client";
import { Button } from "../../components/ui/Button";
import { ClinicalSectionInput } from "./ClinicalSectionInput";
import { Form057VisitFields } from "./documents/Form057VisitFields";
import { Form058ChildExamFields } from "./documents/Form058ChildExamFields";
import { Form057PreventionFields, Form057PreventionRead } from "./documents/Form057PreventionFields";
import { Form057CourseFields, Form057CourseRead } from "./documents/Form057CourseFields";
import { Form057OrthodonticFields } from "./documents/Form057OrthodonticFields";
import { Form057ProstheticFields } from "./documents/Form057ProstheticFields";
import { EncounterCompletion } from "./EncounterCompletion";
import { ClinicalFollowUp } from "./ClinicalFollowUp";
import { ClinicalFollowUpResults } from "./ClinicalFollowUpResults";
import { ErrorState, LoadingState } from "../../components/ui/StateViews";
import { useI18n } from "../../lib/i18n";
import { useUnsavedEntryWarning } from "../auth/useUnsavedEntryWarning";

import { ActiveExam } from "../dentalWorkspace/ActiveExam";
import { VisitScope } from "../dentalWorkspace/VisitScope";

export type ClinicalDraftControl = { save: () => Promise<boolean>; isPending: () => boolean; isDirty: () => boolean };

export function ClinicalDraftForm({ context, onDirty, onDenied, onReload, onCompleted, draftControl, view = "encounter", pageLayout = false, chart, orders, extra, interactionBlocked = false, onOpenDocuments, canCreateDocument = false, saveErrorInDialog }: {
  canCreateDocument?: boolean;
  onOpenDocuments?: (create?: boolean | number) => void;
  saveErrorInDialog: boolean;
  pageLayout?: boolean; chart?: ReactNode; orders?: ReactNode; extra?: ReactNode; interactionBlocked?: boolean;
  view?: "encounter" | "plan"; onCompleted: (versionId: number) => void;
  draftControl: Ref<ClinicalDraftControl>;
  context: AppointmentClinicalContext; onDirty: (value: boolean) => void; onDenied: (cause: unknown) => void; onReload: () => void;
}) {
  const confirmCrm = useCrmConfirm();
  const { t } = useI18n();
  const slots = useContext(ClinicalPageSlots);
  const page = useContext(VisitScope);
  const dental = page && pageLayout && view === "encounter";
  const current = useRef<ClinicalContent>({});
  const [opened, setOpened] = useState(false);
  const [jump, setJump] = useState<{ field: ClinicalField } | null>(null);
  const form = useRef<HTMLFormElement & HTMLDivElement>(null);
  const FormRoot = pageLayout ? "div" : "form";
  const [content, setContent] = useState<ClinicalContent>({});
  const [baseline, setBaseline] = useState<ClinicalContent>({});
  const [revision, setRevision] = useState(context.encounter!.revision);
  const [versionId, setVersionId] = useState(context.encounter!.version_id);
  const [loading, setLoading] = useState(true);
  const [loaded, setLoaded] = useState(false);
  const [pending, setPending] = useState(false);
  const [error, setError] = useState<unknown>(null);
  const [refresh, setRefresh] = useState(0);
  const [saved, setSaved] = useState(false);
  const [conflict, setConflict] = useState(false);
  const [followUp, setFollowUp] = useState(false);
  const [completion, setCompletion] = useState(false);
  const completionButton = useRef<HTMLButtonElement>(null);
  const followUpButton = useRef<HTMLButtonElement>(null);
  const workflowClose = useRef<{ close: () => void }>(null);
  const saving = useRef(false);
  const dirtyNow = useRef(false);
  const request = useRef<{ fingerprint: string; key: string } | null>(null);
  const controller = useRef(new AbortController());
  const dirty = JSON.stringify(content) !== JSON.stringify(baseline);
  function changeSection(next: ClinicalContent) {
    current.current = next;
    dirtyNow.current = JSON.stringify(next) !== JSON.stringify(baseline);
    setContent(next);
    setSaved(false);
  }
  const update = dental ? page.revision : undefined;
  const edited = dental ? page.edited : undefined;
  useEffect(() => { update?.(loaded ? revision : null); }, [update, loaded, revision]);
  useEffect(() => { edited?.(dirty); }, [edited, dirty]);
  useEffect(() => () => { update?.(null); edited?.(false); }, [edited, update]);
  useUnsavedEntryWarning(dirty || opened);
  useEffect(() => onDirty(dirty || opened || followUp || completion || pending), [dirty, opened, followUp, completion, pending, onDirty]);
  useEffect(() => {
    const active = new AbortController(); controller.current = active;
    setLoading(true); setError(null);
    medicalClinicalApi.version(context.encounter!.version_id, { business_id: context.business_id,
      patient_id: context.patient.id, appointment_id: context.appointment.id }, active.signal)
      .then(value => { if (!active.signal.aborted) { dirtyNow.current = false; current.current = value.content; setContent(value.content); setBaseline(value.content); setRevision(value.revision); setVersionId(context.encounter!.version_id); setConflict(false); setLoaded(true); } })
      .catch(cause => { if (!active.signal.aborted) {
        if (axios.isAxiosError(cause) && [401, 403].includes(cause.response?.status ?? 0)) onDenied(cause);
        else setError(cause);
      } })
      .finally(() => { if (!active.signal.aborted) setLoading(false); });
    return () => active.abort();
  }, [context, refresh]); // Context changes remount the clinical scope through the parent.
  useImperativeHandle(draftControl, () => ({ save, isPending: () => saving.current || opened || followUp || completion, isDirty: () => dirtyNow.current }));
  async function save(): Promise<boolean> {
    if (saving.current || opened || followUp || conflict || interactionBlocked || !loaded || !context.actions.save_draft) return false;
    if (form.current) {
      const invalid = form.current.querySelector<HTMLInputElement | HTMLTextAreaElement | HTMLSelectElement>("input:invalid, textarea:invalid, select:invalid");
      if (invalid) { const details = invalid.closest("details"); if (details) details.open = true; invalid.reportValidity(); return false; }
    }
    if (!dirty) return true;
    saving.current = true;
    const payload = { business_id: context.business_id, patient_id: context.patient.id, expected_revision: revision, content };
    const fingerprint = JSON.stringify(payload);
    if (request.current?.fingerprint !== fingerprint) request.current = { fingerprint, key: crypto.randomUUID() };
    setPending(true); setError(null); setSaved(false);
    const signal = controller.current.signal;
    try {
      const result = await medicalClinicalApi.saveDraft(context.encounter!.id, payload, request.current.key, signal);
      if (!signal.aborted) {
        const newer = current.current !== content && JSON.stringify(current.current) !== JSON.stringify(content);
        dirtyNow.current = newer;
        setRevision(result.revision); setVersionId(result.version_id); setBaseline(content); setSaved(true);
        request.current = null;
        return !newer;
      }
    } catch (cause) {
      if (!signal.aborted) {
        const status = axios.isAxiosError(cause) ? cause.response?.status : undefined;
        if (status === 401 || status === 403) onDenied(cause);
        else { setError(cause); if (status === 409) setConflict(true); }
      }
    } finally { saving.current = false; if (!signal.aborted) setPending(false); }
    return false;
  }
  if (loading) return <LoadingState />;
  if (!loaded) return <ErrorState message={getApiErrorMessage(error)} action={<Button size="lg" variant="secondary" onClick={() => setRefresh(value => value + 1)}>{t("common.retry")}</Button>} />;
  const completionPanel = completion && context.actions.complete ? <EncounterCompletion closeControl={pageLayout ? workflowClose : undefined} context={context} onCompleted={onCompleted} onDenied={onDenied}
    draft={dental ? { content, revision, dirty, saving: pending, conflict, error: error ? getApiErrorMessage(error) : undefined,
      save, reload: onReload } : undefined}
    onOpenDocuments={onOpenDocuments && (target => {
      setCompletion(false);
      if (dental) requestAnimationFrame(() => onOpenDocuments(target));
      else onOpenDocuments(target);
    })} onBack={field => {
    setCompletion(false);
    if (dental && field) { setJump({ field }); return; }
    requestAnimationFrame(() => {
      const input = field && form.current?.querySelector<HTMLTextAreaElement>(`[data-clinical-field="${field}"]`);
      if (input) { input.focus({ preventScroll: true }); input.scrollIntoView({ block: "center" }); }
      else completionButton.current?.focus();
    });
    }} /> : null;
  const followUpScope = { business_id: context.business_id, patient_id: context.patient.id, encounter_id: context.encounter!.id };
  const followUpPanel = followUp ? <ClinicalFollowUp closeControl={pageLayout ? workflowClose : undefined}
    scope={followUpScope} revision={revision} onReload={() => { setFollowUp(false); onReload(); }} onDenied={onDenied} onClose={() => {
    setFollowUp(false); requestAnimationFrame(() => followUpButton.current?.focus());
    }} /> : null;
  if (!pageLayout && completionPanel) return completionPanel;
  if (!pageLayout && followUpPanel) return followUpPanel;
  const followUpResults = context.actions.save_draft ? <details open={pageLayout ? undefined : true} className="appointment-follow-up"><summary hidden={!pageLayout}>{t("medical.reception.results")}</summary><ClinicalFollowUpResults scope={followUpScope} onDenied={onDenied} unsaved={dirty || pending} /></details> : null;
  const saveAction = context.actions.save_draft ? <Button type={pageLayout ? "button" : "submit"} onClick={pageLayout ? () => void save() : undefined} size="lg" isLoading={pending} disabled={!dirty || conflict || interactionBlocked}>{t(pageLayout ? "common.save" : "medical.clinical.save")}</Button> : null;
  const completionAction = context.actions.complete && view === "encounter" ? <Button ref={completionButton} type="button" size="lg" variant={pageLayout ? "primary" : "secondary"}
    disabled={pending || dirty || conflict || interactionBlocked} onClick={() => setCompletion(true)}>{t("medical.completion.title")}</Button> : null;
  const workflowActions = <>{pageLayout && !dental && completionAction}
      {onOpenDocuments && canCreateDocument && context.actions.save_draft && view === "encounter" ? <Button id="appointment-create-document" type="button" size="lg" variant="secondary"
        disabled={pending || dirty || interactionBlocked} onClick={() => onOpenDocuments(true)}>{t("medical.documents.create")}</Button> : null}
      {context.actions.save_draft ? <Button ref={followUpButton} type="button" size="lg" variant="secondary"
        disabled={pending || dirty || conflict || interactionBlocked} title={dirty ? t("medical.plan.saveBeforeBooking") : undefined}
        onClick={() => setFollowUp(true)}>{t("medical.reception.request")}</Button> : null}
      {!pageLayout && completionAction}</>;
  const feedback = (
    <div className={pageLayout ? "appointment-save-feedback" : "sticky top-0 z-10 flex flex-wrap items-center justify-between gap-3 border-b border-platforma-border bg-surface-card py-3"}>
      {!pageLayout && <h2 className="text-base font-semibold">{t(view === "plan" ? "medical.clinical.plan" : "medical.clinical.note")}</h2>}
      {pageLayout && slots?.save ? createPortal(saveAction, slots.save) : saveAction}
      {pageLayout && slots?.completion ? createPortal(workflowActions, slots.completion) : workflowActions}
      {saved ? <p role="status" className="w-full text-sm">{t("common.saved")}</p> : null}
      {pageLayout && dirty && <p role="status">{t("medical.page.unsaved")}</p>}
      {error && !saveErrorInDialog ? <div className="w-full"><ErrorState error={error} message={conflict ? t("medical.clinical.conflict") : undefined} /></div> : null}
      {conflict ? <Button type="button" size="lg" variant="secondary" onClick={async () => {
        if (!dirty || (await confirmCrm(t("medical.clinical.discard")))) onReload();
      }}>{t("medical.clinical.reload")}</Button> : null}
    </div>
  );
  function reports(content: ClinicalContent, change: (value: ClinicalContent) => void) {
    return <>
      <Form058ChildExamFields content={content} disabled={pending || interactionBlocked || conflict}
        onChange={context.actions.save_draft ? change : undefined} />
      <Form057VisitFields content={content} disabled={pending || interactionBlocked || conflict}
        onChange={context.actions.save_draft ? change : undefined} />
      {context.actions.save_draft
        ? <Form057PreventionFields context={context} content={content} disabled={pending || interactionBlocked || conflict}
          onChange={change} />
        : <Form057PreventionRead content={content} />}
      {context.actions.save_draft
        ? <Form057CourseFields context={context} content={content} disabled={pending || interactionBlocked || conflict}
          onChange={change} />
        : <Form057CourseRead content={content} />}
      <Form057OrthodonticFields content={content} disabled={pending || interactionBlocked || conflict}
        onChange={context.actions.save_draft ? change : undefined} />
      <Form057ProstheticFields content={content} disabled={pending || interactionBlocked || conflict}
        onChange={context.actions.save_draft ? change : undefined} />
    </>;
  }
  if (dental) return <div className="pv-slot" ref={form}>
    <ActiveExam context={context} content={content} baseline={baseline} change={changeSection} save={save}
      dirty={dirty} saved={saved} revision={revision} versionId={versionId} conflict={conflict}
      blocked={interactionBlocked || completion || followUp} pending={pending} onEditor={setOpened} jump={jump}
      error={error && !saveErrorInDialog ? getApiErrorMessage(error) : undefined} reload={onReload}
      chart={chart} startCompletion={() => setCompletion(true)} orders={orders} onDenied={onDenied}
      reports={reports} extra={<>
        {extra}
        {(context.actions.save_draft || canCreateDocument) && <details className="block-ui">
          <summary>{t("dental.page.moreExam")}</summary>
          <div className="pv-native space-y-3"><div className="flex flex-wrap gap-2">{workflowActions}</div>
            {followUpResults}</div>
        </details>}
      </>} />
    {completionPanel}
    {pageLayout && <Modal open={followUp} title={t("medical.reception.request")} onClose={() => workflowClose.current?.close()}
      closeOnBackdrop={false} size="md" className="[&>header]:h-auto [&>header]:min-h-16 [&>header]:py-3 [&>header>h2]:whitespace-normal">
      {followUpPanel}
    </Modal>}
  </div>;
  return <FormRoot ref={form} autoComplete="off" className={pageLayout ? "appointment-clinical-form space-y-4" : "space-y-4"} onInvalidCapture={event => { const details = (event.target as HTMLElement).closest("details"); if (details) details.open = true; }} onSubmit={event => { if (event.target !== event.currentTarget) return; event.preventDefault(); void save(); }}>
    {pageLayout && slots?.context ? createPortal(feedback, slots.context) : feedback}
    {!context.actions.save_draft ? <p role="status" className="text-sm text-platforma-subtle">{t("medical.clinical.readOnly")}</p> : null}
    {pageLayout ? <AppointmentExamOverview content={content} chart={chart} startedAt={context.encounter?.started_at}
      inProgress={context.readiness === "in_progress"} onChange={changeSection}
      treatment={<AppointmentTreatmentTable context={context} versionId={dirty || pending || conflict ? undefined : versionId} content={content}
        onChange={changeSection} onDenied={onDenied} disabled={pending || interactionBlocked} readOnly={!context.actions.save_draft || conflict} />}
      renderField={(field, value, change) => <ClinicalSectionInput compact field={field} content={value} onChange={change} disabled={pending || interactionBlocked} readOnly={!context.actions.save_draft || conflict} visitLayout
        label={field === "anamnesis" ? t("medical.page.presentIllness") : field === "examination" ? t("medical.page.externalExam") : undefined}
        bookingAccess={{ context, revision, onReload, onDenied, unsaved: dirty || JSON.stringify(value) !== JSON.stringify(content) }}
        planAccess={{ scope: { business_id: context.business_id, patient_id: context.patient.id, encounter_id: context.encounter!.id, appointment_id: context.appointment.id }, onDenied }} />}
    /> : [...clinicalFields].filter(field => view !== "plan" || field === "plan").map(field => {
      const input = <ClinicalSectionInput compact={pageLayout} field={field} content={content}
      bookingAccess={{ context, revision, onReload, onDenied, unsaved: dirty }}
      planAccess={{ scope: { business_id: context.business_id, patient_id: context.patient.id,
        encounter_id: context.encounter!.id, appointment_id: context.appointment.id }, onDenied }}
      disabled={pending} readOnly={!context.actions.save_draft || conflict}
      onChange={changeSection} />;
      const secondary = pageLayout && ["anamnesis", "allergies", "contraindications", "examination", "diagnosis", "epicrisis"].includes(field);
      return <Fragment key={field}>{secondary ? <details className="appointment-secondary-field"><summary>{t(`medical.clinical.${field}`)}{content[field] ? <span>{content[field]}</span> : null}</summary>{input}</details> : input}
        {field === "complaints" && view === "encounter" ? chart : null}</Fragment>;
    })}
    {view === "encounter" && reports(content, changeSection)}
    {followUpResults}
    {pageLayout && <Modal open={Boolean(completionPanel)} title={t("medical.completion.title")} onClose={() => workflowClose.current?.close()} closeOnBackdrop={false} size="sm" className="appointment-completion-modal">{completionPanel}</Modal>}
    {pageLayout && <Modal open={followUp} title={t("medical.reception.request")} onClose={() => workflowClose.current?.close()}
      closeOnBackdrop={false} size="md" className="[&>header]:h-auto [&>header]:min-h-16 [&>header]:py-3 [&>header>h2]:whitespace-normal">
      {followUpPanel}
    </Modal>}
  </FormRoot>;
}
