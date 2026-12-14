import { PatientSignatureStatus, signatureFor, waitingForSignature } from "./PatientSignatureStatus";
import { BookingDocumentRefresh, BookingDocumentRow, ReadOnlyBookingCatalog, useBookingExports } from "./BookingDocumentRow";
import { useCrmConfirm } from "../../../components/actions/useCrmConfirm";
import { useQuery } from "@tanstack/react-query";
import { Link, useLocation, useNavigate, useSearchParams } from "react-router";
import { createPortal } from "react-dom";
import { ArrowLeft, FileText } from "lucide-react";
import { DocumentReview } from "./DocumentReview";
import { SignedDocumentReader } from "./DocumentSigning";
import type { RoleFormControl } from "../roles/MedicalRoleCommand";
import { DocumentPanel } from "../../dentalWorkspace/DocumentPanels";
import { DocumentRows } from "../../dentalWorkspace/DocumentRows";
import { useContext, useCallback, useEffect, useMemo, useRef, useState } from "react";
import { medicalDocumentsApi as api, type DocumentAccess, type DocumentRow, type DocumentVersion, type DocumentScope, type DocumentListScope, type DocumentReadScope, type DocumentRevision, type HeadDocumentScope } from "../../../api/medicalDocuments";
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
import { BookingDocumentTemplates } from "./BookingDocumentTemplates";
import { DocumentPdf } from "./DocumentPdf";
import { DocumentSavedRules } from "./DocumentSavedRules";
import { DocumentIssuanceEntry } from "../DocumentIssuanceEntry";
import { PatientRecordPreview } from "../PatientRecordPreview";
import { documentViewerPath } from "./documentViewerRoute";

type AppointmentIssuance = { clientId: number; branchId: number; encounterId: number };

export type DocumentCreationNavigation = { onBack: () => void; onSaved: () => void };

export function DocumentCreationPage({ context, navigation, onPending }: {
  context: AppointmentClinicalContext; navigation: DocumentCreationNavigation; onPending: (pending: boolean) => void;
}) {
  const { t } = useI18n();
  const confirmCrm = useCrmConfirm();
  const [dirty, setDirty] = useState(false);
  useUnsavedEntryWarning(dirty);
  const [error, setError] = useState<unknown>(null);
  const [pending, setPending] = useState(false);
  const [searchParams, setSearchParams] = useSearchParams();
  const form058 = searchParams.get("form") === "058";
  const guard = useRef<RoleDraftState>({ dirty: false, pending: false });
  const scope = useMemo<DocumentScope>(() => ({ business_id: context.business_id, patient_id: context.patient.id,
    appointment_id: context.appointment.id, encounter_id: context.encounter!.id }), [context]);
  const onDraft = useCallback((state: RoleDraftState) => {
    setDirty(state.dirty); setPending(state.pending); onPending(state.pending);
  }, [onPending]);
  async function canLeave() {
    return !guard.current.pending && (!guard.current.dirty || await confirmCrm(t("medical.clinical.discard")));
  }
  return <div className="grid gap-4 xl:grid-cols-[minmax(max-content,1fr)_minmax(0,56rem)_minmax(0,1fr)]">
    <Button type="button" variant="ghost" className="self-start justify-self-start" disabled={pending}
      onClick={async () => { if (await canLeave()) navigation.onBack(); }}>
      <ArrowLeft size={18} aria-hidden />{t("medical.page.backToAppointment")}
    </Button>
    <section className="mx-auto w-full max-w-4xl min-w-0 space-y-5 rounded-card border border-platforma-border bg-surface-card p-4 sm:p-7">
      <h2 className="text-center text-xl font-semibold">{t("medical.documents.create")}</h2>
      <Button type="button" variant="secondary" disabled={pending} aria-pressed={form058}
        onClick={async () => {
          if (!(await canLeave())) return;
          setSearchParams(params => {
            if (form058) params.delete("form");
            else params.set("form", "058");
            return params;
          }, { replace: true });
        }}>{t(form058 ? "medical.documents.changeTemplate" : "medical.form058.title")}</Button>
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

export function DocumentWorkspace({ context, active, onEditor, canEdit, createRequested, onCreateHandled, onCreatePage, preparedTemplate, onTemplateUsed, bookingAppointmentId, bookingTemplateTarget }: {
  bookingAppointmentId?: number;
  bookingTemplateTarget?: HTMLDivElement | null;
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
    preparedTemplate={preparedTemplate} onTemplateUsed={onTemplateUsed} bookingAppointmentId={bookingAppointmentId}
    bookingTemplateTarget={bookingTemplateTarget}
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
  return <DocumentWorkspaceContent scope={scope} active readOnly patientPresentation onEditor={onEditor} encounterDates={encounterDates}
    encounterAppointments={new Map(encounters.data?.encounters.map(row => [row.id, row.appointment_id]))} />;
}

export function CompletedEncounterDocumentList({ scope, encounterId, clientId, branchId, onDenied, onIssuanceOpen, bookingAppointmentId }: {
  bookingAppointmentId?: number;
  scope: ClinicalReadScope; encounterId: number; clientId: number; branchId: number; onDenied: (cause: unknown) => void;
  onIssuanceOpen?: (open: boolean) => void;
}) {
  const documentScope = useMemo(() => ({ ...scope, encounter_id: encounterId }), [scope, encounterId]);
  return <DocumentWorkspaceContent scope={documentScope} active readOnly onDenied={onDenied}
    issuance={{ clientId, branchId, encounterId }} onEditor={onIssuanceOpen} bookingAppointmentId={bookingAppointmentId} />;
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

export function HeadDocumentsWorkspace({ businessId, patientId, branchId, sourceAppointmentId, onDenied, onEditor, bookingAppointmentId }: {
  bookingAppointmentId?: number;
  businessId: number; patientId: number; branchId: number; sourceAppointmentId?: number;
  onDenied?: (cause: unknown) => void; onEditor?: (open: boolean) => void;
}) {
  const scope = useMemo<HeadDocumentScope>(() => ({ business_id: businessId, patient_id: patientId, head_branch_id: branchId }),
    [businessId, patientId, branchId]);
  return <DocumentWorkspaceContent key={`${businessId}:${patientId}:${branchId}:${sourceAppointmentId ?? "all"}`} scope={scope}
    sourceAppointmentId={sourceAppointmentId} active readOnly onDenied={onDenied} onEditor={onEditor} bookingAppointmentId={bookingAppointmentId} />;
}

function DocumentWorkspaceContent({ scope, active, onEditor, canEdit, patientName, readOnly = false, patientPresentation = false, encounterDates, encounterAppointments, onDenied, createRequested, onCreateHandled, issuance, onCreatePage, sourceAppointmentId, preparedTemplate, onTemplateUsed, bookingAppointmentId, bookingTemplateTarget }: {
  bookingAppointmentId?: number;
  bookingTemplateTarget?: HTMLDivElement | null;
  sourceAppointmentId?: number;
  issuance?: AppointmentIssuance;
  createRequested?: number | false; onCreateHandled?: () => void;
  onCreatePage?: () => void;
  preparedTemplate?: PreparedTemplate; onTemplateUsed?: () => void;
  scope: DocumentListScope | HeadDocumentScope; active: boolean; readOnly?: boolean; patientPresentation?: boolean; patientName?: string;
  encounterAppointments?: Map<number, number>;
  encounterDates?: Map<number, string>;
  onDenied?: (cause: unknown) => void;
  onEditor?: (open: boolean) => void; canEdit?: () => boolean;
}) {
  const confirmCrm = useCrmConfirm();
  const { t, language } = useI18n();
  const location = useLocation();
  const navigate = useNavigate();
  const viewerState = (row: DocumentRow) => ({ documentReturnTo: location.pathname + location.search + location.hash,
    documentOriginState: { ...location.state, bookingDocumentsAppointment: bookingAppointmentId, documentRestoreVersion: row.version_id } });
  const viewerPath = (row: DocumentRow) => documentViewerPath(scope, row.version_id, {
    form058: row.kind === "form_058" || row.title === "058/у",
    encounter: !readOnly || issuance ? row.encounter_id : undefined,
    client: issuance?.clientId, branch: issuance?.branchId,
  });
  const [rows, setRows] = useState<DocumentRow[]>([]);
  const exportsForVisit = useBookingExports(bookingAppointmentId, rows);
  const [access, setAccess] = useState<DocumentAccess | null>(null);
  const [signingEnabled, setSigningEnabled] = useState(false);
  const [cursor, setCursor] = useState<number | null>(null);
  const [editor, setEditor] = useState(false);
  const [editorPreparation, setEditorPreparation] = useState<PreparedTemplate>();
  const [editorTemplate, setEditorTemplate] = useState<number>();
  const [editorReturnId, setEditorReturnId] = useState("medical-document-create");
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState<unknown>(null);
  const [draft, setDraft] = useState<RoleDraftState>({ dirty: false, pending: false });
  const guard = useRef<RoleDraftState>({ dirty: false, pending: false });
  const request = useRef<AbortController | null>(null);
  const loadedRequest = useRef<AbortController | null>(null);
  const loadedPages = useRef(new Set<number | undefined>());
  const restoredLocation = useRef<string | null>(null);
  useEffect(() => {
    const version = location.state?.documentRestoreVersion;
    if (!active || restoredLocation.current === location.key || !rows.some(row => row.version_id === version)) return;
    const target = document.getElementById(`document-open-${version}`);
    if (target) {
      restoredLocation.current = location.key;
      target.focus();
    }
  }, [active, location.key, location.state, rows]);
  useUnsavedEntryWarning(draft.dirty || draft.pending);
  const denied = useCallback((cause: unknown) => {
    loadedPages.current.clear();
    setSigningEnabled(false);
    setRows([]); setAccess(null); setEditor(false); setError(cause);
    guard.current = { dirty: false, pending: false }; setDraft(guard.current); onEditor?.(false);
    onDenied?.(cause);
  }, [onEditor, onDenied]);
  const load = useCallback(async (before?: number) => {
    request.current?.abort(); const controller = new AbortController(); request.current = controller;
    if (before === undefined) loadedPages.current.clear();
    setLoading(true); setError(null);
    try {
      const permissions = "head_branch_id" in scope || scope.encounter_id === undefined ? null :
        await api.access({ ...scope, encounter_id: scope.encounter_id }, controller.signal);
      const page = await api.list(scope, before, controller.signal, sourceAppointmentId);
      if (!controller.signal.aborted) {
        loadedRequest.current = controller;
        loadedPages.current.add(before);
        setSigningEnabled(!!(page.egov_enabled || page.sms_enabled));
        setAccess(permissions); setRows(previous => before ? [...previous, ...page.results] : page.results); setCursor(page.next_before_id);
      }
    } catch (cause) { if (!controller.signal.aborted) { if (medicalRoleDenied(cause)) denied(cause); else setError(cause); } }
    finally { if (!controller.signal.aborted) setLoading(false); }
  }, [scope, denied, sourceAppointmentId]);
  useEffect(() => { if (active) void load(); return () => request.current?.abort(); }, [active, load]);
  const awaitingSignature = rows.some(waitingForSignature);
  useEffect(() => {
    if (!active || !signingEnabled || !(patientPresentation || bookingAppointmentId || awaitingSignature)) return;
    const controller = new AbortController();
    let inFlight = false;
    const refresh = async () => {
      if (inFlight || loadedPages.current.size === 0 || document.hidden) return;
      const listRequest = loadedRequest.current;
      inFlight = true;
      try {
        const cursors = awaitingSignature ? [...loadedPages.current] : [undefined];
        const pages = await Promise.all(cursors.map(before =>
          api.list(scope, before, controller.signal, sourceAppointmentId)));
        if (!controller.signal.aborted && listRequest === loadedRequest.current && loadedPages.current.size > 0) {
          const signatures = new Map(pages.flatMap(page => page.results.map(row => [row.version_id, row] as const)));
          setRows(previous => {
            let changed = false;
            const updated = previous.map(row => {
              const fresh = signatures.get(row.version_id);
              if (!fresh) return row;
              const before = signatureFor(row);
              const after = signatureFor(fresh);
              if (before?.method === after?.method && before?.state === after?.state && before?.signed_at === after?.signed_at) return row;
              changed = true;
              return { ...row, egov_state: fresh.egov_state, patient_signature: fresh.patient_signature };
            });
            return changed ? updated : previous;
          });
        }
      } catch (cause) {
        if (!controller.signal.aborted && medicalRoleDenied(cause)) denied(cause);
      } finally { inFlight = false; }
    };
    const refreshWhenVisible = () => { if (!document.hidden) void refresh(); };
    document.addEventListener("visibilitychange", refreshWhenVisible);
    window.addEventListener("focus", refreshWhenVisible);
    const timer = window.setInterval(refresh, awaitingSignature ? 5000 : 10000);
    return () => {
      controller.abort();
      document.removeEventListener("visibilitychange", refreshWhenVisible);
      window.removeEventListener("focus", refreshWhenVisible);
      window.clearInterval(timer);
    };
  }, [active, awaitingSignature, bookingAppointmentId, denied, signingEnabled, patientPresentation, scope, sourceAppointmentId]);
  useEffect(() => () => onEditor?.(false), [onEditor]);
  const issuanceClient = issuance?.clientId;
  const issuanceBranch = issuance?.branchId;
  useEffect(() => {
    if (!active || typeof createRequested !== "number" || !("encounter_id" in scope) || scope.encounter_id === undefined) return;
    const controller = new AbortController();
    const { encounter_id, ...readScope } = scope;
    void api.version(readScope, createRequested, controller.signal).then(version => {
      if (controller.signal.aborted) return;
      onCreateHandled?.();
      navigate(documentViewerPath(readScope, version.version_id, { encounter: encounter_id, client: issuanceClient, branch: issuanceBranch }), {
        state: { documentReturnTo: location.pathname + location.search + location.hash, documentOriginState: location.state },
      });
    }).catch(cause => {
      if (controller.signal.aborted) return;
      if (medicalRoleDenied(cause)) denied(cause);
      else setError(cause);
      onCreateHandled?.();
    });
    return () => controller.abort();
  }, [active, createRequested, scope, denied, onCreateHandled, navigate, location.pathname, location.search, location.hash, location.state, issuanceClient, issuanceBranch]);
  async function openEditor(versionId?: number, focusReturnId = "medical-document-create") {
    if ("head_branch_id" in scope || readOnly || !(await canLeaveReview()) || !(await canEdit?.())) return;
    setEditorPreparation(versionId === undefined || versionId === preparedTemplate?.version_id ? preparedTemplate : undefined);
    setEditorTemplate(versionId);
    setEditorReturnId(focusReturnId);
    setEditor(true); onEditor?.(true);
  }
  async function closeEditor() {
    if (guard.current.pending || (guard.current.dirty && !(await confirmCrm(t("medical.clinical.discard"))))) return;
    if (editorPreparation) onTemplateUsed?.();
    setEditor(false); onEditor?.(false);
  }
  function saved() {
    if (editorPreparation) onTemplateUsed?.();
    setEditor(false); onEditor?.(false); void load();
  }
  async function canLeaveReview() {
    return !guard.current.pending && (!guard.current.dirty || (await confirmCrm(t("medical.clinical.discard"))));
  }
  const editableAppointment = !!issuance && !readOnly;
  const emptyAppointment = editableAppointment && !loading && !error && rows.length === 0 && loadedRequest.current !== null;
  const canCreate = !readOnly && access?.actions.create;
  const panel = useContext(DocumentPanel);
  async function create() {
    if (onCreatePage) { if ((await canLeaveReview()) && (await canEdit?.())) onCreatePage(); }
    else void openEditor();
  }
  const editorModal = <Modal open={editor} onClose={closeEditor} size="lg" closeOnBackdrop={false} testId="medical-document-editor"
      focusReturnId={editorReturnId} title={t("medical.documents.create")}>
      {editor && !("head_branch_id" in scope) && scope.encounter_id !== undefined ? <div className="space-y-4">
        <p className="break-words text-sm">{t("medical.fullName")}: {patientName}</p>
        <DocumentEditor scope={scope as DocumentScope} version={null}
          preparedTemplate={editorPreparation} initialTemplateVersion={editorTemplate}
          control={{ guard, onDraft: setDraft, onSaved: saved, onDenied: denied }} />
      </div> : null}
    </Modal>;
  if (panel && bookingAppointmentId === undefined) {
    return <>
      <DocumentRows view={panel} rows={rows} loading={loading} more={!!cursor} appointments={encounterAppointments}
        error={error ? <ErrorState error={error} inFlow onReadRetry={() => load()}
          message={medicalRoleDenied(error) ? t("medical.denied") : getApiErrorMessage(error)} /> : undefined}
        to={viewerPath} stateKey={documentStateKey} next={() => { if (cursor) void load(cursor); }}
        reload={async () => { if (await canLeaveReview()) void load(); }} create={canCreate ? create : undefined} />
      {editorModal}
    </>;
  }
  const createAction = bookingTemplateTarget === undefined && canCreate ? <Button type="button" id="medical-document-create"
    size="lg" disabled={loading} onClick={create}>{t(bookingAppointmentId ? "medical.booking.createFromTemplate" : "medical.documents.create")}</Button> : null;
  return <section className={bookingAppointmentId ? "bd-workspace" : "min-w-0 space-y-4"} data-testid="medical-documents">
    {bookingTemplateTarget && createPortal(loading && !access ? <LoadingState /> : error ? <ErrorState error={error} inFlow onReadRetry={() => load()} />
      : canCreate ? <BookingDocumentTemplates businessId={scope.business_id} hasPreparedTemplate={!!preparedTemplate}
        disabled={loading || editor} onCreate={versionId => void openEditor(versionId,
          versionId === undefined ? "booking-prepared-document" : "medical-document-create")} />
      : <ReadOnlyBookingCatalog />, bookingTemplateTarget)}
    {emptyAppointment ? <div className={bookingAppointmentId ? "flex flex-wrap items-center justify-between gap-3" :
      "flex min-h-[clamp(12rem,48dvh,28rem)] flex-col items-center justify-center gap-4 px-4 text-center"}>
      <p className="text-platforma-subtle">{t("medical.documents.empty")}</p>
      {createAction}
    </div> : null}
    {!patientPresentation && !emptyAppointment && (!editableAppointment || createAction) && <div className={bookingAppointmentId ? "bd-tools" : "flex flex-wrap gap-2"}>
      {createAction}
      {!editableAppointment && (bookingAppointmentId
        ? <BookingDocumentRefresh disabled={loading} onClick={async () => { if (await canLeaveReview()) void load(); }} />
        : <Button size="lg" variant="secondary" disabled={loading} onClick={async () => { if (await canLeaveReview()) void load(); }}>
          {t("medical.clinical.reload")}
        </Button>)}
    </div>}
    {error ? <ErrorState error={error} onReadRetry={() => load()} message={medicalRoleDenied(error) ? t("medical.denied") : getApiErrorMessage(error)} action={<Button onClick={() => void load()}>{t("common.retry")}</Button>} /> : null}
    <div className="min-w-0 space-y-5">
      <div className="min-w-0">
        <ul className={patientPresentation ? "patient-document-list" : "divide-y divide-platforma-border"}>{patientPresentation && rows.length > 0 &&
          <li aria-hidden="true" className="patient-document-row patient-document-labels"><span /><span>{t("medical.documents.title")}</span><span>{t("appointment.date")}</span><span>{t("clients.pageVisits")}</span><span>{t("records.status")}</span><span /></li>}{rows.map(row => <li key={row.document_id} className={patientPresentation || bookingAppointmentId ? undefined : "py-3"}>
          {patientPresentation ? <div className="patient-document-row">
            <FileText size={18} aria-hidden />
            <strong>{row.title}</strong>
            <span>{formatDateTime(row.created_at, undefined, true, localeByLanguage[language])}</span>
            <span className="patient-document-visit">{encounterDates?.has(row.encounter_id)
              ? formatDateTime(encounterDates.get(row.encounter_id), undefined, true, localeByLanguage[language])
              : `${t("medical.clinical.note")} № ${row.encounter_id}`}</span>
            <div className="min-w-0 space-y-1">
              <span className="patient-state">{t(documentStateKey(row.state))}</span>
              <PatientSignatureStatus signature={signatureFor(row)} />
            </div>
            <Link id={`document-open-${row.version_id}`} className="entity-text-link platforma-focus-ring patient-document-open" to={viewerPath(row)} state={viewerState(row)}
              aria-label={`${t("common.open")}: ${row.title}`}>{t("common.open")}</Link>
          </div> : bookingAppointmentId ? <BookingDocumentRow row={row} appointmentId={bookingAppointmentId}
            registry={exportsForVisit?.find(item => item.version_id === row.version_id)}>
            <Link id={`document-open-${row.version_id}`} className="platforma-focus-ring"
              to={viewerPath(row)} state={viewerState(row)} aria-label={`${t("common.open")}: ${row.title}`}>{row.title}</Link>
          </BookingDocumentRow> : <Link id={`document-open-${row.version_id}`} className="platforma-focus-ring block rounded-control border border-platforma-border p-3" to={viewerPath(row)} state={viewerState(row)}>
            <span className="min-w-0 break-words">{row.title}<span className="block text-sm font-normal">{t("medical.templates.version", { revision: row.revision })}</span></span>
            <PatientSignatureStatus signature={signatureFor(row)} />
          </Link>}
        </li>)}</ul>
        {loading ? <LoadingState /> : !editableAppointment && !error && !rows.length ? <p className="text-sm text-platforma-subtle">
          {"head_branch_id" in scope ? t("calendar.card.noPatientDocuments") : t("medical.documents.empty")}
        </p> : null}
        {cursor && !error ? <Button size="lg" variant="secondary" disabled={loading} onClick={() => void load(cursor)}>{t("medical.templates.more")}</Button> : null}
      </div>
    </div>
    {editorModal}
  </section>;
}

export function documentStateKey(state: string) {
  return state === "finalized" ? "medical.signing.finalized" : state === "draft" ? "medical.clinical.state.draft" :
    state === "ready_for_review" ? "medical.documents.readyForReview" : state === "reviewed" ? "medical.documents.reviewed" : "medical.documents.recorded";
}

export function DocumentDetail({ scope, row, compact = false, standalone = false, initialVersion, onVersionChange, canUpdate, onEdit, onDenied, reviewControl, canLeave, issuance, onIssuanceOpen }: {
  compact?: boolean; standalone?: boolean; initialVersion?: DocumentVersion; onVersionChange?: (id: number) => void;
  issuance?: AppointmentIssuance; onIssuanceOpen?: (open: boolean) => void;
  reviewControl: RoleFormControl; canLeave: () => Promise<boolean>;
  scope: DocumentReadScope & { encounter_id?: number }; row: DocumentRow; canUpdate: boolean; onEdit: (version: DocumentVersion) => void; onDenied: (cause: unknown) => void;
}) {
  const { t, language } = useI18n();
  const [version, setVersion] = useState<DocumentVersion | null>(initialVersion ?? null);
  const [versions, setVersions] = useState<DocumentRevision[]>([]);
  const [current, setCurrent] = useState(row.revision);
  const [cursor, setCursor] = useState<number | null>(null);
  const [versionId, setVersionId] = useState(row.version_id);
  const [error, setError] = useState<unknown>(null);
  const [attempt, setAttempt] = useState(0);
  const [historyError, setHistoryError] = useState<unknown>(null);
  const [historyLoading, setHistoryLoading] = useState(false);
  const historyRequest = useRef<AbortController | null>(null);
  const updateSignature = useCallback((id: number, signature: DocumentRow["patient_signature"]) => {
    setVersion(previous => {
      if (!previous || previous.version_id !== id) return previous;
      const current = previous.patient_signature;
      if (current?.method === signature?.method && current?.state === signature?.state && current?.signed_at === signature?.signed_at) return previous;
      return { ...previous, patient_signature: signature };
    });
  }, []);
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
    if (initialVersion?.version_id === versionId) {
      setVersion(initialVersion);
      return;
    }
    const controller = new AbortController(); setVersion(null); setError(null);
    void api.version(readScope, versionId, controller.signal).then(value => { if (!controller.signal.aborted) setVersion(value); })
      .catch(cause => { if (!controller.signal.aborted) { if (medicalRoleDenied(cause)) onDenied(cause); else setError(cause); } });
    return () => controller.abort();
  }, [readScope, versionId, initialVersion, attempt, onDenied]);
  const revisionList = <div className="space-y-2 pb-3">
      <div className="flex flex-wrap gap-2">{versions.map(item => <Button key={item.version_id} size="lg" variant="secondary" aria-pressed={versionId === item.version_id}
        onClick={async () => { if (await canLeave()) { if (onVersionChange) onVersionChange(item.version_id); else setVersionId(item.version_id); } }}>{t("medical.templates.version", { revision: item.revision })}</Button>)}</div>
      {historyLoading ? <LoadingState /> : null}
      {historyError ? <ErrorState message={getApiErrorMessage(historyError)} action={<Button onClick={() => void history()}>{t("common.retry")}</Button>} /> : null}
      {cursor && !historyError ? <Button size="lg" variant="secondary" disabled={historyLoading} onClick={() => void history(cursor)}>{t("medical.templates.more")}</Button> : null}
  </div>;
  const documentActions = version && <>
      <DocumentSavedRules key={`rules-${version.version_id}`} rules={version.snapshot.document_rules} scope={readScope}
        versionId={version.version_id} onDenied={onDenied} />
      <DocumentReview key={`review-${version.version_id}`} scope={readScope} versionId={version.version_id}
        documentText={version.snapshot.document_text} onCorrected={id => { if (onVersionChange) onVersionChange(id); else { setVersionId(id); void history(); } }}
        headRequired={version.snapshot.document_rules?.rule.reviewers.includes("medical_head") ?? false}
        control={reviewControl} onState={reviewState} onSignature={standalone ? updateSignature : undefined} separateFinalizedPreview={standalone} />
  </>;
  const previewSignature = standalone
    ? version?.state === "reviewed" && version.version_id === versionId ? signatureFor(version) : null
    : compact && row.version_id === versionId ? signatureFor(row) : null;
  const stateLabel = version && t(
    version.state === "finalized" ? (standalone ? "medical.registry.documentFinalized" : "medical.signing.finalized") :
    version.revision !== current ? "medical.documents.recorded" : documentStateKey(version.state));
  const editAction = version && canUpdate && !version.corrects_version_id && !historyError && !historyLoading &&
    version.state === "draft" && version.revision === current && version.snapshot.template_source
    ? <Button id="medical-document-edit" size={standalone ? "md" : "lg"} onClick={() => onEdit(version)}>{t("medical.documents.edit")}</Button> : null;
  const issuanceAction = issuance && version?.state === "finalized"
    ? <DocumentIssuanceEntry key={version.version_id} {...issuance} businessId={scope.business_id}
      versionId={version.version_id} beforeOpen={canLeave} onOpenChange={onIssuanceOpen} /> : null;
  return <div className="min-w-0 space-y-4" data-testid="medical-document-detail">
    {error ? <ErrorState message={getApiErrorMessage(error)} action={<Button onClick={() => setAttempt(value => value + 1)}>{t("common.retry")}</Button>} /> : !version ? <LoadingState /> : <>
      {!compact && <h2 className="break-words text-lg font-semibold">{version.snapshot.template.title}</h2>}
      <div className={standalone ? "flex flex-wrap items-center justify-between gap-2 border-b border-platforma-border pb-3" : "space-y-3"}>
        <div className={standalone ? "flex min-w-0 flex-wrap items-center gap-2" : "space-y-2"}>
          <p className={compact ? "patient-state inline-flex" : "text-sm"}>{stateLabel}</p>
          <PatientSignatureStatus signature={previewSignature} showTime />
          <p className="break-words text-sm text-platforma-subtle">{t("medical.registry.documentIdValue", { id: version.document_id })} · {t("medical.templates.version", { revision: version.revision })} · {version.snapshot.prepared_by.name} · {formatDateTime(version.created_at, undefined, true, localeByLanguage[language])}</p>
        </div>
        {standalone && editAction}
      </div>
      {version.snapshot.document_text !== undefined && version.state !== "finalized" ? <DocumentPdf key={`${version.version_id}-${language}`} scope={readScope}
        compact={compact} autoPreview={standalone} versionId={version.version_id} title={version.snapshot.template.title} onDenied={onDenied} /> : null}
      {standalone && version.state === "finalized" && <SignedDocumentReader scope={readScope} versionId={version.version_id} onDenied={onDenied} />}
      {standalone && version.snapshot.document_text !== undefined ? <details className="rounded-control border border-platforma-border px-4">
        <summary className="cursor-pointer py-3 font-semibold">{t("medical.documents.text")}</summary>
        <div className="whitespace-pre-wrap break-words pb-4 text-sm" data-testid="medical-document-text">{version.snapshot.document_text}</div>
      </details> : <div className={compact ? "whitespace-pre-wrap break-words rounded-control border border-platforma-border bg-platforma-surface p-4 text-sm leading-relaxed sm:p-6" : "whitespace-pre-wrap break-words text-sm"} data-testid="medical-document-text">{version.snapshot.document_text ?? version.snapshot.template.text}</div>}
      {compact ? <details className="rounded-control border border-platforma-border px-4">
        <summary className="cursor-pointer py-3 font-semibold">
          <span>{t("medical.documents.detailsActions")}</span>
          {version.state === "reviewed" ? <span className="font-normal text-platforma-subtle"> · {t("medical.signing.title")}</span> : null}
        </summary>
        <div className="space-y-3 pb-4">{documentActions}{standalone && issuanceAction}</div>
      </details> : documentActions}
      {!standalone && issuanceAction}
      {version.snapshot.reason ? <p className="whitespace-pre-wrap break-words text-sm">{t("medical.templates.reason")}: {version.snapshot.reason}</p> : null}
      {!standalone && editAction}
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
