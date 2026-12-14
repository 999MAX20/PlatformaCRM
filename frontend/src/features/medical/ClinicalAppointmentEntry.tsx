import { useVisitContext, VisitScope } from "../dentalWorkspace/VisitScope";
import { DocumentPanels } from "../dentalWorkspace/DocumentPanels";
import { OtherVisits } from "../dentalWorkspace/DocumentRows";
import { Banner, Block, Empty, Head, LinkBtn } from "../dentalWorkspace/elements";
import { PatientRecordPreview } from "./PatientRecordPreview";
import { CompletedExam } from "../dentalWorkspace/VisitHistory";
import { StartVisit, VisitPreparation } from "../dentalWorkspace/VisitPreparation";
import { useCrmConfirm } from "../../components/actions/useCrmConfirm";
import { useQueryClient } from "@tanstack/react-query";
import { ChevronDown } from "lucide-react";
import { offerPurchaseAfterCompletion } from "../procurement/PurchasePrompt";
import type { PurchasePromptScope } from "../../api/medicalPurchasePrompt";
import { refreshAppointmentQueries } from "../../lib/appointmentCache";
import { ClinicalViewNavigationProvider } from "./clinicalViewNavigation";
import { useCallback, useContext, useEffect, useImperativeHandle, useMemo, useRef, useState, type Ref, type RefObject } from "react";
import { createPortal } from "react-dom";
import { Link, useLocation } from "react-router";
import { ClinicalPageSlots } from "./clinicalPageSlots";
import axios from "axios";
import { isAppointmentPatientProfileRequired, medicalClinicalApi, type AppointmentClinicalContext } from "../../api/medicalClinical";
import { getApiErrorMessage } from "../../api/client";
import { Button } from "../../components/ui/Button";
import { Modal } from "../../components/ui/Modal";
import { Input } from "../../components/ui/Input";
import { SectionForbidden } from "../../app/routeGuards";
import { ErrorState, LoadingState } from "../../components/ui/StateViews";
import { useI18n } from "../../lib/i18n";
import { ClinicalDraftForm, type ClinicalDraftControl } from "./ClinicalDraftForm";
import { useUnsavedEntryWarning } from "../auth/useUnsavedEntryWarning";
import { Tabs } from "../../components/ui/Tabs";
import { ClinicalHistory } from "./ClinicalHistory";
import { AppointmentPreparationCard } from "./AppointmentPreparationCard";
import { ToothChart } from "./ToothChart";
import { SourceProposalEntry } from "./SourceProposalWorkspace";
import { AppointmentAssistants } from "./AppointmentAssistants";
import { DocumentCreationPage, documentStateKey, DocumentWorkspace, type DocumentCreationNavigation } from "./documents/DocumentWorkspace";
import { OrderWorkspace } from "./orders/OrderWorkspace";
import { ClinicalOverview } from "./ClinicalOverview";
import { ClinicalVisitPlans } from "./ClinicalVisitPlans";
import type { HistoryMemory } from "./clinicalHistoryNavigation";
import { hasPermission } from "../../lib/permissions";
import { useAuth } from "../auth/AuthProvider";
import { clinicalCardMemory, type ClinicalTab } from "./clinicalCardMemory";
import { MedicalFilesWorkspace, type MedicalFilesState, type MedicalFilesNavigation } from "./files/MedicalFilesWorkspace";

export type ClinicalEntryHandle = { beforeLeave: () => Promise<boolean> };

export function ClinicalAppointmentEntry({ businessId, appointmentId, appointmentCompleted = false, embedded = false, navigationRef, onDirtyChange, onInitialAccessDenied, initialTab, pageLayout = false, externalTab, onOpenDocuments, createDocument, onCreateDocumentHandled, documentCreation }: {
  appointmentCompleted?: boolean;
  documentCreation?: DocumentCreationNavigation;
  onOpenDocuments?: (create?: boolean | number) => void;
  createDocument?: number | false; onCreateDocumentHandled?: () => void;
  externalTab?: ClinicalTab; pageLayout?: boolean; initialTab?: ClinicalTab; businessId: number; appointmentId: number; embedded?: boolean; navigationRef?: Ref<ClinicalEntryHandle>; onDirtyChange?: (dirty: boolean) => void; onInitialAccessDenied?: () => void;
}) {
  const confirmCrm = useCrmConfirm();
  const { t } = useI18n();
  const { user } = useAuth();
  const cache = useQueryClient();
  const visitPage = useContext(VisitScope);
  const [completedVersion, setCompletedVersion] = useState<number | null>(null);
  const memory = useMemo(() => clinicalCardMemory(`${businessId}:${user?.id}`, appointmentId), [businessId, user?.id, appointmentId]);
  const [tab, setTabState] = useState<ClinicalTab>(initialTab ?? memory.tab);
  const setTab = (next: ClinicalTab) => { memory.tab = next; setTabState(next); };
  const restoreSectionFocus = useRef<ClinicalTab | null>(null);
  const historyMemory: HistoryMemory = useRef(memory.history);
  const [context, setContext] = useState<AppointmentClinicalContext | null>(null);
  const [error, setError] = useState<unknown>(null);
  const [loading, setLoading] = useState(true);
  const [open, setOpen] = useState(embedded);
  const [refresh, setRefresh] = useState(0);
  const lastExternalTab = useRef(externalTab);
  useEffect(() => {
    if (!externalTab) return;
    setTabState(externalTab);
    if (lastExternalTab.current !== externalTab && externalTab === "encounter") setRefresh(value => value + 1);
    lastExternalTab.current = externalTab;
  }, [externalTab]);
  useEffect(() => {
    if (!context || restoreSectionFocus.current !== tab) return;
    restoreSectionFocus.current = null;
    document.getElementById(`clinical-${appointmentId}-tab-${tab}`)?.focus();
  }, [appointmentId, context, tab]);
  const [dirty, setDirty] = useState(false);
  const [toothOpen, setToothOpen] = useState(false);
  const [navigationBusy, setNavigationBusy] = useState(false);
  const toothNavigation = useRef<ClinicalEntryHandle>(null);
  const [fileState, setFileState] = useState<MedicalFilesState>({ dirty: false, pending: false });
  const fileGuard = useRef(fileState);
  const onFilesState = useCallback((value: MedicalFilesState) => { fileGuard.current = value; setFileState(value); }, []);
  const [confirmClose, setConfirmClose] = useState(false);
  const [closing, setClosing] = useState(false);
  const [closeFailed, setCloseFailed] = useState(false);
  const draftControl = useRef<ClinicalDraftControl>(null);
  const closeInFlight = useRef(false);
  const workspacePending = useRef(false);
  const onWorkspacePending = useCallback((value: boolean) => { workspacePending.current = value; setNavigationBusy(value || documentEditor.current); }, []);
  const leaveRequest = useRef<((allowed: boolean) => void) | null>(null);
  const completionOffer = useRef<PurchasePromptScope | null>(null);
  const offerAfterLeave = useCallback(() => {
    const scope = completionOffer.current; completionOffer.current = null;
    if (scope) offerPurchaseAfterCompletion(scope);
  }, []);
  useEffect(() => () => offerAfterLeave(), [offerAfterLeave]);
  const documentEditor = useRef(false);
  const onDocumentEditor = useCallback((value: boolean) => { documentEditor.current = value; setNavigationBusy(value || workspacePending.current); }, []);
  const canEditDocument = useCallback(() => !draftControl.current?.isPending(), []);
  const dentalPage = !!visitPage && pageLayout;
  const [admitted, setAdmitted] = useState(false);
  const admittedScope = useRef<string | null>(null);
  useUnsavedEntryWarning(dirty || fileState.dirty);
  useEffect(() => { onDirtyChange?.(dirty || fileState.dirty || fileState.pending || toothOpen || navigationBusy); }, [dirty, fileState.dirty, fileState.pending, toothOpen, navigationBusy, onDirtyChange]);
  const focusId = `clinical-open-${businessId}-${appointmentId}`;
  const showCompleted = pageLayout && appointmentCompleted && externalTab === "encounter";
  useEffect(() => {
    if (showCompleted || completedVersion) return;
    const controller = new AbortController();
    setLoading(true); setContext(null); setError(null); setDirty(false);
    medicalClinicalApi.appointmentContext({ business_id: businessId, appointment_id: appointmentId }, controller.signal)
      .then(value => {
        if (controller.signal.aborted) return;
        if (pageLayout) setTabState(current => (current === "orders" || current === "files") && !value.sections?.[current] ? "encounter" : current);
        setContext(value); setAdmitted(true); admittedScope.current = `${businessId}:${appointmentId}`;
      })
      .catch(cause => {
        if (controller.signal.aborted) return;
        setError(cause);
        if (axios.isAxiosError(cause) && (dentalPage ? [401, 403].includes(cause.response?.status ?? 0)
          : cause.response?.status === 403 && admittedScope.current !== businessId + ":" + appointmentId)) onInitialAccessDenied?.();
      })
      .finally(() => { if (!controller.signal.aborted) setLoading(false); });
    return () => controller.abort();
  }, [businessId, appointmentId, refresh, open, completedVersion, showCompleted, onInitialAccessDenied, pageLayout, dentalPage]);
  const status = axios.isAxiosError(error) ? error.response?.status : undefined;
  const needsProfile = isAppointmentPatientProfileRequired(error);
  function resolveLeave(allowed: boolean) {
    leaveRequest.current?.(allowed); leaveRequest.current = null;
  }
  const finishClose = () => { setConfirmClose(false); if (!embedded) setOpen(false); setDirty(false); resolveLeave(true); offerAfterLeave(); };
  const keepEditing = () => { setConfirmClose(false); resolveLeave(false); };
  async function beforeLeave() {
    if (toothNavigation.current && !(await toothNavigation.current.beforeLeave())) return false;
    if (fileGuard.current.pending || (fileGuard.current.dirty && !(await confirmCrm(t("medical.clinical.discard"))))) return false;
    if (documentEditor.current || workspacePending.current || closeInFlight.current || draftControl.current?.isPending() || leaveRequest.current) return false;
    if (draftControl.current?.isDirty() && context?.encounter) {
      setCloseFailed(false); setConfirmClose(true);
      return new Promise<boolean>(resolve => { leaveRequest.current = resolve; });
    }
    const allowed = !dirty || (await confirmCrm(t("medical.clinical.discard")));
    if (allowed) offerAfterLeave();
    return allowed;
  }
  useImperativeHandle(navigationRef, () => ({ beforeLeave }));
  async function selectPageTab(next: ClinicalTab) {
    if (next === tab) return;
    if (!(await beforeLeave())) {
      document.getElementById(`clinical-${appointmentId}-tab-${tab}`)?.focus();
      return;
    }
    restoreSectionFocus.current = next;
    setTab(next);
    if (next === "encounter") {
      // A draft saved before opening another section may have a newer version.
      reload();
    }
  }
  useEffect(() => () => resolveLeave(false), []);
  const close = async () => {
    if (fileGuard.current.pending || (fileGuard.current.dirty && !(await confirmCrm(t("medical.clinical.discard"))))) return;
    if (documentEditor.current || workspacePending.current || closeInFlight.current || draftControl.current?.isPending()) return;
    if (draftControl.current?.isDirty() && context?.encounter) { setCloseFailed(false); setConfirmClose(true); return; }
    if (dirty && !(await confirmCrm(t("medical.clinical.discard")))) return;
    finishClose();
  };
  async function saveAndClose() {
    if (closeInFlight.current) return;
    closeInFlight.current = true; setClosing(true); setCloseFailed(false);
    try {
      if (await draftControl.current?.save()) finishClose();
      else setCloseFailed(true);
    } finally { closeInFlight.current = false; setClosing(false); }
  }
  const denied = useCallback((cause: unknown) => {
    setContext(null); setError(cause); setDirty(false); setConfirmClose(false);
    if (dentalPage && axios.isAxiosError(cause) && [401, 403].includes(cause.response?.status ?? 0)) onInitialAccessDenied?.();
  }, [dentalPage, onInitialAccessDenied]);
  const reload = () => { setLoading(true); setContext(null); setError(null); setRefresh(value => value + 1); };
  const completedEncounter = (versionId: number) => {
    if (context?.encounter && !pageLayout) completionOffer.current = { business_id: businessId, encounter_id: context.encounter.id };
    setContext(null); setDirty(false); setCompletedVersion(versionId); setError(null);
    memory.tab = "overview";
    void refreshAppointmentQueries(cache);
  };
  const waitingForProfile = <>
    <p role="status">{t(pageLayout ? "medical.preparation.waitForProfile" : "medical.clinical.noProfile")}</p>
    <Button variant="secondary" onClick={reload}>{t("common.refresh")}</Button>
  </>;
  const preparation = pageLayout ? <AppointmentPreparationCard phase="preparation" title={t("medical.preparation.title")} testId="clinical-preparation">
    {waitingForProfile}
  </AppointmentPreparationCard> : <div className="space-y-3 py-4" data-testid="clinical-preparation">{waitingForProfile}</div>;
  const completedActions = <>
    <p role="status" className="text-sm">{t("medical.completion.done")}</p>
    {pageLayout && user?.capabilities?.[String(businessId)]?.medical_workspace?.record_registry && <div className="flex flex-wrap gap-4">
      <Link className="entity-text-link platforma-focus-ring"
        to={`/app/appointments/${appointmentId}?tab=timeline${completedVersion ? `&exam=${completedVersion}` : ""}`}>
        {t("medical.history.viewExam")}
      </Link>
      {hasPermission(user, businessId, "medical_documents") &&
        <Link className="entity-text-link platforma-focus-ring" to={`/app/appointments/${appointmentId}?tab=documents`}>
          {t("medical.documents.title")}
        </Link>}
    </div>}
  </>;
  const completion = pageLayout && visitPage && user?.capabilities?.[String(businessId)]?.medical_workspace?.record_registry ?
    <CompletedExam version={completedVersion} /> : pageLayout ? <AppointmentPreparationCard phase="completed" title={t("medical.history.completedExam")} testId="encounter-completed">
    {completedActions}
  </AppointmentPreparationCard> : <div className="space-y-3 py-4" data-testid="encounter-completed">{completedActions}</div>;
  const workspace = (showCompleted || completedVersion) ? completion : loading ? <LoadingState /> : needsProfile ? preparation : error ? <ErrorState error={error} onReadRetry={reload} message={status === 401 || status === 403 ? t("medical.denied") : getApiErrorMessage(error)}
    action={<Button size="lg" variant="secondary" onClick={reload}>{t("common.retry")}</Button>} /> : context ?
    <ClinicalWorkspace toothNavigation={toothNavigation} onToothOpen={setToothOpen} pageLayout={pageLayout} onCompleted={completedEncounter} compact={embedded} onPending={onWorkspacePending} historyMemory={historyMemory}
      tab={tab} onTabChange={pageLayout ? selectPageTab : setTab} draftControl={draftControl} context={context} onChanged={reload} onDirty={setDirty} onDenied={denied}
      onDocumentEditor={onDocumentEditor} canEditDocument={canEditDocument} onFilesState={onFilesState} onOpenDocuments={onOpenDocuments} saveErrorInDialog={confirmClose}
      createDocument={createDocument} onCreateDocumentHandled={onCreateDocumentHandled} documentCreation={documentCreation} /> : null;
  if (!open && (status === 401 || status === 403)) return null;
  return <div className={pageLayout ? "appointment-clinical-entry" : "mt-4"} data-testid="clinical-appointment-entry">
    {loading && !open ? <LoadingState /> : !open && needsProfile ? preparation : !open && error ? <ErrorState error={error} onReadRetry={reload}
      message={getApiErrorMessage(error)}
      action={<Button size="lg" variant="secondary" onClick={reload}>{t("common.retry")}</Button>} /> : null}
    {!embedded ? <div className="flex flex-wrap gap-2">{admitted ? <Button size="lg" variant="secondary" data-focus-return-id={focusId} onClick={() => {
      setLoading(true); setContext(null); setError(null); setOpen(true);
    }}>{t("medical.clinical.open")}</Button> : null}
    {context ? <SourceProposalEntry scope={{ business_id: businessId, patient_id: context.patient.id, source_appointment_id: appointmentId }} /> : null}</div> : null}
    <ClinicalViewNavigationProvider sharedMemory={memory.views}>{embedded ? <section data-testid="clinical-workspace">{workspace}</section> :
      <Modal open={open} onClose={close} size="xl" title={t("medical.clinical.title")} testId="clinical-workspace" closeOnBackdrop={false} focusReturnId={focusId}>{workspace}</Modal>}
    </ClinicalViewNavigationProvider>
    <Modal open={confirmClose && open} onClose={() => { if (!closeInFlight.current) keepEditing(); }}
      title={t("medical.clinical.unsavedTitle")} size="sm" closeOnBackdrop={false} testId="clinical-unsaved">
      <div className="space-y-4">
        {closeFailed ? <p role="alert" className="text-sm text-platforma-text">{t("medical.clinical.closeFailed")}</p> : null}
        <div className="flex flex-wrap gap-3">
          <Button size="lg" isLoading={closing} onClick={() => void saveAndClose()}>{t("medical.clinical.saveClose")}</Button>
          <Button size="lg" variant="secondary" disabled={closing} onClick={keepEditing}>{t("medical.clinical.continueEditing")}</Button>
          <Button size="lg" variant="secondary" disabled={closing} onClick={finishClose}>{t("medical.clinical.leaveUnsaved")}</Button>
        </div>
      </div>
    </Modal>
  </div>;
}

function ClinicalWorkspace({ onCompleted, context, onChanged, onDirty, onDenied, draftControl, onDocumentEditor, canEditDocument, tab, onTabChange, historyMemory, compact = false, onPending, onFilesState, pageLayout = false, toothNavigation, onToothOpen, onOpenDocuments, createDocument, onCreateDocumentHandled, documentCreation, saveErrorInDialog }: {
  documentCreation?: DocumentCreationNavigation;
  saveErrorInDialog: boolean;
  onOpenDocuments?: (create?: boolean | number) => void;
  createDocument?: number | false; onCreateDocumentHandled?: () => void;
  toothNavigation: RefObject<ClinicalEntryHandle | null>; onToothOpen: (open: boolean) => void;
  onCompleted: (versionId: number) => void;
  onFilesState: (state: MedicalFilesState) => void;
  pageLayout?: boolean; compact?: boolean;
  onPending: (pending: boolean) => void;
  historyMemory: HistoryMemory;
  tab: ClinicalTab; onTabChange: (tab: ClinicalTab) => void;
  onDocumentEditor: (open: boolean) => void; canEditDocument: () => boolean;
  draftControl: Ref<ClinicalDraftControl>;
  context: AppointmentClinicalContext; onChanged: () => void; onDirty: (value: boolean) => void; onDenied: (cause: unknown) => void;
}) {
  const confirmCrm = useCrmConfirm();
  const { t } = useI18n();
  const { user } = useAuth();
  const cache = useQueryClient();
  const [number, setNumber] = useState("");
  const automatic = context.reserved_number !== undefined;
  const pageSlots = useContext(ClinicalPageSlots);
  const page = useVisitContext(context);
  const location = useLocation();
  const tabPrefix = `clinical-${context.appointment.id}`;
  const pageTabs: { value: ClinicalTab; label: string }[] = [{ value: "encounter", label: t("medical.clinical.note") }];
  if (context.owner_read_only) pageTabs.push({ value: "plan", label: t("medical.clinical.plan") });
  if (context.sections?.orders) pageTabs.push({ value: "orders", label: t("medical.orders.title") });
  if (context.sections?.files) pageTabs.push({ value: "files", label: t("medical.files.title") });
  const showPageTabs = pageLayout && tab !== "documents" && pageTabs.length > 1;
  const planScope = useMemo(() => ({ business_id: context.business_id, patient_id: context.patient.id,
    appointment_id: context.appointment.id }), [context]);
  const fileScope = useMemo(() => context.active_record ? { ...planScope, record_id: context.active_record.id,
    encounter_id: context.encounter?.id } : null, [context, planScope]);
  const filesNavigation = useRef<MedicalFilesNavigation>(null);
  const filesPanel = useRef<HTMLDetailsElement>(null);
  const [openedFiles, setOpenedFiles] = useState(false);
  const [pending, setPending] = useState(false);
  const [assistantPending, setAssistantPending] = useState(false);
  const [toothEditorOpen, setToothEditorOpen] = useState(false);
  const onToothEditorOpen = useCallback((open: boolean) => { setToothEditorOpen(open); onToothOpen(open); }, [onToothOpen]);
  useEffect(() => { onPending(pending || assistantPending); return () => onPending(false); }, [pending, assistantPending, onPending]);
  const [error, setError] = useState<unknown>(null);
  const request = useRef<{ fingerprint: string; key: string } | null>(null);
  const controller = useRef(new AbortController());
  useEffect(() => { const active = new AbortController(); controller.current = active; return () => active.abort(); }, []);
  async function create() {
    if (pending) return;
    const scope = { business_id: context.business_id, patient_id: context.patient.id, appointment_id: context.appointment.id };
    const payload = context.active_record ? { ...scope, record_id: context.active_record.id,
      expected_patient_revision: context.patient.revision, expected_appointment_updated_at: context.appointment.updated_at } :
      { ...scope, ...(number.trim() ? { number: number.trim() } : {}), expected_patient_revision: context.patient.revision };
    const fingerprint = JSON.stringify(payload);
    if (request.current?.fingerprint !== fingerprint) request.current = { fingerprint, key: crypto.randomUUID() };
    setPending(true); setError(null);
    const signal = controller.current.signal;
    try {
      if ("record_id" in payload) {
        await medicalClinicalApi.openEncounter(payload, request.current.key, signal);
        void refreshAppointmentQueries(cache);
      } else await medicalClinicalApi.openRecord(payload, request.current.key, signal);
      if (!signal.aborted) {
        onDirty(false);
        if (page && tab === "documents" && "record_id" in payload) {
          onPending(false);
          page.select("visit");
        }
        onChanged();
      }
    } catch (cause) {
      if (!signal.aborted) {
        if (axios.isAxiosError(cause) && [401, 403].includes(cause.response?.status ?? 0)) onDenied(cause);
        else setError(cause);
      }
    } finally { if (!signal.aborted) setPending(false); }
  }
  const canReadDocuments = hasPermission(user, context.business_id, "medical_documents");
  const canCreateDocument = canReadDocuments && !context.owner_read_only
    && hasPermission(user, context.business_id, "medical_documents", "create");
  const pageFiles = !!page && !!fileScope && !!context.sections?.files &&
    hasPermission(user, context.business_id, "medical_files");
  if ((documentCreation && !canCreateDocument) || (tab === "documents" && !canReadDocuments && !pageFiles)
    || ((tab === "orders" || tab === "files") && !context.sections?.[tab])) {
    return <SectionForbidden />;
  }
  if (documentCreation) return context.encounter ?
    <DocumentCreationPage key={context.encounter.id} context={context} navigation={documentCreation} onPending={onDocumentEditor} /> :
    <p role="status">{t("medical.clinical.noEncounter")}</p>;
  if (page && pageLayout && tab === "documents") {
    const { appointment, encounter } = context;
    const search = new URLSearchParams(location.search);
    const section = search.get("section");
    const attachmentsOnly = !encounter && canReadDocuments && !!page.templates && !pageFiles;
    if (section === "files" && !pageFiles && (!attachmentsOnly || search.has("tooth")) || !canReadDocuments && (section === "form" || section === "form058" ||
      search.get("form") === "058" || section === "medical")) return <SectionForbidden />;
    const source = encounter ? {
      encounterId: encounter.id, appointmentId: appointment.id, versionId: encounter.version_id,
      startedAt: encounter.started_at ?? appointment.start_at, branchId: appointment.branch_id,
      finalized: encounter.state === "finalized",
    } : undefined;
    return <>
      {pageSlots?.completion && canReadDocuments && !encounter && context.active_record && context.actions.open_encounter &&
        createPortal(<StartVisit create={create} pending={pending} disabled={page.busy} />, pageSlots.completion)}
      {!!error && <div className="pv-native"><ErrorState error={error} onReadRetry={onChanged} /></div>}
      <DocumentPanels recordFilesOnly={attachmentsOnly}
      forms={canReadDocuments && <PatientRecordPreview scope={planScope} clientId={page.visit.client ?? undefined}
        returnTo={location.pathname + location.search} appointmentSource={source} />}
      files={pageFiles && fileScope && <MedicalFilesWorkspace scope={fileScope} active entityPage patientPresentation
        initialTooth={Number(search.get("tooth")) || undefined} initialCurrentEncounter={!!encounter}
        onState={onFilesState} onDenied={onDenied} navigationRef={filesNavigation} />}>
      {canReadDocuments && <>
        {encounter ? <DocumentWorkspace context={context} active onEditor={onDocumentEditor} canEdit={canEditDocument}
          createRequested={createDocument} onCreateHandled={onCreateDocumentHandled}
          onCreatePage={canCreateDocument && onOpenDocuments ? () => onOpenDocuments(true) : undefined} /> :
          <>
            <Banner title={t("dental.page.beforeExam")} desc={t("dental.page.needExam")}>
              <LinkBtn onClick={() => page.select("visit")}>{t("dental.page.toPreparation")}</LinkBtn>
            </Banner>
            <Block data-testid="medical-documents">
              <Head title={t("dental.page.visitDocs", { id: appointment.id })} />
              <Empty title={t("dental.page.docEmpty")} desc={t("dental.page.docHint")} />
            </Block>
          </>}
        <OtherVisits stateKey={documentStateKey} />
      </>}
      </DocumentPanels>
    </>;
  }
  const administration = <>
    <aside className="flex min-w-0 flex-wrap items-center gap-x-5 gap-y-2 border-b border-platforma-border pb-3">
      {!compact ? <h2 className="break-words text-lg font-semibold text-platforma-text">{context.patient.full_name}</h2> : null}
      <p className="text-sm text-platforma-subtle">{t(`medical.${context.patient.identity_status}`)}</p>
      {context.active_record ? <p className="break-words text-sm">{t("medical.clinical.number")}: {context.active_record.number}</p> : null}
      {context.patient.identity_status !== "verified" ? <p role="status" className="text-sm text-platforma-subtle">{t("medical.clinical.verifyFirst")}</p> : null}
      {compact && !pageLayout ? <SourceProposalEntry scope={{ business_id: context.business_id, patient_id: context.patient.id, source_appointment_id: context.appointment.id }} /> : null}
    </aside>
    {!context.owner_read_only && hasPermission(user, context.business_id, "medical_participation", "create") &&
      <AppointmentAssistants key={`${context.business_id}:${context.appointment.id}`} scope={planScope} onPending={setAssistantPending} />}
    </>;
  const recordInput = <div className="min-w-0 space-y-1">
          <Input label={t("medical.clinical.number")} value={number} maxLength={64} disabled={pending}
            placeholder={automatic ? context.reserved_number ?? t("medical.clinical.automaticNumber") : undefined}
            className="max-md:scroll-mb-32"
            onFocus={event => event.currentTarget.scrollIntoView({ block: "nearest" })}
            autoComplete="off" aria-describedby={automatic ? `${tabPrefix}-number-hint` : undefined}
            onChange={event => { setNumber(event.target.value); onDirty(Boolean(event.target.value)); }} />
          {automatic && <p id={`${tabPrefix}-number-hint`} className="text-sm text-platforma-subtle">
            {context.reserved_number ? t("medical.clinical.reservedNumber", { number: context.reserved_number })
              : t("medical.clinical.assignOnOpen")} {t("medical.clinical.keepNumber")}
          </p>}
        </div>;
  const openingError = error ? <ErrorState message={getApiErrorMessage(error)} action={axios.isAxiosError(error) && error.response?.status === 409 ?
          <Button size="lg" variant="secondary" onClick={async () => {
            if (!number || (await confirmCrm(t("medical.clinical.discard")))) onChanged();
          }}>{t("medical.clinical.reload")}</Button> : undefined} /> : null;
  if (page && pageLayout && tab === "encounter" && !context.encounter) {
    return <VisitPreparation context={context} administration={administration} input={recordInput}
      error={openingError} create={create} pending={pending} invalid={!automatic && !number.trim()}
      cancel={() => { setNumber(""); onDirty(false); }} reload={onChanged} />;
  }
  if (page && pageLayout && tab === "encounter" && context.encounter) {
    const openFiles = fileScope && context.sections?.files ? async (tooth: number) => {
      if (!filesPanel.current) return;
      filesPanel.current.open = true;
      setOpenedFiles(true);
      requestAnimationFrame(async () => {
        if (await filesNavigation.current?.openTooth(tooth)) filesPanel.current?.scrollIntoView({ block: "center" });
      });
    } : undefined;
    return <>
      {pageSlots?.context && createPortal(<details className="appointment-administration">
        <summary className="platforma-focus-ring">{t("medical.pageAdministration")}<ChevronDown size={18} aria-hidden /></summary>
        {administration}</details>, pageSlots.context)}
      <ClinicalDraftForm context={context} pageLayout draftControl={draftControl} onDirty={onDirty} onDenied={onDenied}
        onReload={onChanged} onCompleted={onCompleted} saveErrorInDialog={saveErrorInDialog}
        onOpenDocuments={canReadDocuments ? onOpenDocuments : undefined} canCreateDocument={canCreateDocument}
        interactionBlocked={toothEditorOpen}
        chart={<ToothChart context={context} onDenied={onDenied} compact navigationRef={toothNavigation}
          onOpenChange={onToothEditorOpen} onFiles={openFiles} />}
        orders={context.sections?.orders && <OrderWorkspace compact context={context} active onEditor={onDocumentEditor}
          canEdit={canEditDocument} />}
        extra={fileScope && context.sections?.files && <details ref={filesPanel} className="block-ui"
          onToggle={event => { if (event.currentTarget.open) setOpenedFiles(true); }}>
          <summary>{t("medical.files.title")}</summary>
          {openedFiles && <div className="pv-native"><MedicalFilesWorkspace scope={fileScope} active initialCurrentEncounter
            onState={onFilesState} onDenied={onDenied} navigationRef={filesNavigation} /></div>}
        </details>} />
    </>;
  }
  return <div className={pageLayout ? "appointment-clinical-workspace" : "min-w-0 space-y-4"}>
    {pageLayout && pageSlots?.context ? createPortal(<details className="appointment-administration"><summary className="platforma-focus-ring">{t("medical.pageAdministration")}<ChevronDown size={18} aria-hidden /></summary>{administration}</details>, pageSlots.context) : administration}
    <div className="min-w-0 space-y-4">
      {showPageTabs && <Tabs value={tab} onChange={onTabChange} idPrefix={tabPrefix} ariaLabel={t("medical.clinical.title")}
        options={pageTabs} appearance="underline" className="appointment-visit-subnav [&_[role=tab]]:min-h-11" />}
      {!pageLayout && <details open><summary hidden className="entity-clinical-sections">{t("medical.clinical.title")}</summary>
      <Tabs value={tab} onChange={async next => { if (pageLayout && toothNavigation.current && !(await toothNavigation.current.beforeLeave())) return; onTabChange(next); }} idPrefix={tabPrefix} ariaLabel={t("medical.clinical.title")}
        className="[&_[role=tab]]:min-h-11" appearance="underline"
        options={[{ value: "overview", label: t("medical.overview.title") }, { value: "encounter", label: t("medical.clinical.note") }, { value: "history", label: t("medical.clinical.history") }, { value: "teeth", label: t("medical.tooth.title") },
          { value: "plan", label: t("medical.clinical.plan") },
          ...(context.sections?.files ? [{ value: "files" as const, label: t("medical.files.title") }] : []),
          ...(canReadDocuments ? [{ value: "documents" as const, label: t("medical.documents.title") }] : []),
          ...(context.sections?.orders ? [{ value: "orders" as const, label: t("medical.orders.title") }] : [])]} />
      </details>}
      <div role={pageLayout ? undefined : "tabpanel"} id={`${tabPrefix}-panel-overview`} aria-labelledby={pageLayout ? undefined : `${tabPrefix}-tab-overview`} hidden={tab !== "overview"}>
        {tab === "overview" ? <ClinicalOverview context={context} onDenied={onDenied} onNavigate={next => {
          onTabChange(next);
          requestAnimationFrame(() => document.getElementById(`${tabPrefix}-tab-${next}`)?.focus());
        }} /> : null}
      </div>
      <div role={pageLayout ? undefined : "tabpanel"} id={`${tabPrefix}-panel-${tab === "plan" ? "encounter" : "plan"}`} aria-labelledby={pageLayout ? undefined : `${tabPrefix}-tab-${tab === "plan" ? "encounter" : "plan"}`} hidden />
      <div role={pageLayout && !showPageTabs ? undefined : "tabpanel"} id={`${tabPrefix}-panel-${tab === "plan" ? "plan" : "encounter"}`} aria-labelledby={pageLayout && !showPageTabs ? undefined : `${tabPrefix}-tab-${tab === "plan" ? "plan" : "encounter"}`} hidden={tab !== "encounter" && tab !== "plan"} className="space-y-4">
      {tab === "plan" ? <ClinicalVisitPlans scope={planScope} entry="plan" /> : null}
      {context.encounter ? (!pageLayout || tab === "encounter" || tab === "plan") && <ClinicalDraftForm onOpenDocuments={canReadDocuments ? onOpenDocuments : undefined} canCreateDocument={canCreateDocument} interactionBlocked={toothEditorOpen} saveErrorInDialog={saveErrorInDialog} pageLayout={pageLayout} chart={pageLayout ? <ToothChart context={context} onDenied={onDenied} compact navigationRef={toothNavigation} onOpenChange={onToothEditorOpen} /> : undefined} onCompleted={onCompleted} view={tab === "plan" ? "plan" : "encounter"} draftControl={draftControl} context={context} onDirty={onDirty} onDenied={onDenied} onReload={onChanged} /> : (() => {
        const ready = pageLayout && context.actions.open_encounter;
        const content = <>
        <p role="status" className="text-sm text-platforma-subtle">{t(context.readiness === "identity_required"
          ? pageLayout ? "medical.preparation.waitForIdentity" : "medical.clinical.verifyFirst"
          : ready ? "medical.preparation.identityVerified" : context.active_record ? "medical.clinical.noEncounter" : "medical.clinical.noRecord")}</p>
        {context.readiness === "identity_required" && <Button variant="secondary" onClick={onChanged}>{t("common.refresh")}</Button>}
        {context.actions.create_record && recordInput}
        {context.actions.create_record || context.actions.open_encounter ? <Button size="lg" isLoading={pending}
          disabled={context.actions.create_record && !automatic && !number.trim()} onClick={() => void create()}>
          {t(context.active_record ? "medical.clinical.start" : "medical.clinical.createRecord")}</Button> : null}
        {ready && <p className="text-sm text-platforma-subtle">{t("medical.preparation.afterStart")}</p>}
        {openingError}
        </>;
        return pageLayout ? <AppointmentPreparationCard phase={ready ? "examination" : "preparation"}
          title={t(ready ? "medical.preparation.patientReady" : "medical.preparation.title")}>{content}</AppointmentPreparationCard>
          : <div className="space-y-4">{content}</div>;
      })()}
      </div>
      <div role={pageLayout ? undefined : "tabpanel"} id={`${tabPrefix}-panel-teeth`} aria-labelledby={pageLayout ? undefined : `${tabPrefix}-tab-teeth`} hidden={tab !== "teeth"}>
        {tab === "teeth" ? <ToothChart context={context} onDenied={onDenied} onFiles={fileScope ? async tooth => {
          if (!(await filesNavigation.current?.openTooth(tooth))) return;
          onTabChange("files");
          requestAnimationFrame(() => document.getElementById(`${tabPrefix}-tab-files`)?.focus());
        } : undefined} /> : null}
      </div>
      <div role={pageLayout ? undefined : "tabpanel"} id={`${tabPrefix}-panel-history`} aria-labelledby={pageLayout ? undefined : `${tabPrefix}-tab-history`} hidden={tab !== "history"}>
        {tab === "history" ? <ClinicalHistory context={context} onDenied={onDenied} memory={historyMemory} /> : null}
      </div>
      <div role={pageLayout ? undefined : "tabpanel"} id={`${tabPrefix}-panel-documents`} aria-labelledby={pageLayout ? undefined : `${tabPrefix}-tab-documents`} hidden={tab !== "documents"}>
        {context.encounter && canReadDocuments ? <DocumentWorkspace context={context} active={tab === "documents"} onEditor={onDocumentEditor} canEdit={canEditDocument}
          createRequested={createDocument} onCreateHandled={onCreateDocumentHandled}
          onCreatePage={pageLayout && canCreateDocument && onOpenDocuments ? () => onOpenDocuments(true) : undefined} /> :
          <p className="text-sm text-platforma-subtle">{t("medical.clinical.noEncounter")}</p>}
      </div>
      <div role={pageLayout && !showPageTabs ? undefined : "tabpanel"} id={`${tabPrefix}-panel-orders`} aria-labelledby={pageLayout && !showPageTabs ? undefined : `${tabPrefix}-tab-orders`} hidden={tab !== "orders"}>
        {context.encounter && context.sections?.orders ? (!pageLayout || tab === "orders") && <OrderWorkspace context={context} active={tab === "orders"} onEditor={onDocumentEditor} canEdit={canEditDocument} /> :
          <p className="text-sm text-platforma-subtle">{t("medical.clinical.noEncounter")}</p>}
      </div>
      <div role={pageLayout && !showPageTabs ? undefined : "tabpanel"} id={`${tabPrefix}-panel-files`} aria-labelledby={pageLayout && !showPageTabs ? undefined : `${tabPrefix}-tab-files`} hidden={tab !== "files"}>
        {fileScope && context.sections?.files ? (!pageLayout || tab === "files") && <MedicalFilesWorkspace scope={fileScope} active={tab === "files"}
          initialCurrentEncounter={pageLayout} onState={onFilesState} onDenied={onDenied} navigationRef={filesNavigation} /> :
          <p className="text-sm text-platforma-subtle">{t("medical.clinical.noRecord")}</p>}
      </div>
    </div>
  </div>;
}
