import { useCrmConfirm } from "../../../components/actions/useCrmConfirm";
import { useQuery } from "@tanstack/react-query";
import { useSearchParams } from "react-router";
import { ArrowLeft, FileText } from "lucide-react";
import { DocumentReview } from "./DocumentReview";
import type { RoleFormControl } from "../roles/MedicalRoleCommand";
import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { medicalDocumentsApi as api, type DocumentAccess, type DocumentRow, type DocumentVersion, type DocumentScope, type DocumentListScope, type DocumentRevision, type HeadDocumentScope } from "../../../api/medicalDocuments";
import { medicalClinicalApi, type AppointmentClinicalContext, type ClinicalReadScope, type EncounterSummary } from "../../../api/medicalClinical";
import { getApiErrorMessage } from "../../../api/client";
import { Button } from "../../../components/ui/Button";
import { Modal } from "../../../components/ui/Modal";
import { ErrorState, LoadingState } from "../../../components/ui/StateViews";
import { useI18n } from "../../../lib/i18n";
import { formatDateTime } from "../../../lib/format";
import { localeByLanguage } from "../../calendar/calendarConstants";
import { useUnsavedEntryWarning } from "../../auth/useUnsavedEntryWarning";
import { medicalRoleDenied } from "../roles/useMedicalRolePage";
import type { RoleDraftState } from "../roles/MedicalRoleCommand";
import { DocumentEditor } from "./DocumentEditor";
import { DocumentPdf } from "./DocumentPdf";
import { DocumentSavedRules } from "./DocumentSavedRules";
import { DocumentIssuanceEntry } from "../DocumentIssuanceEntry";
import { PatientRecordPreview } from "../PatientRecordPreview";

type AppointmentIssuance = { clientId: number; branchId: number; encounterId: number };

export type DocumentCreationNavigation = { onBack: () => void; onSaved: () => void };

export function DocumentCreationPage({ context, navigation, onPending }: {
  context: AppointmentClinicalContext; navigation: DocumentCreationNavigation; onPending: (pending: boolean) => void;
}) {
  const { t } = useI18n();
  const [error, setError] = useState<unknown>(null);
  const [pending, setPending] = useState(false);
  const [searchParams, setSearchParams] = useSearchParams();
  const form058 = searchParams.get("form") === "058";
  const guard = useRef<RoleDraftState>({ dirty: false, pending: false });
  const scope = useMemo<DocumentScope>(() => ({ business_id: context.business_id, patient_id: context.patient.id,
    appointment_id: context.appointment.id, encounter_id: context.encounter!.id }), [context]);
  const onDraft = useCallback((state: RoleDraftState) => {
    setPending(state.pending); onPending(state.pending);
  }, [onPending]);
  return <div className="grid gap-4 xl:grid-cols-[minmax(max-content,1fr)_minmax(0,56rem)_minmax(0,1fr)]">
    <Button type="button" variant="ghost" className="self-start justify-self-start" disabled={pending} onClick={navigation.onBack}>
      <ArrowLeft size={18} aria-hidden />{t("medical.page.backToAppointment")}
    </Button>
    <section className="mx-auto w-full max-w-4xl min-w-0 space-y-5 rounded-card border border-platforma-border bg-surface-card p-4 sm:p-7">
      <h2 className="text-center text-xl font-semibold">{t("medical.documents.create")}</h2>
      <Button type="button" variant="secondary" disabled={pending} aria-pressed={form058}
        onClick={() => setSearchParams(params => {
          if (form058) params.delete("form");
          else params.set("form", "058");
          return params;
        }, { replace: true })}>{t(form058 ? "medical.documents.changeTemplate" : "medical.form058.title")}</Button>
      {form058 ? <PatientRecordPreview scope={{ business_id: scope.business_id, patient_id: scope.patient_id,
        appointment_id: context.appointment.id }} clientId={context.patient.client_id}
        returnTo={`/app/appointments/${context.appointment.id}?tab=document-new&form=058`}
        appointmentSource={{ encounterId: context.encounter!.id, appointmentId: context.appointment.id, branchId: context.appointment.branch_id,
          versionId: context.encounter!.version_id, finalized: context.encounter!.state === "finalized",
          startedAt: context.encounter!.started_at ?? context.appointment.start_at }} /> :
        error ? <ErrorState error={error} /> : <DocumentEditor scope={scope} version={null} previewOnly
        control={{ guard, onDraft, onSaved: navigation.onSaved, onDenied: setError }} />}
    </section>
  </div>;
}

type PreparedTemplate = { version_id: number; token: string };

export function DocumentWorkspace({ context, active, onEditor, canEdit, createRequested, onCreateHandled, onCreatePage, preparedTemplate, onTemplateUsed }: {
  createRequested?: number | false; onCreateHandled?: () => void;
  onCreatePage?: () => void;
  preparedTemplate?: PreparedTemplate; onTemplateUsed?: () => void;
  context: AppointmentClinicalContext; active: boolean; onEditor: (open: boolean) => void; canEdit: () => boolean;
}) {
  const scope = useMemo<DocumentScope>(() => ({ business_id: context.business_id, patient_id: context.patient.id,
    appointment_id: context.appointment.id, encounter_id: context.encounter!.id }), [context]);
  return <DocumentWorkspaceContent scope={scope} active={active} onEditor={onEditor} canEdit={canEdit} patientName={context.patient.full_name}
    readOnly={context.owner_read_only}
    createRequested={createRequested} onCreateHandled={onCreateHandled} onCreatePage={onCreatePage}
    preparedTemplate={preparedTemplate} onTemplateUsed={onTemplateUsed}
    issuance={context.owner_read_only ? undefined : { clientId: context.patient.client_id, branchId: context.appointment.branch_id, encounterId: context.encounter!.id }} />;
}

export function PatientDocuments({ scope, onEditor, appointments }: {
  scope: ClinicalReadScope; onEditor: (open: boolean) => void; appointments: { id: number; start_at: string }[];
}) {
  const encounters = useQuery({
    queryKey: ["patient-document-encounters", scope], retry: false,
    queryFn: ({ signal }) => medicalClinicalApi.workspace({ ...scope, limit: 20 }, signal),
  });
  const visitDates = new Map(appointments.map(item => [item.id, item.start_at]));
  const encounterDates = new Map(encounters.data?.encounters.map(row => [row.id, visitDates.get(row.appointment_id) ?? row.started_at]));
  return <DocumentWorkspaceContent scope={scope} active readOnly patientPresentation onEditor={onEditor} encounterDates={encounterDates} />;
}

export function CompletedEncounterDocumentList({ scope, encounterId, clientId, branchId, onDenied, onIssuanceOpen }: {
  scope: ClinicalReadScope; encounterId: number; clientId: number; branchId: number; onDenied: (cause: unknown) => void;
  onIssuanceOpen?: (open: boolean) => void;
}) {
  const documentScope = useMemo(() => ({ ...scope, encounter_id: encounterId }), [scope, encounterId]);
  return <DocumentWorkspaceContent scope={documentScope} active readOnly onDenied={onDenied}
    issuance={{ clientId, branchId, encounterId }} onEditor={onIssuanceOpen} />;
}

export function EncounterDocumentsEntry({ scope, encounter }: { scope: ClinicalReadScope; encounter: EncounterSummary }) {
  const { t, language } = useI18n();
  const [open, setOpen] = useState(false);
  const documentScope = useMemo(() => ({ ...scope, encounter_id: encounter.id }), [scope, encounter.id]);
  const focusId = `historical-documents-${scope.business_id}-${encounter.id}`;
  return <>
    <Button size="lg" variant="secondary" data-focus-return-id={focusId} onClick={() => setOpen(true)}>{t("medical.documents.title")}</Button>
    <Modal open={open} onClose={() => setOpen(false)} title={t("medical.documents.title")} size="xl"
      closeOnBackdrop={false} focusReturnId={focusId} testId="historical-documents">
      <div className="space-y-4">
        <p className="break-words text-sm">{formatDateTime(encounter.started_at, undefined, true, localeByLanguage[language])} · {encounter.branch_name} · {encounter.primary_clinician_name || t("medical.clinical.authorUnknown")}</p>
        <p className="text-sm text-platforma-subtle">{t("medical.clinical.readOnly")}</p>
        {open ? <DocumentWorkspaceContent scope={documentScope} active readOnly /> : null}
      </div>
    </Modal>
  </>;
}

export function HeadDocumentsWorkspace({ businessId, patientId, branchId, sourceAppointmentId, onDenied, onEditor }: {
  businessId: number; patientId: number; branchId: number; sourceAppointmentId?: number;
  onDenied?: (cause: unknown) => void; onEditor?: (open: boolean) => void;
}) {
  const scope = useMemo<HeadDocumentScope>(() => ({ business_id: businessId, patient_id: patientId, head_branch_id: branchId }),
    [businessId, patientId, branchId]);
  return <DocumentWorkspaceContent key={`${businessId}:${patientId}:${branchId}:${sourceAppointmentId ?? "all"}`} scope={scope}
    sourceAppointmentId={sourceAppointmentId} active readOnly onDenied={onDenied} onEditor={onEditor} />;
}

function DocumentWorkspaceContent({ scope, active, onEditor, canEdit, patientName, readOnly = false, patientPresentation = false, encounterDates, onDenied, createRequested, onCreateHandled, issuance, onCreatePage, sourceAppointmentId, preparedTemplate, onTemplateUsed }: {
  sourceAppointmentId?: number;
  issuance?: AppointmentIssuance;
  createRequested?: number | false; onCreateHandled?: () => void;
  onCreatePage?: () => void;
  preparedTemplate?: PreparedTemplate; onTemplateUsed?: () => void;
  scope: DocumentListScope | HeadDocumentScope; active: boolean; readOnly?: boolean; patientPresentation?: boolean; patientName?: string;
  encounterDates?: Map<number, string>;
  onDenied?: (cause: unknown) => void;
  onEditor?: (open: boolean) => void; canEdit?: () => boolean;
}) {
  const confirmCrm = useCrmConfirm();
  const { t, language } = useI18n();
  const [rows, setRows] = useState<DocumentRow[]>([]);
  const [access, setAccess] = useState<DocumentAccess | null>(null);
  const [cursor, setCursor] = useState<number | null>(null);
  const [selected, setSelected] = useState<DocumentRow | null>(null);
  const [editor, setEditor] = useState<"create" | DocumentVersion | null>(null);
  const [editorPreparation, setEditorPreparation] = useState<PreparedTemplate>();
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState<unknown>(null);
  const [draft, setDraft] = useState<RoleDraftState>({ dirty: false, pending: false });
  const guard = useRef<RoleDraftState>({ dirty: false, pending: false });
  const request = useRef<AbortController | null>(null);
  const loadedRequest = useRef<AbortController | null>(null);
  const list = useRef<HTMLDivElement>(null);
  const selectedButton = useRef<HTMLButtonElement | null>(null);
  const backButton = useRef<HTMLButtonElement>(null);
  const editorFocus = useRef("medical-document-create");
  const scrollPosition = useRef<{ element: HTMLElement; top: number }[]>([]);
  useUnsavedEntryWarning(draft.dirty || draft.pending);
  const denied = useCallback((cause: unknown) => {
    setRows([]); setSelected(null); setAccess(null); setEditor(null); setError(cause);
    guard.current = { dirty: false, pending: false }; setDraft(guard.current); onEditor?.(false);
    onDenied?.(cause);
  }, [onEditor, onDenied]);
  const load = useCallback(async (before?: number) => {
    request.current?.abort(); const controller = new AbortController(); request.current = controller;
    setLoading(true); setError(null);
    try {
      const permissions = "head_branch_id" in scope || scope.encounter_id === undefined ? null :
        await api.access({ ...scope, encounter_id: scope.encounter_id }, controller.signal);
      const page = await api.list(scope, before, controller.signal, sourceAppointmentId);
      if (!controller.signal.aborted) {
        loadedRequest.current = controller;
        setAccess(permissions); setRows(previous => before ? [...previous, ...page.results] : page.results); setCursor(page.next_before_id);
      }
    } catch (cause) { if (!controller.signal.aborted) { if (medicalRoleDenied(cause)) denied(cause); else setError(cause); } }
    finally { if (!controller.signal.aborted) setLoading(false); }
  }, [scope, denied, sourceAppointmentId]);
  useEffect(() => { if (active) void load(); return () => request.current?.abort(); }, [active, load]);
  useEffect(() => () => onEditor?.(false), [onEditor]);
  useEffect(() => {
    if (!active || typeof createRequested !== "number" || !("encounter_id" in scope) || scope.encounter_id === undefined) return;
    const controller = new AbortController();
    const { encounter_id, ...readScope } = scope;
    void api.version(readScope, createRequested, controller.signal).then(version => {
      if (controller.signal.aborted) return;
      selectedButton.current = null;
      scrollPosition.current = [];
      setSelected({ document_id: version.document_id, version_id: version.version_id, revision: version.revision,
        encounter_id, state: version.state, created_at: version.created_at, title: version.snapshot.template.title });
      onCreateHandled?.();
    }).catch(cause => {
      if (controller.signal.aborted) return;
      if (medicalRoleDenied(cause)) denied(cause);
      else setError(cause);
      onCreateHandled?.();
    });
    return () => controller.abort();
  }, [active, createRequested, scope, denied, onCreateHandled]);
  useEffect(() => { if (selected && window.matchMedia("(max-width: 1023px)").matches) backButton.current?.focus(); }, [selected]);
  async function openEditor(value: "create" | DocumentVersion) {
    if ("head_branch_id" in scope || readOnly || !(await canLeaveReview()) || !(await canEdit?.())) return;
    editorFocus.current = value === "create" ? "medical-document-create" : "medical-document-edit";
    setEditorPreparation(value === "create" ? preparedTemplate : undefined);
    setEditor(value); onEditor?.(true);
  }
  async function closeEditor() {
    if (guard.current.pending || (guard.current.dirty && !(await confirmCrm(t("medical.clinical.discard"))))) return;
    if (editorPreparation) onTemplateUsed?.();
    setEditor(null); onEditor?.(false);
  }
  function saved() {
    if (editorPreparation) onTemplateUsed?.();
    setEditor(null); onEditor?.(false); setSelected(null); void load();
  }
  function select(row: DocumentRow, button: HTMLButtonElement) {
    selectedButton.current = button;
    scrollPosition.current = [];
    for (let element = list.current?.parentElement; element; element = element.parentElement) {
      if (element.scrollHeight > element.clientHeight) scrollPosition.current.push({ element, top: element.scrollTop });
    }
    setSelected(row);
  }
  async function canLeaveReview() {
    return !guard.current.pending && (!guard.current.dirty || (await confirmCrm(t("medical.clinical.discard"))));
  }
  const reviewDraft = useCallback((value: RoleDraftState) => { setDraft(value); onEditor?.(value.dirty || value.pending); }, [onEditor]);
  async function back() {
    if (!(await canLeaveReview())) return;
    setSelected(null);
    requestAnimationFrame(() => {
      for (const { element, top } of scrollPosition.current) element.scrollTop = top;
      selectedButton.current?.focus({ preventScroll: true });
    });
  }
  const detail = selected ? <DocumentDetail key={selected.version_id} scope={scope} row={selected} compact={patientPresentation} canUpdate={!readOnly && !!access?.actions.update} onEdit={openEditor} onDenied={denied}
    issuance={active ? issuance : undefined} onIssuanceOpen={onEditor}
    reviewControl={{ guard, onDraft: reviewDraft, onSaved: () => onEditor?.(false), onDenied: denied }} canLeave={canLeaveReview} /> : null;
  const editableAppointment = !!issuance && !readOnly;
  const emptyAppointment = editableAppointment && !selected && !loading && !error && rows.length === 0 && loadedRequest.current !== null;
  const createAction = !readOnly && access?.actions.create ? <Button type="button" id="medical-document-create" size="lg" disabled={loading} onClick={async () => {
    if (onCreatePage) { if ((await canLeaveReview()) && (await canEdit?.())) onCreatePage(); }
    else openEditor("create");
  }}>{t("medical.documents.create")}</Button> : null;
  return <section className="min-w-0 space-y-4" data-testid="medical-documents">
    {emptyAppointment ? <div className="flex min-h-[clamp(12rem,48dvh,28rem)] flex-col items-center justify-center gap-4 px-4 text-center">
      <p className="text-platforma-subtle">{t("medical.documents.empty")}</p>
      {createAction}
    </div> : null}
    {!patientPresentation && !emptyAppointment && (!editableAppointment || (!selected && createAction)) && <div className="flex flex-wrap gap-2">
      {createAction}
      {!editableAppointment && <Button size="lg" variant="secondary" disabled={loading} onClick={async () => { if (await canLeaveReview()) { setSelected(null); void load(); } }}>{t("medical.clinical.reload")}</Button>}
    </div>}
    {error ? <ErrorState error={error} onReadRetry={() => load()} message={medicalRoleDenied(error) ? t("medical.denied") : getApiErrorMessage(error)} action={<Button onClick={() => void load()}>{t("common.retry")}</Button>} /> : null}
    <div className="min-w-0 space-y-5">
      <div ref={list} className={selected && !patientPresentation ? "hidden" : "min-w-0"}>
        <ul className={patientPresentation ? "patient-document-list" : "divide-y divide-platforma-border"}>{patientPresentation && rows.length > 0 &&
          <li aria-hidden="true" className="patient-document-row patient-document-labels"><span /><span>{t("medical.documents.title")}</span><span>{t("appointment.date")}</span><span>{t("clients.pageVisits")}</span><span>{t("records.status")}</span><span /></li>}{rows.map(row => <li key={row.document_id} className={patientPresentation ? undefined : "py-3"}>
          {patientPresentation ? <div className="patient-document-row">
            <FileText size={18} aria-hidden />
            <strong>{row.title}</strong>
            <span>{formatDateTime(row.created_at, undefined, true, localeByLanguage[language])}</span>
            <span className="patient-document-visit">{encounterDates?.has(row.encounter_id)
              ? formatDateTime(encounterDates.get(row.encounter_id), undefined, true, localeByLanguage[language])
              : `${t("medical.clinical.note")} № ${row.encounter_id}`}</span>
            <span className="patient-state">{t(documentStateKey(row.state))}</span>
            <Button variant="ghost" aria-label={`${t("common.open")}: ${row.title}`} disabled={loading} onClick={event => select(row, event.currentTarget)}>{t("common.open")}</Button>
          </div> : <Button size="lg" variant="secondary" disabled={loading} className="h-auto w-full whitespace-normal text-left" aria-pressed={selected?.document_id === row.document_id}
            onClick={event => select(row, event.currentTarget)}>
            <span className="min-w-0 break-words">{row.title}<span className="block text-sm font-normal">{t("medical.templates.version", { revision: row.revision })}</span></span>
          </Button>}
        </li>)}</ul>
        {loading ? <LoadingState /> : !editableAppointment && !error && !rows.length ? <p className="text-sm text-platforma-subtle">
          {"head_branch_id" in scope ? t("calendar.card.noPatientDocuments") : t("medical.documents.empty")}
        </p> : null}
        {cursor && !error ? <Button size="lg" variant="secondary" disabled={loading} onClick={() => void load(cursor)}>{t("medical.templates.more")}</Button> : null}
      </div>
      {patientPresentation ? <Modal open={selected !== null} onClose={back} size="lg" closeOnBackdrop={false}
        title={selected?.title ?? t("medical.documents.title")} testId="patient-document-preview">{detail}</Modal> : selected ?
        <div className="min-w-0 space-y-4">
          <Button ref={backButton} size="lg" variant="secondary" onClick={back}>{t("medical.documents.back")}</Button>
          {detail}
        </div> : null}
    </div>
    <Modal open={editor !== null} onClose={closeEditor} size="lg" closeOnBackdrop={false} testId="medical-document-editor"
      focusReturnId={editorFocus.current}
      title={t(editor === "create" ? "medical.documents.create" : "medical.documents.edit")}>
      {editor && !("head_branch_id" in scope) && scope.encounter_id !== undefined ? <div className="space-y-4">
        <p className="break-words text-sm">{t("medical.fullName")}: {patientName}</p>
        <DocumentEditor scope={scope as DocumentScope} version={editor === "create" ? null : editor}
          preparedTemplate={editor === "create" ? editorPreparation : undefined}
          control={{ guard, onDraft: setDraft, onSaved: saved, onDenied: denied }} />
      </div> : null}
    </Modal>
  </section>;
}

function documentStateKey(state: string) {
  return state === "finalized" ? "medical.signing.finalized" : state === "draft" ? "medical.clinical.state.draft" :
    state === "ready_for_review" ? "medical.documents.readyForReview" : state === "reviewed" ? "medical.documents.reviewed" : "medical.documents.recorded";
}

function DocumentDetail({ scope, row, compact = false, canUpdate, onEdit, onDenied, reviewControl, canLeave, issuance, onIssuanceOpen }: {
  compact?: boolean;
  issuance?: AppointmentIssuance; onIssuanceOpen?: (open: boolean) => void;
  reviewControl: RoleFormControl; canLeave: () => Promise<boolean>;
  scope: DocumentListScope | HeadDocumentScope; row: DocumentRow; canUpdate: boolean; onEdit: (version: DocumentVersion) => void; onDenied: (cause: unknown) => void;
}) {
  const { t, language } = useI18n();
  const [version, setVersion] = useState<DocumentVersion | null>(null);
  const [versions, setVersions] = useState<DocumentRevision[]>([]);
  const [current, setCurrent] = useState(row.revision);
  const [cursor, setCursor] = useState<number | null>(null);
  const [versionId, setVersionId] = useState(row.version_id);
  const [error, setError] = useState<unknown>(null);
  const [attempt, setAttempt] = useState(0);
  const [historyError, setHistoryError] = useState<unknown>(null);
  const [historyLoading, setHistoryLoading] = useState(false);
  const historyRequest = useRef<AbortController | null>(null);
  const reviewState = useCallback((state: string) => setVersion(previous => previous && previous.state !== state ? { ...previous, state } : previous), []);
  const readScope = useMemo(() => { const { encounter_id: _, ...value } = scope; return value; }, [scope]);
  const history = useCallback(async (before?: number) => {
    historyRequest.current?.abort(); const controller = new AbortController(); historyRequest.current = controller;
    setHistoryLoading(true); setHistoryError(null);
    try {
      const page = await api.history(readScope, row.document_id, before, controller.signal);
      if (!controller.signal.aborted) { setVersions(previous => before ? [...previous, ...page.results] : page.results); setCursor(page.next_before_revision); setCurrent(page.current_revision); }
    } catch (cause) { if (!controller.signal.aborted) { if (medicalRoleDenied(cause)) onDenied(cause); else setHistoryError(cause); } }
    finally { if (!controller.signal.aborted) setHistoryLoading(false); }
  }, [readScope, row.document_id, onDenied]);
  useEffect(() => { void history(); return () => historyRequest.current?.abort(); }, [history]);
  useEffect(() => {
    const controller = new AbortController(); setVersion(null); setError(null);
    void api.version(readScope, versionId, controller.signal).then(value => { if (!controller.signal.aborted) setVersion(value); })
      .catch(cause => { if (!controller.signal.aborted) { if (medicalRoleDenied(cause)) onDenied(cause); else setError(cause); } });
    return () => controller.abort();
  }, [readScope, versionId, attempt, onDenied]);
  const revisionList = <div className="space-y-2 pb-3">
      <div className="flex flex-wrap gap-2">{versions.map(item => <Button key={item.version_id} size="lg" variant="secondary" aria-pressed={versionId === item.version_id}
        onClick={async () => { if (await canLeave()) setVersionId(item.version_id); }}>{t("medical.templates.version", { revision: item.revision })}</Button>)}</div>
      {historyLoading ? <LoadingState /> : null}
      {historyError ? <ErrorState message={getApiErrorMessage(historyError)} action={<Button onClick={() => void history()}>{t("common.retry")}</Button>} /> : null}
      {cursor && !historyError ? <Button size="lg" variant="secondary" disabled={historyLoading} onClick={() => void history(cursor)}>{t("medical.templates.more")}</Button> : null}
  </div>;
  const documentActions = version && <>
      <DocumentSavedRules key={`rules-${version.version_id}`} rules={version.snapshot.document_rules} scope={readScope}
        versionId={version.version_id} onDenied={onDenied} />
      <DocumentReview key={`review-${version.version_id}`} scope={readScope} versionId={version.version_id}
        documentText={version.snapshot.document_text} onCorrected={id => { setVersionId(id); void history(); }}
        headRequired={version.snapshot.document_rules?.rule.reviewers.includes("medical_head") ?? false}
        control={reviewControl} onState={reviewState} />
  </>;
  return <div className="min-w-0 space-y-4" data-testid="medical-document-detail">
    {error ? <ErrorState message={getApiErrorMessage(error)} action={<Button onClick={() => setAttempt(value => value + 1)}>{t("common.retry")}</Button>} /> : !version ? <LoadingState /> : <>
      {!compact && <h2 className="break-words text-lg font-semibold">{version.snapshot.template.title}</h2>}
      <p className="break-words text-sm text-platforma-subtle">{t("medical.registry.documentIdValue", { id: version.document_id })} · {t("medical.templates.version", { revision: version.revision })} · {version.snapshot.prepared_by.name} · {formatDateTime(version.created_at, undefined, true, localeByLanguage[language])}</p>
      <p className={compact ? "patient-state inline-flex" : "text-sm"}>{t(version.state === "finalized" ? "medical.signing.finalized" : version.revision !== current ? "medical.documents.recorded" : version.state === "draft" ? "medical.clinical.state.draft" : version.state === "ready_for_review" ? "medical.documents.readyForReview" : version.state === "reviewed" ? "medical.documents.reviewed" : "medical.documents.recorded")}</p>
      <div className={compact ? "whitespace-pre-wrap break-words rounded-control border border-platforma-border bg-platforma-surface p-4 text-sm leading-relaxed sm:p-6" : "whitespace-pre-wrap break-words text-sm"} data-testid="medical-document-text">{version.snapshot.document_text ?? version.snapshot.template.text}</div>
      {version.snapshot.document_text !== undefined && version.state !== "finalized" ? <DocumentPdf key={`${version.version_id}-${language}`} scope={readScope}
        compact={compact} versionId={version.version_id} title={version.snapshot.template.title} onDenied={onDenied} /> : null}
      {compact ? <details className="rounded-control border border-platforma-border px-4">
        <summary className="cursor-pointer py-3 font-semibold">{t("medical.documents.detailsActions")}</summary>
        <div className="space-y-3 pb-4">{documentActions}</div>
      </details> : documentActions}
      {issuance && version.state === "finalized" ? <DocumentIssuanceEntry key={version.version_id} {...issuance}
        businessId={scope.business_id} versionId={version.version_id} beforeOpen={canLeave} onOpenChange={onIssuanceOpen} /> : null}
      {version.snapshot.reason ? <p className="whitespace-pre-wrap break-words text-sm">{t("medical.templates.reason")}: {version.snapshot.reason}</p> : null}
      {canUpdate && !version.corrects_version_id && !historyError && !historyLoading && version.state === "draft" && version.revision === current && version.snapshot.template_source ?
        <Button id="medical-document-edit" size="lg" onClick={() => onEdit(version)}>{t("medical.documents.edit")}</Button> : null}
    </>}
    {compact ? <details className="rounded-control border border-platforma-border px-4">
      <summary className="cursor-pointer py-3 font-semibold">{t("medical.templates.history")}</summary>
      {revisionList}
    </details> : <section aria-label={t("medical.templates.history")} className="space-y-2">
      <h3 className="text-base font-semibold">{t("medical.templates.history")}</h3>
      {revisionList}
    </section>}
  </div>;
}
