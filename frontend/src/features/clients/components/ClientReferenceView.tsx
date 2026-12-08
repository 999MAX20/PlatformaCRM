import { useCrmConfirm } from "../../../components/actions/useCrmConfirm";
import { Archive, ArchiveRestore, ArrowLeft, ArrowRight, CalendarDays, Pencil, Tag, UserRound, WalletCards } from "lucide-react";
import { lazy, Suspense, useCallback, useEffect, useRef, useState } from "react";
import { Link, Navigate, useBlocker, useLocation, useNavigate, useParams } from "react-router";
import { legacyClientTab, patientSectionPath, patientSectionTab } from "../patientSections";
import { Button } from "../../../components/ui/Button";
import { ActionMenu, type ActionMenuItem } from "../../../components/ui/ActionMenu";
import { SectionForbidden } from "../../../app/routeGuards";
import { ErrorState, LoadingState } from "../../../components/ui/StateViews";
import { normalizeAppError } from "../../../api/appError";
import { usePatientClinicalScope } from "../../medical/usePatientClinicalScope";
import type { MedicalFilesState } from "../../medical/files/MedicalFilesWorkspace";
import { useUnsavedEntryWarning } from "../../auth/useUnsavedEntryWarning";
import { Tabs } from "../../../components/ui/Tabs";
import { StatusBadge } from "../../../components/ui/StatusBadge";
import { EntityAttachmentsPanel } from "../../../components/crm/drawers/EntityAttachmentsPanel";
import { CustomFieldsEditor } from "../../../components/crm/drawers/EntityCustomFieldsPanel";
import { useI18n } from "../../../lib/i18n";
import { formatDateTime } from "../../../lib/format";
import type { Appointment, Client, CrmCardPayload } from "../../../types";
import { useActiveBusiness } from "../../../hooks/useBusiness";
import { useAuth } from "../../auth/AuthProvider";
import { canViewVisitPlans, hasPermission } from "../../../lib/permissions";
import { ClientPatientOverview } from "./ClientPatientOverview";
import { usePatientRoute } from "../../medical/PatientWorkspaceScope";
import { useClientMedicalSummary } from "../hooks/useClientMedicalSummary";
import type { ClinicalEntryHandle } from "../../medical/ClinicalAppointmentEntry";
import { PaymentsButton } from "../../payments/PaymentsButton";
import { TasksList, TimelineList, ConversationsList } from "./ClientWorkspaceSections";
import type { CalendarVisit } from "../../calendar/components/CalendarAppointmentDialog";
import { appointmentDisplayStatus } from "../../calendar/appointmentDisplayStatus";
import "../../medical/entityPages.css";
import "../clientReference.css";

const PatientClinicalPanel = lazy(() => import("../../medical/PatientClinicalPanel").then(module => ({ default: module.PatientClinicalPanel })));
const PatientAdministrationPanel = lazy(() => import("../../medical/PatientAdministrationPanel").then(module => ({ default: module.PatientAdministrationPanel })));
const PatientVisits = lazy(() => import("./PatientVisits").then(module => ({ default: module.PatientVisits })));
const ClientPaymentsPanel = lazy(() => import("./ClientPaymentsPanel").then(module => ({ default: module.ClientPaymentsPanel })));
const PatientDocumentSection = lazy(() => import("./PatientDocumentSection"));
const CalendarAppointmentDialog = lazy(() => import("../../calendar/components/CalendarAppointmentDialog")
  .then(module => ({ default: module.CalendarAppointmentDialog })));

type Props = {
  client: Client; card: CrmCardPayload; appointments: Appointment[]; recentAppointments: Appointment[]; upcoming?: Appointment;
  editState: { dirty: boolean; pending: boolean }; medical: boolean; userId: number; timeZone: string; canEdit: boolean; canBook: boolean;
  onEdit: () => void; onTag: () => void; archiveAction?: { pending: boolean; onSelect: () => void }; createTaskAction: React.ReactNode;
};

export function ClientReferenceView({ client, card, appointments, recentAppointments, upcoming, editState, medical, userId, timeZone, canEdit, canBook, onEdit, onTag, archiveAction, createTaskAction }: Props) {
  const confirmCrm = useCrmConfirm();
  const { t, language } = useI18n();
  const patientPath = usePatientRoute();
  const location = useLocation();
  const navigate = useNavigate();
  const { section } = useParams();
  const patientPage = location.pathname.startsWith("/app/patients/");
  const { user } = useAuth();
  const { business } = useActiveBusiness();
  const [bookingWindow, setBookingWindow] = useState<CalendarVisit | null>(null);
  const unifiedBooking = patientPage && business?.id === client.business &&
    user?.capabilities?.[String(client.business)]?.business_type === "dentistry";
  const canViewAppointments = hasPermission(user, client.business, "appointments");
  const openBooking = unifiedBooking && canViewAppointments ? (appointment: Appointment) => {
    if (appointment.business === client.business && appointment.client === client.id) setBookingWindow({ appointment });
  } : undefined;
  const canViewConversations = hasPermission(user, client.business, "conversations");
  const canViewTasks = hasPermission(user, client.business, "tasks", "view");
  const canPay = hasPermission(user, client.business, "payments") && hasPermission(user, client.business, "clients");
  const summary = useClientMedicalSummary(client.business, client.id, userId, medical);
  const [clientTab, setClientTab] = useState(() => legacyClientTab(location.search));
  const patientTab = patientSectionTab(section);
  const tab = patientPage ? patientTab ?? "overview" : clientTab;
  useEffect(() => {
    if (tab === "administration") document.getElementById("patient-administration-heading")?.focus();
  }, [tab]);
  const [dirty, setDirty] = useState(false);
  const [documentTab, setDocumentTab] = useState("medical");
  const [documentBusy, setDocumentBusy] = useState(false);
  const [fileTooth, setFileTooth] = useState<number>();
  const [fileState, setFileState] = useState<MedicalFilesState>({ dirty: false, pending: false });
  const [fieldsDirty, setFieldsDirty] = useState(false);
  const [fieldsPending, setFieldsPending] = useState(false);
  useEffect(() => {
    if (!patientPage) return;
    setDirty(false);
    setDocumentBusy(false);
    setFileState({ dirty: false, pending: false });
  }, [patientPage, tab, client.id]);
  const clinicalScope = usePatientClinicalScope(client.business, client.id, userId, medical && (patientPage || tab === "medical" || tab === "files"));
  const scope = clinicalScope.error ? undefined : clinicalScope.data ?? undefined;
  const canOpenMedicalRecord = medical && (!patientPage || Boolean(scope));
  const canOpenPatientData = medical && (!patientPage || user?.capabilities?.[String(client.business)]?.medical_workspace?.patient_data);
  const canOpenPatientFiles = !patientPage || !medical || Boolean(scope);
  const onFileDenied = useCallback(() => { setFileState({ dirty: false, pending: false }); }, []);
  const mayLeaveFiles = useCallback(async () => !fileState.pending && (!fileState.dirty || (await confirmCrm(t("medical.clinical.discard")))), [fileState, t, confirmCrm]);
  useUnsavedEntryWarning(fileState.dirty || fileState.pending || fieldsDirty || fieldsPending);
  const clinical = useRef<ClinicalEntryHandle>(null);
  const blocker = useBlocker(dirty || documentBusy || fileState.dirty || fileState.pending || editState.dirty || editState.pending || fieldsDirty || fieldsPending);
  useEffect(() => {
    if (blocker.state !== "blocked") return;
    if (editState.pending || documentBusy || fieldsPending) { blocker.reset(); return; }
    let active = true;
    void (async () => {
      if (fileState.pending) return false;
      if (fieldsDirty || editState.dirty || fileState.dirty) {
        if (!(await confirmCrm(t("medical.clinical.discard")))) return false;
      }
      if (!active) return false;
      return !dirty || (clinical.current?.beforeLeave() ?? false);
    })().then(allowed => {
      if (active) { if (allowed) blocker.proceed(); else blocker.reset(); }
    });
    return () => { active = false; };
  }, [blocker, dirty, documentBusy, editState.dirty, editState.pending, fieldsDirty, fieldsPending, fileState, confirmCrm, t]);
  async function selectTab(next: string) {
    if (patientPage) {
      if (next !== tab) navigate(patientSectionPath(patientReturn, next), { state: location.state });
      return;
    }
    if (next === tab || documentBusy || fieldsPending || !(await mayLeaveFiles()) || (fieldsDirty && !(await confirmCrm(t("medical.clinical.discard")))) || (dirty && !(await clinical.current?.beforeLeave()))) return;
    setFileState({ dirty: false, pending: false });
    setDirty(false);
    setClientTab(next);
    if (next === "overview" && medical) void summary.refetch();
  }
  const returnTo = patientPath(typeof location.state?.clientReturnTo === "string" && /^\/app\/(?:clients|patients)(?:\?|$)/.test(location.state.clientReturnTo)
    ? location.state.clientReturnTo : "/app/clients");
  const options = [
    { value: "overview", label: t("crmCard.overview") },
    ...(canOpenMedicalRecord ? [{ value: "medical", label: t("clients.pageMedicalTab") }] : []),
    ...(!patientPage || canViewAppointments ? [{ value: "visits", label: t("clients.pageVisits") }] : []),
    ...(canOpenPatientFiles ? [{ value: "files", label: t(medical ? "medical.documents.title" : "crmCard.attachments") }] : []),
    ...(canPay ? [{ value: "payments", label: t("clients.pagePayment") }] : []),
  ];
  const panels = [...options, ...(canOpenPatientData ? [{ value: "administration", label: t(patientPage ? "medical.pagePatientData" : "medical.pageAdministration") }] : []), ...(!patientPage ? [{ value: "history", label: t("tasks.history") }, { value: "tasks", label: t("nav.tasks") }] : [])];
  const patientReturn = patientPath(`/app/clients/${client.id}`);
  const unavailable = clinicalScope.isPending ? <LoadingState /> : clinicalScope.error &&
    ![401, 403, 404].includes(normalizeAppError(clinicalScope.error).status ?? 0) ?
    <ErrorState error={clinicalScope.error} onReadRetry={() => clinicalScope.refetch({ cancelRefetch: false })} retrying={clinicalScope.isFetching} /> :
    <p className="entity-empty" role="status">{t(clinicalScope.error ? "medical.denied" : "medical.clientEntry.empty")}</p>;
  function openToothFiles(tooth: number) {
    setFileTooth(tooth);
    setDocumentTab("files");
    void selectTab("files").then(() => document.getElementById("patient-documents-tab-files")?.focus());
  }
  const visitRows = (items: Appointment[]) => <div className="entity-visit-list">
    {items.length ? items.map(item => <Link key={item.id} to={`/app/appointments/${item.id}`} state={{ recordReturnTo: patientPath(`/app/clients/${client.id}`) }} className="entity-visit-row platforma-focus-ring">
      <span>{formatDateTime(item.start_at, timeZone, true, language)}</span>
      <span>{item.resource_name || t("appointment.noResource")}</span>
      <strong>{item.service_name || t("common.service")}</strong>
      <StatusBadge status={appointmentDisplayStatus(item)} />
    </Link>) : <p className="entity-empty">{t("appointments.emptyTitle")}</p>}
  </div>;
  const bookingPath = `/app/appointments?create=1&client=${client.id}`;
  const archiveLabel = t(client.is_archived ? "clients.restoreAction" : "clients.archiveAction");
  const patientActions: ActionMenuItem[] = [];
  if (patientPage) {
    if (canEdit) patientActions.push({ key: "edit", label: t("clients.pageEdit"), icon: Pencil, onSelect: onEdit });
    if (canBook && !unifiedBooking) patientActions.push({ key: "book", label: t("clients.pageBook"), icon: CalendarDays, onSelect: () => navigate(bookingPath) });
    if (canEdit) patientActions.push({ key: "tag", label: t("clients.addTag"), icon: Tag, onSelect: onTag });
    if (canPay) patientActions.push({
      key: "payments", label: t("payments.title"), icon: WalletCards,
      onSelect: () => navigate(`/app/payments?client=${client.id}`),
    });
    if (archiveAction) patientActions.push({
      key: client.is_archived ? "restore" : "archive", label: archiveLabel,
      icon: client.is_archived ? ArchiveRestore : Archive,
      tone: client.is_archived ? "neutral" : "warning",
      separatorBefore: patientActions.length > 0,
      disabled: archiveAction.pending, onSelect: archiveAction.onSelect,
    });
  }
  const supplementalContent = <>
    {card.tags.length > 0 && <div className="entity-tags">{card.tags.map(tag => <span key={tag.id}>{tag.tag_name}</span>)}</div>}
    {(!patientPage || canViewConversations) && card.conversations.length > 0 && <ConversationsList conversations={card.conversations} />}
  </>;
  const secondaryActions = <>
    <div className="entity-secondary-actions">
      {medical && <Button variant="ghost" onClick={event => { const details = event.currentTarget.closest("details"); if (details) details.open = false; void selectTab("administration"); }}>{t("medical.pageAdministration")}</Button>}
      {medical && canEdit && <Button variant="ghost" data-testid="client-edit-action" onClick={onEdit}><Pencil size={17} />{t("clients.pageEdit")}</Button>}
      {medical && canBook && upcoming && <Link className="entity-text-link platforma-focus-ring" to={bookingPath}>{t("clients.pageBook")}</Link>}
      <Button variant="ghost" onClick={() => void selectTab("history")}>{t("tasks.history")}</Button>
      <Button variant="ghost" onClick={() => void selectTab("tasks")}>{t("nav.tasks")}</Button>
      {canEdit && <Button variant="ghost" onClick={onTag}>{t("clients.addTag")}</Button>}
      <PaymentsButton client={client} />
      {createTaskAction}
      {archiveAction && <Button variant={client.is_archived ? "secondary" : "warning"}
        isLoading={archiveAction.pending} onClick={archiveAction.onSelect}>{archiveLabel}</Button>}
    </div>
    {supplementalContent}
  </>;
  if (patientPage) {
    const search = new URLSearchParams(location.search);
    const legacy = !section && search.has("tab");
    const target = legacy ? legacyClientTab(location.search) : patientTab;
    if ((target === "medical" || target === "files") && medical && clinicalScope.isPending) return <LoadingState scope="page" />;
    if ((target === "medical" && !canOpenMedicalRecord) || (target === "files" && !canOpenPatientFiles)) {
      const failure = normalizeAppError(clinicalScope.error);
      return clinicalScope.error && !["permission", "not_found"].includes(failure.category) ? unavailable : <SectionForbidden />;
    }
    if ((target === "administration" && !canOpenPatientData) || (target === "visits" && !canViewAppointments) || (target === "payments" && !canPay)) {
      return <SectionForbidden />;
    }
    if (legacy || !panels.some(panel => panel.value === target)) {
      search.delete("tab");
      const path = patientSectionPath(patientReturn, panels.some(panel => panel.value === target) ? target! : "overview");
      return <Navigate replace to={{ pathname: path, search: search.toString(), hash: location.hash }} state={location.state} />;
    }
  }
  return <article className={`entity-reference-page client-reference-page${medical ? " patient-reference-page" : ""}`} data-testid="client-reference-page">
    <nav aria-label={t("common.back")} className="client-navigation"><Link to={returnTo}
      state={{ clientListReturnKey: location.state?.clientListReturnKey }}
      className="entity-back platforma-focus-ring"><ArrowLeft size={18} />{t("clients.pageBack")}</Link></nav>
    <header className="entity-identity">
      <span className="entity-avatar" aria-hidden><UserRound size={36} strokeWidth={1.7} /></span>
      <div className="entity-heading"><h1>{client.full_name}</h1><p>{medical ? t("medical.clinical.title") : t("common.client")}{medical && summary.data && !summary.error && summary.data.overview.active_record ? ` · № ${summary.data.overview.active_record.number}` : !medical ? ` · № ${client.id}` : ""}</p></div>
      <div className="entity-header-actions">
        {patientPage && canOpenPatientData && <Link className="entity-primary patient-data-link platforma-focus-ring"
          to={patientSectionPath(patientReturn, "administration")} state={location.state} aria-current={tab === "administration" ? "page" : undefined}>
          {t("medical.pagePatientData")}
        </Link>}
        {!patientPage && canEdit && !medical && <Button variant="secondary" data-testid="client-edit-action" onClick={onEdit}><Pencil size={17} />{t("clients.pageEdit")}</Button>}
        {medical && upcoming && <Link className="entity-primary platforma-focus-ring" to={`/app/appointments/${upcoming.id}`} state={{ recordReturnTo: patientReturn }}>{t("clients.pageOpenAppointment")}</Link>}
        {unifiedBooking && canBook && <Button variant="secondary" onClick={() => setBookingWindow({ prefill: { client: client.id }, client, fixedClient: true })}>
          <CalendarDays size={18} />{t("clients.pageBook")}
        </Button>}
        {!patientPage && canBook && (!medical || !upcoming) && <Link className="entity-primary platforma-focus-ring" to={bookingPath}><CalendarDays size={18} />{t(medical ? "clients.pageBook" : "appointments.create")}</Link>}
        {patientActions.length > 0 && <ActionMenu key={location.pathname} label={t("clients.card.more")}
          items={patientActions} triggerClassName="patient-actions-trigger" />}
      </div>
    </header>
    {patientPage ? <nav className="entity-page-tabs patient-route-nav" aria-label={client.full_name}>
      {options.map(option => <Link key={option.value} id={`client-page-tab-${option.value}`} to={patientSectionPath(patientReturn, option.value)} state={location.state}
        className="platforma-focus-ring" aria-current={tab === option.value ? "page" : undefined}>{option.label}</Link>)}
    </nav> : <Tabs value={tab} onChange={next => void selectTab(next)} options={options} appearance="underline" ariaLabel={client.full_name} idPrefix="client-page" className={medical ? "entity-page-tabs patient-page-tabs" : "entity-page-tabs"} />}
    <Suspense fallback={<LoadingState />}>{panels.filter(option => !patientPage || option.value === tab).map(option => <div key={option.value} role={patientPage ? undefined : "tabpanel"} id={`client-page-panel-${option.value}`} aria-label={option.label} hidden={tab !== option.value}>
      {tab === option.value && option.value === "overview" && <ClientPatientOverview client={client} appointments={recentAppointments} upcoming={upcoming} medical={medical} summary={summary} timeZone={timeZone} canBook={canBook} showVisits={!patientPage || canViewAppointments} showMedical={canOpenMedicalRecord} onMedical={() => void selectTab("medical")} onVisits={() => void selectTab("visits")} onOpenBooking={openBooking}>
        {!patientPage && <CustomFieldsEditor
          fields={card.custom_fields.filter(field => (field.definition.options_json.display as { in_card?: boolean } | undefined)?.in_card !== false)}
          entity={{ type: "client", id: client.id }} businessId={client.business} readOnly={!canEdit}
          onDirtyChange={setFieldsDirty} onPendingChange={setFieldsPending} />}
        {patientPage && <>
          {(canViewTasks || Boolean(createTaskAction)) && <section className="entity-context-panel" aria-labelledby="patient-tasks-heading">
            <div className="patient-section-toolbar"><h2 id="patient-tasks-heading">{t("nav.tasks")}</h2>{createTaskAction}</div>
            {canViewTasks && <TasksList tasks={card.tasks} />}
          </section>}
          <section className="entity-context-panel" aria-labelledby="patient-activity-heading">
            <h2 id="patient-activity-heading">{t("clients.card.activity")}</h2>
            <TimelineList cardTimeline={card.timeline} showEventType={false} />
          </section>
        </>}
      </ClientPatientOverview>}
      {tab === option.value && option.value === "medical" && medical &&
        (scope ? <PatientClinicalPanel key={scope.patient_id} scope={scope} onFiles={patientPage ? undefined : openToothFiles}
          onEditor={setDocumentBusy} returnTo={patientPage ? patientSectionPath(patientReturn, "medical") : `${patientReturn}?tab=clinical`} /> : unavailable)}
      {tab === option.value && option.value === "administration" && medical && <section aria-labelledby="patient-administration-heading" className={patientPage ? "patient-data-page" : undefined}>
        <div className="patient-section-toolbar"><h2 tabIndex={-1} id="patient-administration-heading">{t(patientPage ? "medical.pagePatientData" : "medical.pageAdministration")}</h2></div>
        <PatientAdministrationPanel businessId={client.business} clientId={client.id} clientName={client.full_name} userId={userId}
          navigationRef={clinical} onDirtyChange={setDirty} sectionNavigation={patientPage} />
      </section>}
      {tab === option.value && option.value === "visits" && <section className={medical ? "patient-visits-section" : "entity-page-section"}>
        {medical ? <PatientVisits appointments={appointments} businessId={client.business} clientId={client.id} userId={userId}
          canView={canViewAppointments} timeZone={timeZone} onActualVisitOpen={setDocumentBusy} onOpenBooking={openBooking}
          returnTo={patientPage ? patientSectionPath(patientReturn, "visits") : `${patientReturn}?tab=appointments`} /> : visitRows(appointments)}
        <div className="patient-section-toolbar">
          <Link className="entity-text-link" to={`/app/appointments?client=${client.id}`}>{t("clients.viewAll")}<ArrowRight size={16} /></Link>
          {canViewVisitPlans(user, client.business) && <Link className="entity-text-link" to={`/app/appointments?view=plans&client=${client.id}`}>{t("plans.title")}</Link>}
        </div>
      </section>}
      {tab === option.value && option.value === "files" && (medical ?
        <PatientDocumentSection patientPage={patientPage} active={documentTab} scope={scope} unavailable={unavailable}
          returnTo={patientSectionPath(patientReturn, "files")}
          appointments={appointments} card={card} clientId={client.id} canEdit={canEdit} fileTooth={fileTooth}
          onEditor={setDocumentBusy} onState={setFileState} onDenied={onFileDenied} onChange={async next => {
            if (next === documentTab || documentBusy || !(await mayLeaveFiles()) || (dirty && !(await clinical.current?.beforeLeave()))) return;
            setDirty(false);
            setFileState({ dirty: false, pending: false }); setFileTooth(undefined); setDocumentTab(next);
          }} /> : <EntityAttachmentsPanel data={card} entity={{ type: "client", id: client.id }} readOnly={!canEdit} />)}
      {tab === option.value && option.value === "payments" && canPay && <ClientPaymentsPanel client={client} userId={userId} timeZone={timeZone} />}
      {tab === option.value && option.value === "history" && <TimelineList cardTimeline={card.timeline} />}
      {tab === option.value && option.value === "tasks" && <TasksList tasks={card.tasks} />}
    </div>)}</Suspense>
    {patientPage ?
      tab === "overview" && (card.tags.length > 0 || (canViewConversations && card.conversations.length > 0)) &&
        <footer className="patient-card-actions">{supplementalContent}</footer> :
      <details className="client-more"><summary>{t("clients.card.more")}</summary>{secondaryActions}</details>}
    {unifiedBooking && business && bookingWindow && ("appointment" in bookingWindow ? canViewAppointments : canBook) && <Suspense fallback={<LoadingState />}>
      <CalendarAppointmentDialog key={`${business.id}:${userId}:${client.id}`} business={business} visit={bookingWindow} close={() => setBookingWindow(null)}
        onSaved={appointment => setBookingWindow({ appointment })} />
    </Suspense>}
  </article>;
}
