import { ChevronRight, History, FileText, ListChecks, Stethoscope } from "lucide-react";
import { BookingPatientInfo } from "./BookingPatientInfo";
import { dateInTimeZone } from "../../../lib/format";
import { BookingRelatedCount } from "./BookingRelatedCount";
import { BookingTasks } from "./BookingTasks";
import { BookingLedgerSheet } from "./BookingLedgerSheet";
import { skipToken, useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { lazy, Suspense, useId, useLayoutEffect, useRef, useState } from "react";
import { flushSync } from "react-dom";
import { useLocation, useNavigate } from "react-router";
import { taggedObjectsApi } from "../../../api/activities";
import { normalizeAppError } from "../../../api/appError";
import { bookingPreparationApi, type BookingPreparationDraft, type BookingTemplateOption } from "../../../api/bookingPreparation";
import type { StockKitIdentity } from "../../../api/stock";
import { crmCardsApi } from "../../../api/crmCards";
import { isAppointmentPatientProfileRequired, medicalClinicalApi } from "../../../api/medicalClinical";
import { medicalPatientsApi } from "../../../api/medicalPatients";
import { useActionConfirm } from "../../../components/actions/ActionConfirmProvider";
import { DraftGuard } from "../../../components/actions/DraftGuard";
import { AppointmentCardActions } from "../../../components/crm/appointment-card/AppointmentCardActions";
import { AppointmentNotesEditor } from "../../../components/crm/appointment-card/AppointmentCardOverview";
import { EntityTimelineList } from "../../../components/crm/drawers/timeline";
import type { BookingPreview, BookingSaveMode, BookingSlotEditor } from "../../../components/forms/AppointmentForm";
import { emptySecondAssignment } from "../../../components/forms/BookingVisitExtras";
import { Button } from "../../../components/ui/Button";
import { Modal } from "../../../components/ui/Modal";
import { StatusBadge } from "../../../components/ui/StatusBadge";
import { ErrorState, LoadingState } from "../../../components/ui/StateViews";
import { BookingDisclosure, BookingTabs } from "../../../components/forms/BookingControls";
import { BookingReadFailure } from "../../../components/forms/BookingReadFailure";
import { VisitDetailsContext, VisitHead } from "../../../components/forms/BookingVisit";
import "./booking.css";
import "./bookingVisit.css";
import { useI18n } from "../../../lib/i18n";
import { canViewFinanceAmounts, canViewVisitPlans, getPermissionScope, hasPermission } from "../../../lib/permissions";
import type { Appointment, Business } from "../../../types";
import { useAuth } from "../../auth/AuthProvider";
import { BookingStockVisit } from "./BookingStockVisit";
import type { PickedStock } from "../../management/VisitStockPanel";
import type { PaymentPreparation } from "../../payments/PaymentForm";
import { AppointmentAssistants } from "../../medical/AppointmentAssistants";
import { usePatientRoute } from "../../medical/PatientWorkspaceScope";
import type { MedicalFilesState } from "../../medical/files/MedicalFilesWorkspace";
import { BookingTeam } from "./BookingTeam";
import { appointmentDisplayStatus, clinicalAppointmentEntryLabel, dentalVisitRefreshInterval, hasClinicalAppointmentEntry } from "../appointmentDisplayStatus";
import { CalendarAppointmentPayments } from "./CalendarAppointmentPayments";
import { CalendarBookingForm, type CalendarBookingDraft } from "./CalendarBookingForm";
import { ReadOnlyBookingCatalog } from "../../medical/documents/BookingDocumentRow";
import { BookingTemplatePicker, CalendarBookingPreview, extraBookingTabs, type BookingPreviewTab } from "./CalendarBookingPreview";
import { CalendarPatientPlans } from "./CalendarPatientPlans";
import { CalendarSavedBookingFields } from "./CalendarSavedBookingFields";
import { CalendarDocumentTabs, CalendarPatientDocumentHistory, CalendarVisitFiles, CalendarVisitSystemForms } from "./CalendarVisitDocuments";

export type CalendarVisit = CalendarBookingDraft | { appointment: Appointment };
type Tab = "visit" | BookingPreviewTab;
const labels: Record<Tab, string> = { visit: "calendar.card.recordTab", payment: "calendar.card.payment", materials: "stock.materials", plan: "plans.plan", team: "calendar.card.team", documents: "medical.documents.title",
  tasks: "medical.booking.draft.tasks", family: "medical.booking.draft.family", identity: "medical.booking.draft.identity" };
const documentStates = { draft: "medical.clinical.state.draft", ready_for_review: "medical.documents.readyForReview",
  reviewed: "medical.documents.reviewed", finalized: "medical.signing.finalized" } as const;
const DocumentWorkspace = lazy(() => import("../../medical/documents/DocumentWorkspace").then(module => ({ default: module.DocumentWorkspace })));
const HeadDocumentsWorkspace = lazy(() => import("../../medical/documents/DocumentWorkspace").then(module => ({ default: module.HeadDocumentsWorkspace })));
const CompletedVisitDocuments = lazy(() => import("../../medical/documents/CompletedVisitDocuments").then(module => ({ default: module.CompletedVisitDocuments })));

export function CalendarAppointmentDialog({ visit, business, close, onSaved, recordReturnTo }: {
  visit: CalendarVisit; business: Business; close: () => void; onSaved: (appointment: Appointment) => void; recordReturnTo?: string;
}) {
  const { user } = useAuth();
  const { t, language } = useI18n();
  const id = useId();
  const [showFields, setShowFields] = useState(false);
  const [showHistory, setShowHistory] = useState(false);
  const [ledgerFor, setLedgerFor] = useState<string>();
  const confirm = useActionConfirm();
  const cache = useQueryClient();
  const navigate = useNavigate();
  const location = useLocation();
  const patientPath = usePatientRoute();
  const restoreFiles = "appointment" in visit && location.state?.bookingFilesAppointment === visit.appointment.id;
  const restoreDocuments = restoreFiles || ("appointment" in visit && location.state?.bookingDocumentsAppointment === visit.appointment.id);
  const restorePayment = "appointment" in visit && location.state?.bookingPaymentAppointment === visit.appointment.id;
  const [tab, setTab] = useState<Tab>(restorePayment ? "payment" : restoreDocuments ? "documents" : "visit");
  const slotEditor = useRef<BookingSlotEditor>(null);
  const [draftFooter, setDraftFooter] = useState<HTMLDivElement | null>(null);
  const [savedFooter, setSavedFooter] = useState<HTMLDivElement | null>(null);
  const [scheduleActionTarget, setScheduleActionTarget] = useState<HTMLDivElement | null>(null);
  const saveFromTab = useRef<Tab | undefined>(undefined);
  const [reasonTarget, setReasonTarget] = useState<HTMLDivElement | null>(null);
  const [statusTarget, setStatusTarget] = useState<HTMLDivElement | null>(null);
  const [draftPreview, setDraftPreview] = useState<BookingPreview>();
  const [bookingAssistant, setBookingAssistant] = useState("");
  const [second, setSecond] = useState(emptySecondAssignment);
  const [paymentPreparation, setPaymentPreparation] = useState<PaymentPreparation>();
  const [stockPreparation, setStockPreparation] = useState<{ branch: number; items: PickedStock; kit?: StockKitIdentity }>();
  const [templatePreparation, setTemplatePreparation] = useState<BookingTemplateOption>();
  const [childRequest, setChildRequest] = useState(0);
  const scroll = useRef<HTMLDivElement>(null);
  const positions = useRef<Partial<Record<Tab, number>>>({});
  const [dirty, setDirty] = useState(false);
  const [savePending, setSavePending] = useState(false);
  const [patientPending, setPatientPending] = useState(false);
  const [actionPending, setActionPending] = useState(false);
  const [panelBusy, setPanelBusy] = useState(false);
  const [documentTemplatesTarget, setDocumentTemplatesTarget] = useState<HTMLDivElement | null>(null);
  const [visitFileActionTarget, setVisitFileActionTarget] = useState<HTMLDivElement | null>(null);
  const [visitFileState, setVisitFileState] = useState<MedicalFilesState>({ dirty: false, pending: false });
  const confirming = useRef(false);
  const leaveApproved = useRef(false);
  const heading = useRef<HTMLSpanElement>(null);
  const draft = "appointment" in visit ? undefined : visit;
  const summary = "appointment" in visit ? visit.appointment : undefined;
  const appointmentId = summary?.id;
  const pending = savePending || patientPending;
  const canViewPatient = hasPermission(user, business.id, "clients");
  const canViewTasks = hasPermission(user, business.id, "tasks");
  const canViewPayments = canViewPatient && hasPermission(user, business.id, "payments");
  const canSeePaymentAmounts = canViewPayments && canViewFinanceAmounts(user, business.id);
  const canPreparePayment = canViewPayments && hasPermission(user, business.id, "payments", "create");
  const canPrepareStock = hasPermission(user, business.id, "clinic_services") && getPermissionScope(user, business.id, "clinic_services") === "business";
  const canViewPlans = canViewVisitPlans(user, business.id);
  const capabilities = user?.capabilities?.[String(business.id)];
  const medical = capabilities?.modules?.medical_records === true;
  const localOverviewEnabled = medical && capabilities?.medical_workspace?.local_appointment_overview === true;
  const card = useQuery({
    queryKey: ["crm-card", "appointment", appointmentId, business.id, user?.id],
    queryFn: appointmentId === undefined ? skipToken : ({ signal }) => crmCardsApi.get({ type: "appointment", id: appointmentId, business: business.id }, signal), retry: false,
    refetchInterval: dentalVisitRefreshInterval,
    refetchOnWindowFocus: "always",
  });
  const data = card.error ? undefined : card.data;
  const appointment = data?.appointment;
  const client = data?.client;
  const patientId = appointment?.client;
  const branch = appointment?.branch;
  const preparationAccess = useQuery({
    queryKey: ["booking-preparation-access", business.id, user?.id],
    queryFn: ({ signal }) => bookingPreparationApi.access(business.id, signal),
    enabled: !!draft || tab === "documents", retry: false,
  });
  const hasPreparationAccess = preparationAccess.data?.enabled === true;
  const preparationKey = ["booking-preparation", business.id, appointmentId, user?.id];
  const preparationTab = tab === "payment" || tab === "materials" || tab === "documents";
  const persisted = useQuery({
    queryKey: preparationKey, retry: false, refetchOnWindowFocus: "always",
    queryFn: appointment ? ({ signal }) => bookingPreparationApi.get(appointment.id, business.id, signal) : skipToken,
    enabled: preparationTab,
  });
  const refreshPreparation = () => { void cache.invalidateQueries({ queryKey: preparationKey }); };
  const discard = useMutation({
    mutationFn: (token: string) => bookingPreparationApi.discard(appointmentId!, token),
    onSettled: refreshPreparation,
  });
  const blocked = pending || actionPending || panelBusy || visitFileState.pending || discard.isPending;
  const waitingPreparation = preparationTab && persisted.isPending;
  const savedPreparation = persisted.error ? undefined : persisted.data;
  const patientTagsQuery = useQuery({
    queryKey: ["tagged-objects", "booking", business.id, user?.id, patientId],
    queryFn: () => taggedObjectsApi.listAll({ business: business.id, entity_type: "client", entity_id: patientId! }),
    enabled: tab === "visit" && canViewPatient && !!client && !!patientId,
    retry: false,
  });
  const draftBranch = draftPreview?.branchId;
  const draftMaterials = draftBranch && stockPreparation?.branch === draftBranch
    && (!stockPreparation.kit || !draftPreview?.service?.id || stockPreparation.kit.service === draftPreview.service.id)
    ? stockPreparation : undefined;
  const draftStock = draftMaterials?.items || [];
  const hasPreparation = !!(paymentPreparation || draftStock.length || templatePreparation);
  const hasUnsaved = dirty || visitFileState.dirty || (!!draft && hasPreparation);
  const bookingPreparation: BookingPreparationDraft | undefined = hasPreparation ? {
    ...(paymentPreparation ? { payment: { ...paymentPreparation, amount: paymentPreparation.amount.trim().replace(",", ".") || null } } : {}),
    ...(draftStock.length && draftBranch ? { materials: {
      branch: draftBranch, ...(draftMaterials?.kit ? { kit_version: draftMaterials.kit.id } : {}),
      lines: draftStock.map(row => ({ material: row.material.id, quantity: row.quantity || null })),
    } } : {}),
    ...(templatePreparation ? { template: templatePreparation.version_id } : {}),
  } : undefined;
  const completed = appointment?.status === "completed";
  const visitInProgress = appointment?.visit_status === "in_progress";
  const allowAdministrativeCompletion = !medical && !visitInProgress;
  const activeVisit = medical && !!appointment && hasClinicalAppointmentEntry(appointment);
  const checkClinical = activeVisit && capabilities?.medical_workspace?.record_registry === true;
  const readinessQuery = useQuery({
    queryKey: ["booking-clinical-readiness", business.id, appointment?.id, appointment?.updated_at, appointment?.visit_status, user?.id],
    queryFn: checkClinical && appointment ? ({ signal }) => medicalClinicalApi.appointmentContext({ business_id: business.id, appointment_id: appointment.id }, signal) : skipToken,
    gcTime: 0, retry: false, refetchOnWindowFocus: "always",
  });
  const needsProfile = checkClinical && isAppointmentPatientProfileRequired(readinessQuery.error);
  const readiness = checkClinical && !readinessQuery.error ? readinessQuery.data : undefined;
  const canOpenClinical = !!readiness || needsProfile;
  const checkPreparation = activeVisit && !visitInProgress && capabilities?.medical_workspace?.patient_data === true;
  const preparationQuery = useQuery({
    queryKey: ["appointment-patient-preparation", appointment?.business, appointment?.id, appointment?.updated_at, user?.id],
    queryFn: checkPreparation && appointment ? ({ signal }) => medicalClinicalApi.appointmentPreparation({ business_id: business.id, appointment_id: appointment.id }, signal) : skipToken,
    refetchOnMount: "always", refetchOnWindowFocus: "always", retry: false,
  });
  const preparation = checkPreparation && !preparationQuery.error ? preparationQuery.data : undefined;
  const patient = useQuery({
    queryKey: ["calendar-patient", business.id, branch, patientId, user?.id],
    queryFn: ({ signal }) => medicalPatientsApi.byClient(patientId!, { business_id: business.id, branch_id: branch! }, signal),
    enabled: (tab === "visit" || tab === "team" || tab === "family" || tab === "identity") &&
      capabilities?.medical_workspace?.patient_data === true && canViewPatient && !!patientId && !!branch,
    staleTime: 0, gcTime: 0, retry: false,
  });
  const clinical = useQuery({
    queryKey: ["calendar-appointment-documents", business.id, appointmentId, user?.id],
    queryFn: appointmentId === undefined ? skipToken : async ({ signal }) => {
      try {
        return { context: await medicalClinicalApi.appointmentContext({ business_id: business.id, appointment_id: appointmentId }, signal) };
      } catch (error) {
        if (!["permission", "not_found"].includes(normalizeAppError(error).category) || !branch || !patientId) throw error;
        const entry = await medicalClinicalApi.clientAppointments({ business_id: business.id, branch_id: branch, client_id: patientId }, signal);
        if (entry.head_documents) return { headPatientId: entry.head_documents.patient_id };
        if (normalizeAppError(error).category === "not_found" || !entry.results.length) return {};
        throw error;
      }
    },
    enabled: medical && !localOverviewEnabled && !!appointment && !completed && tab === "documents", staleTime: 0, gcTime: 0, retry: false,
  });
  const checkCompletedForm = medical && completed && !appointment?.is_archived && tab === "documents"
    && !localOverviewEnabled && capabilities?.medical_workspace?.record_registry === true
    && hasPermission(user, business.id, "medical_documents");
  const completedForm = useQuery({
    queryKey: ["booking-completed-form-058", business.id, appointmentId, appointment?.updated_at, user?.id],
    queryFn: checkCompletedForm && appointmentId && user?.id ? async ({ signal }) => {
      const { encounter_id, version_id } = await medicalClinicalApi.completedForm058Scope({
        business_id: business.id, appointment_id: appointmentId,
      }, signal);
      return !!encounter_id && !!version_id;
    } : skipToken,
    retry: false, staleTime: 0, gcTime: 0, refetchOnWindowFocus: "always",
  });
  const canOpenCompletedForm = checkCompletedForm && !completedForm.isFetching && completedForm.isSuccess && completedForm.data;
  const localOverview = useQuery({
    queryKey: ["local-appointment-overview", business.id, appointmentId, user?.id],
    queryFn: ({ signal }) => medicalClinicalApi.localAppointmentOverview({ business_id: business.id, appointment_id: appointmentId! }, signal),
    enabled: localOverviewEnabled && !!appointment && (tab === "team" || tab === "documents"),
    staleTime: 0, gcTime: 0, retry: false,
  });

  useLayoutEffect(() => {
    if (appointmentId !== undefined) heading.current?.focus({ preventScroll: true });
  }, [appointmentId]);

  function finishBooking(saved: Appointment, mode: BookingSaveMode) {
    setDirty(false);
    setPatientPending(false);
    if (mode === "save-close") {
      leaveApproved.current = true;
      close();
      return;
    }
    setPaymentPreparation(undefined);
    setStockPreparation(undefined);
    setTemplatePreparation(undefined);
    if (saveFromTab.current) setTab(saveFromTab.current);
    saveFromTab.current = undefined;
    // The search-param transition to this saved record happens before React clears pending.
    leaveApproved.current = true;
    try { onSaved(saved); } finally { leaveApproved.current = false; }
  }

  function discardButton(section?: { token: string; can_discard: boolean }) {
    if (!section?.can_discard) return null;
    return <Button size="sm" variant="ghost" disabled={blocked} onClick={async () => {
      const result = await confirm({ title: t("medical.booking.saved.discardPreparation"), confirmLabel: t("taskWorkspace.discard"), tone: "warning" });
      if (result.confirmed) discard.mutate(section.token);
    }}>{t("medical.booking.saved.discardPreparation")}</Button>;
  }

  async function attempt(action: () => void, leavingWindow = true) {
    if (blocked || confirming.current) return;
    if (leavingWindow ? hasUnsaved : dirty || visitFileState.dirty) {
      confirming.current = true;
      try {
        if (!(await confirm({ title: t("taskWorkspace.discardTitle"), cancelLabel: t("taskWorkspace.keepEditing"), confirmLabel: t("taskWorkspace.discard"), tone: "warning" })).confirmed) return;
      } finally { confirming.current = false; }
    }
    setDirty(false);
    if (leavingWindow) leaveApproved.current = true;
    action();
  }
  function openPath(path: string, preparationAppointment?: number) {
    void attempt(() => {
      leaveApproved.current = true;
      void navigate(path, { state: { recordReturnTo: recordReturnTo ?? (location.pathname + location.search),
        patientPreparationAppointment: preparationAppointment } });
    });
  }
  function openSystemDocument(path: string) {
    void attempt(() => {
      leaveApproved.current = true;
      const returnTo = location.pathname + location.search + location.hash;
      const returnState = { ...location.state, bookingDocumentsAppointment: appointmentId };
      void navigate(path, { state: { recordReturnTo: returnTo, recordReturnState: returnState,
        documentReturnTo: returnTo, documentOriginState: returnState } });
    });
  }
  const openAppointment = () => { if (appointmentId !== undefined) openPath(`/app/appointments/${appointmentId}`); };

  const headerVisit = appointment ?? (card.isPending ? summary : undefined);
  // The saved summary keeps patient tabs in place until the card is loaded.
  // Panel data still comes exclusively from the authorized card response.
  const selected = Boolean(draft ? draftPreview?.patientId : headerVisit?.client);
  const tabs: Tab[] = ["visit", ...(canViewPayments && (draft || client || (card.isPending && summary?.client)) ? ["payment" as const] : []),
    ...(draft || (headerVisit?.branch && !headerVisit.is_archived) ? ["materials" as const] : []), ...(selected && canViewPlans ? ["plan" as const] : []),
    ...(medical ? ["team", "documents"] as const : [])];
  const extraTabs = extraBookingTabs.filter(value => value === "tasks" ? selected && canViewTasks :
    value === "identity" ? canViewPatient : value === "family" ? selected && canViewPatient : false);
  const active = extraTabs.find(value => value === tab) ?? (tabs.includes(tab) ? tab : "visit");
  const ledgerClient = draft ? draftPreview?.patientId : client?.id;
  const ledgerKey = active === "payment" && canSeePaymentAmounts && user && ledgerClient
    ? [business.id, user.id, ledgerClient, appointmentId].join(":") : undefined;
  useLayoutEffect(() => { setLedgerFor(undefined); }, [ledgerKey]);
  useLayoutEffect(() => {
    positions.current = {};
  }, [draftPreview?.patientId, patientId]);
  useLayoutEffect(() => {
    const element = scroll.current;
    if (element) element.scrollTop = positions.current[active] ?? 0;
  }, [active, appointmentId]);
  const selectTab = (next: Tab, fromMore = false) => {
    const select = () => {
      saveFromTab.current = undefined;
      if (scroll.current) positions.current[active] = scroll.current.scrollTop;
      setTab(next);
      if (fromMore) requestAnimationFrame(() => document.getElementById(`${id}-tab-${next}`)?.focus());
    };
    if (draft) {
      if (!pending) select();
    } else if (next === active) select();
    else void attempt(select, false);
  };
  const name = client?.full_name || appointment?.client_name || (card.isPending ? summary?.client_name : undefined);
  const room = headerVisit?.reserved_resources?.map(row => row.resource_name).join(", ");
  const identity = patient.error ? undefined : patient.data;
  const patientState = patient.isFetching && !identity ? <LoadingState /> :
    patient.error && !["authentication", "permission", "not_found"].includes(normalizeAppError(patient.error).category)
      ? <BookingReadFailure error={patient.error} retry={() => void patient.refetch()} busy={patient.isFetching} /> : null;
  const patientTags = patientTagsQuery.error ? [] : (patientTagsQuery.data ?? []).filter(tag => tag.tag_name);
  const editNotes = !appointment?.is_archived && data?.available_action_details?.some(action => action.id === "add_note" && action.allowed) === true;
  const documents = clinical.error ? undefined : clinical.data;
  const documentsStatus = normalizeAppError(clinical.error).status ?? 0;
  const overviewState = localOverview.isPending ? <LoadingState /> : localOverview.error ?
    <ErrorState inFlow error={localOverview.error} onReadRetry={() => localOverview.refetch()} retrying={localOverview.isFetching} /> : null;
  const preparePatient = preparation?.can_prepare && preparation.state !== "identity_ready" && branch && patientId && appointment;
  const clinicalFailure = checkClinical && !!readinessQuery.error && !needsProfile && normalizeAppError(readinessQuery.error).retryable;
  const preparationFailure = checkPreparation && !!preparationQuery.error && normalizeAppError(preparationQuery.error).retryable;
  const readinessLoading = (checkClinical && readinessQuery.isPending) || (checkPreparation && preparationQuery.isPending && !readiness);
  const readinessFailure = clinicalFailure ? readinessQuery : preparationFailure && !readiness ? preparationQuery : null;
  let readinessHint: string | undefined;
  if (readinessLoading) readinessHint = "medical.preparation.checkingReadiness";
  else if (readinessFailure) readinessHint = "medical.preparation.readinessUnavailable";
  else if (needsProfile || (!readiness && preparation?.state === "profile_required")) {
    readinessHint = preparePatient ? "medical.preparation.profile" : "medical.preparation.profileNeeded";
  } else if (readiness?.readiness === "identity_required" || (!readiness && preparation?.state === "identity_required")) {
    readinessHint = preparePatient ? "medical.clinical.verifyFirst" : "medical.preparation.identityNeeded";
  } else if (readiness?.actions.create_record) readinessHint = "medical.preparation.recordNeeded";
  else if (readiness?.actions.open_encounter) readinessHint = "medical.preparation.readyToStart";
  else if (!canOpenClinical && preparation?.state === "identity_ready") readinessHint = "medical.preparation.waitForClinician";
  const hasAdminPrimary = !!data?.available_action_details?.some(action => action.allowed &&
    (action.id === "confirm" || (action.id === "complete" && allowAdministrativeCompletion)));
  const visitPrimary = canOpenClinical || (!preparePatient && !hasAdminPrimary);
  const visitLabel = canOpenClinical ? clinicalAppointmentEntryLabel(visitInProgress && readiness?.actions.save_draft === true)
    : medical ? "calendar.card.openDetails" : "calendar.card.openVisit";
  const draftDate = draftPreview?.date || (draft && ("slot" in draft ? draft.date : draft.prefill.date));
  const draftInstant = draftDate ? Date.parse(`${draftDate}T12:00:00Z`) : NaN;
  const draftDay = Number.isFinite(draftInstant) ? new Intl.DateTimeFormat(language, {dateStyle: "short", timeZone: "UTC"}).format(draftInstant) : "";
  const draftTime = (value?: string) => value && Number.isFinite(Date.parse(value))
    ? new Intl.DateTimeFormat(language, { hour: "2-digit", minute: "2-digit", timeZone: business.timezone }).format(new Date(value)) : "";
  const draftRange = [draftTime(draftPreview?.start), draftTime(draftPreview?.end)].filter(Boolean).join("–");
  const draftRoom = draftPreview?.room ?? (draft && "slot" in draft ? draft.slot.roomName : "");
  const draftSchedule = [draftDay, draftRange, draftPreview?.branch, draftRoom].filter(Boolean).join(" / ");
  const draftSummary = [draftSchedule, draftPreview?.doctor].filter(Boolean).join(" / ");
  const savedSchedule = headerVisit && [
    new Intl.DateTimeFormat(language, { dateStyle: "short", timeZone: business.timezone }).format(new Date(headerVisit.start_at)),
    [draftTime(headerVisit.start_at), draftTime(headerVisit.end_at)].join("–"),
    headerVisit.branch_name, room,
  ].filter(Boolean).join(" / ");
  const savedSummary = [savedSchedule, headerVisit?.resource_name].filter(Boolean).join(" / ");
  const headerSummary = draft ? draftSummary : savedSummary;
  const createdAt = appointment ? new Intl.DateTimeFormat(language, {
    dateStyle: "medium", timeStyle: "medium", timeZone: business.timezone,
  }).format(new Date(appointment.created_at)) : "";
  const createdShort = appointment ? new Intl.DateTimeFormat(language, {
    day: "2-digit", month: "2-digit", year: "numeric", hour: "2-digit", minute: "2-digit", timeZone: business.timezone,
  }).format(new Date(appointment.created_at)) : "";
  const clinicalContext = readiness ?? (!clinical.isError && capabilities?.medical_workspace?.record_registry ? clinical.data?.context : undefined);
  const relatedPatient = draft ? draftPreview?.patientId : patientId;
  const showExtras = active === "visit" && (draft || (appointment && (
    appointment.responsible_user_name || appointment.service_name || (canViewPatient && capabilities?.medical_workspace?.patient_data && patientId)
  )));
  const related = selected && (canViewTasks || medical) && <div className="bk-related">
    <VisitHead title={t("medical.booking.surface.forPatient")} />
    {canViewTasks && <button type="button" disabled={blocked} onClick={() => selectTab("tasks", true)}>
      <ListChecks size={18} aria-hidden />{t("clients.activeTasks")}
      <span>{canViewPatient && user && relatedPatient && <BookingRelatedCount kind="tasks" business={business.id} user={user.id} patient={relatedPatient} />}
        <ChevronRight size={15} aria-hidden /></span>
    </button>}
    {medical && <button type="button" disabled={blocked} onClick={() => selectTab("documents", true)}>
      <FileText size={18} aria-hidden />{t(labels.documents)}
      <span>{canViewPatient && user && relatedPatient && capabilities?.medical_workspace?.record_registry &&
        <BookingRelatedCount kind="documents" business={business.id} user={user.id} patient={relatedPatient} />}
        <ChevronRight size={15} aria-hidden /></span>
    </button>}
  </div>;
  const patientDetails = appointment && patientId && branch && canViewPatient && capabilities?.medical_workspace?.patient_data &&
    <Button type="button" variant="secondary" disabled={blocked}
      onClick={() => openPath(`${patientPath(`/app/clients/${patientId}/patient-data`)}?branch=${branch}`, appointment.id)}>
      {t("calendar.card.patientData")}
    </Button>;
  const clinicalActions = appointment && <>
      {preparePatient && <Button size="sm" className="min-h-11 sm:min-h-9" variant={canOpenClinical || dirty ? "secondary" : "primary"} disabled={blocked}
        onClick={() => openPath(`${patientPath(`/app/clients/${patientId}/patient-data`)}?branch=${branch}`, appointment.id)}>
        {t(preparation.state === "profile_required" ? "medical.preparation.enterData" : "medical.pagePatientData")}
      </Button>}
      <Button size="sm" className="min-h-11 sm:min-h-9" variant={active !== "visit" && visitPrimary && !dirty ? "primary" : "secondary"} disabled={blocked}
        aria-describedby={readinessHint ? `${id}-visit-readiness` : undefined} onClick={openAppointment}>
        <Stethoscope size={16} aria-hidden />{t(visitLabel)}
      </Button>
  </>;
  const visitActions = appointment && data && (
    <div className="bk-visit-actions">
      <VisitHead title={t("booking.actionsTitle")}>
        <button className="visit-icon" type="button" aria-label={t("booking.visitUI.historyTitle")}
          title={t("booking.visitUI.historyTitle")} onClick={() => setShowHistory(true)}><History size={18} aria-hidden /></button>
      </VisitHead>
      <Modal open={showHistory} title={t("booking.visitUI.historyTitle")} onClose={() => setShowHistory(false)}
        className="visit-history-sheet" backdropClassName="p-3" fitVisualViewport closeOnBackdrop={false}
        footer={<Button type="button" variant="secondary" onClick={() => setShowHistory(false)}>{t("common.close")}</Button>}>
        <dl className="visit-history-summary">
          <div><dt>{t("crmFilters.created")}</dt><dd><time dateTime={appointment.created_at}>{createdAt}</time></dd></div>
          <div><dt>{t("taskWorkspace.creator")}</dt><dd>{data.appointment_creator_name || t("calendar.card.creatorUnknown")}</dd></div>
        </dl>
        <EntityTimelineList data={data} locale={language} timeZone={business.timezone} />
      </Modal>
      {readinessHint && <div className="flex flex-wrap items-center justify-start gap-x-2 text-left text-xs text-platforma-subtle">
        <p id={`${id}-visit-readiness`} role="status">{t(readinessHint)}</p>
        {readinessFailure && <Button size="sm" variant="ghost" className="min-h-11 sm:min-h-9" disabled={blocked || readinessFailure.isFetching}
          onClick={() => void readinessFailure.refetch({ cancelRefetch: false })}>{t("common.retry")}</Button>}
      </div>}
      <AppointmentCardActions key={appointment.id} data={data} timeZone={business.timezone}
        disabled={dirty || savePending || panelBusy || visitFileState.dirty || visitFileState.pending}
        onPendingChange={setActionPending} secondaryPrimary={Boolean(visitPrimary || preparePatient || dirty)}
        visitAction={active === "visit" ? clinicalActions : undefined}
        bookingStatus={active === "visit" && business.business_type === "dentistry"}
        allowAdministrativeCompletion={allowAdministrativeCompletion} showScheduleAction={active === "team"}
        onScheduleSaved={business.business_type === "dentistry" && appointment.branch ? onSaved : undefined}
        scheduleActionTarget={scheduleActionTarget} />
      {active !== "visit" && <div className="flex flex-wrap gap-1.5">{clinicalActions}</div>}
    </div>
  );
  const metadata = (date: string) => appointment && data && <p className="bk-meta" title={createdAt}>
            {t("calendar.card.createdOn", { date })}{" "}
            <span className="ml-2">{data.appointment_creator_name || t("calendar.card.creatorUnknown")}</span>
  </p>;
  return <>
    {(hasUnsaved || pending || visitFileState.pending) && <DraftGuard dirty={hasUnsaved} pending={pending || visitFileState.pending} saved={leaveApproved} />}
    <Modal open size="xl" backdropClassName="px-3 py-2"
      fitVisualViewport bodyClassName="bk-main" className="booking-dialog max-w-[72rem] max-h-none sm:max-h-none"
      title={<span ref={heading} tabIndex={-1} className="visit-title"><span className="visit-name">{draft ? [t("calendar.newBooking"), selected && draftPreview?.patient].filter(Boolean).join(" · ") : name ? t("calendar.card.recordTitle", { name }) : t(labels.visit)}
        {headerVisit && <>
          <span className="whitespace-nowrap text-xs font-medium text-platforma-subtle">№ {headerVisit.id}</span>
          <span className="bk-saved-status"><StatusBadge status={appointmentDisplayStatus(headerVisit)} size="sm" /></span>
        </>}
        {draft && <span className="visit-slot-tag">
          {t(draftRange ? "medical.booking.draft.freeSlot" : "medical.booking.draft.chooseTime")}
        </span>}
        </span>
        {headerSummary && <span className="block min-w-0 basis-full break-words text-xs font-medium leading-4 text-platforma-subtle sm:basis-auto" data-testid="booking-slot-summary">
          {headerSummary}
        </span>}</span>}
      closeLabel={t("booking.closeDialog")}
      onClose={() => void attempt(close)} closeOnBackdrop={false} testId={draft ? "calendar-create-dialog" : "calendar-appointment-dialog"}
      footer={draft ? <div ref={setDraftFooter} className="bk-draft-footer" /> : appointment && data && <div className="bk-footer" data-testid="booking-saved-footer">
        <Button size="sm" variant="secondary" disabled={blocked} onClick={() => void attempt(close)}>
          {t(editNotes && active === "visit" ? "common.cancel" : "common.close")}
        </Button>
        <div className="bk-info" data-testid="booking-created-summary">
          {metadata(createdShort)}
          <BookingDisclosure label={t("booking.about")} icon="info">{metadata(createdAt)}</BookingDisclosure>
        </div>
        {editNotes && active === "visit" && <div ref={setSavedFooter} />}
      </div>}>
      <BookingTabs<Tab> active={active} primary={tabs} additional={extraTabs} select={selectTab} labels={labels} prefix={id} disabled={blocked}
        moreAction={showExtras ? <button type="button" disabled={blocked} onClick={() => setShowFields(true)}>{t("booking.visitUI.moreFields")}</button> : null} />
      <VisitDetailsContext.Provider value={showFields ? () => setShowFields(false) : null}>
      <div className="bk-scroll" ref={scroll}>
        {draft && stockPreparation?.kit && !draftMaterials && draftBranch === stockPreparation.branch &&
          <p role="status" className="bk-empty mb-2">{t("booking.stock.service")}</p>}
      {draft ? <>
        <div id={`${id}-panel-visit`} role="tabpanel" aria-labelledby={`${id}-tab-visit`} hidden={active !== "visit"}>
          <CalendarBookingForm draft={draft} business={business} userId={user?.id} onSaved={finishBooking}
            onBookingPreview={setDraftPreview} childRequest={childRequest}
            preparation={bookingPreparation}
            bookingAssistant={bookingAssistant} onBookingAssistantChange={setBookingAssistant}
            bookingSecond={{ value: second, onChange: setSecond }}
            bookingFooter={{ target: draftFooter, related, slotEditor,
              openCard: canViewPatient && draftPreview?.patientId ? () => openPath(patientPath(`/app/clients/${draftPreview.patientId}`)) : undefined, hasPreparation,
              onlyMaterials: !!draftStock.length && !paymentPreparation && !templatePreparation, resetPreparation: () => {
              setPaymentPreparation(undefined);
              setStockPreparation(undefined);
              setTemplatePreparation(undefined);
              setBookingAssistant("");
              setSecond(emptySecondAssignment);
              setDraftPreview(undefined);
              positions.current = {};
            }, revealForm: () => {
              saveFromTab.current ??= active;
              if (active !== "visit") flushSync(() => setTab("visit"));
            } }}
            onCloseWithoutRecord={() => { leaveApproved.current = true; close(); }} onCancel={() => void attempt(close)} onDirtyChange={setDirty} onSavePending={setSavePending} onPatientPending={setPatientPending} />
        </div>
        {active !== "visit" && <div id={`${id}-panel-${active}`} role="tabpanel" aria-labelledby={`${id}-tab-${active}`}
          tabIndex={0} inert={pending} aria-busy={pending} className="platforma-focus-ring space-y-4 rounded-control">
          <CalendarBookingPreview goVisit={() => selectTab("visit", true)} tab={active} value={draftPreview} businessId={business.id} userId={user?.id} currency={business.currency}
            timezone={business.timezone} openPatientPath={canViewPatient ? openSystemDocument : undefined}
            openLedger={ledgerKey ? () => setLedgerFor(ledgerKey) : undefined}
            openPatientData={canViewPatient && capabilities?.medical_workspace?.patient_data && draftPreview?.patientId && draftBranch
              ? () => openPath(`${patientPath(`/app/clients/${draftPreview.patientId}/patient-data`)}?branch=${draftBranch}`)
              : undefined}
            canSeePaymentAmounts={canSeePaymentAmounts} canReconcile={business.financial_source_mode !== "external" &&
              getPermissionScope(user, business.id, "payments") === "business"}
            schedule={draftSchedule} changeSlot={doctor => slotEditor.current?.select(doctor)}
            assistant={bookingAssistant} onAssistantChange={setBookingAssistant} busy={pending}
            second={second} onSecondChange={setSecond}
            preparationEnabled={hasPreparationAccess} payment={paymentPreparation} onPayment={canPreparePayment && hasPreparationAccess ? setPaymentPreparation : undefined}
            stock={draftStock} canPrepareStock={canPrepareStock && hasPreparationAccess} kit={draftMaterials?.kit}
            onStock={items => { if (draftBranch) setStockPreparation({ branch: draftBranch, items, kit: items.length ? draftMaterials?.kit : undefined }); }}
            onKit={kit => {
              if (draftBranch) setStockPreparation({
                branch: draftBranch, items: kit.items, kit: { id: kit.id, name: kit.name, revision: kit.revision, service: kit.service },
              });
            }}
            template={templatePreparation} onTemplate={setTemplatePreparation}
            openChild={hasPermission(user, business.id, "clients", "create") && !("prefill" in draft && draft.fixedClient)
              ? () => { setChildRequest(value => value + 1); setTab("visit"); } : undefined} />
        </div>}
      </> : <div key={active} id={`${id}-panel-${active}`} role="tabpanel" aria-labelledby={`${id}-tab-${active}`}
        tabIndex={0} aria-busy={card.isPending} className="platforma-focus-ring space-y-4 rounded-control">
        {card.isPending ? <LoadingState /> : card.error ? <ErrorState inFlow error={card.error} onReadRetry={() => card.refetch({ cancelRefetch: false })} retrying={card.isFetching} /> : !appointment || !data ? <p role="status">{t("crmCard.loadError")}</p> : <>
          {waitingPreparation && <LoadingState />}
          {preparationTab && (discard.error || (persisted.error && normalizeAppError(persisted.error).status !== 404)) && <ErrorState inFlow
            error={discard.error || persisted.error} onReadRetry={() => { discard.reset(); return persisted.refetch(); }} />}
          {active === "visit" && <CalendarSavedBookingFields visitActions={visitActions} appointment={appointment} client={data.client} identity={identity}
            timeZone={business.timezone} currency={business.currency} canViewPrice={canSeePaymentAmounts}
            scheduleActionTarget={setScheduleActionTarget} reasonTarget={setReasonTarget} patientState={patientState}
            statusTarget={setStatusTarget} recordNumber={clinicalContext && clinicalContext.patient.client_id === patientId
              ? clinicalContext.active_record?.number ?? null : undefined}
            openCard={patientId && canViewPatient ? () => openPath(patientPath(`/app/clients/${patientId}`)) : undefined}
            patientActions={patientId && canViewPatient && capabilities?.medical_workspace?.patient_data &&
              <Button size="sm" variant="ghost" onClick={() => openPath(patientPath(`/app/clients/${patientId}/patient-data`))}>{t("calendar.card.patientData")}</Button>}
            visitNotes={<AppointmentNotesEditor key={appointment.id} appointment={appointment} canEdit={editNotes}
              booking={{ reasonTarget, statusTarget, profileEnabled: business.business_type === "dentistry", canViewPatient: !!data.client && canViewPatient,
                canEditPatientStatus: hasPermission(user, business.id, "clients", "update"), patientStatus: data.client?.booking_status,
                source: data.client?.source_detail, patientNote: hasPermission(user, business.id, "clients", "view_notes") ? data.client?.notes ?? "" : undefined }}
              label={t("medical.booking.visitNote")} footer={savedFooter} saveBlocked={actionPending || panelBusy || visitFileState.dirty || visitFileState.pending || discard.isPending}
              onDirtyChange={setDirty} onPendingChange={setSavePending}
              onSavedAndClose={() => { leaveApproved.current = true; close(); }} />}
            details={<>{related}{patientTags.length > 0 && <div><h4 className="text-sm font-semibold">{t("medical.booking.tags")}</h4>
                <ul className="mt-1 flex flex-wrap gap-1.5">{patientTags.map(tag => <li key={tag.id}
                  className="break-all rounded-full bg-surface-muted px-2 py-1 text-xs">{tag.tag_name}</li>)}</ul>
              </div>}</>}
          />}
          {active === "tasks" && canViewTasks && patientId && <BookingTasks business={business.id} client={patientId}
            appointment={appointment.id} zone={business.timezone} open={id => openPath(`/app/tasks/${id}`)} />}
          {(active === "family" || active === "identity") && <BookingPatientInfo business={business.id} branch={branch} patient={patientId}
            family={active === "family"} identity={identity} name={name} phone={client?.phone}
            visitDate={dateInTimeZone(appointment.start_at, business.timezone)} timeZone={business.timezone}
            guard={active === "family" && (card.isFetching || patient.isFetching) ? <LoadingState /> : patientState}
            savedClient={canViewPatient && capabilities?.medical_workspace?.patient_data && !card.error &&
              card.fetchStatus === "idle" && !card.isPlaceholderData && patient.isSuccess && !patient.isPlaceholderData &&
              patient.fetchStatus === "idle" ? client : undefined}
            ready={readinessHint ? t(readinessHint) : undefined}
            action={active === "family" ? patientDetails :
              <Button type="button" variant="secondary" disabled={blocked} onClick={() => selectTab("visit", true)}>{t("booking.toForm")}</Button>}
            nextAction={active === "identity" && (readinessFailure
              ? <Button type="button" variant="secondary" disabled={blocked || readinessFailure.isFetching}
                onClick={() => void readinessFailure.refetch({ cancelRefetch: false })}>{t("common.retry")}</Button>
              : readiness?.actions.open_encounter || readiness?.actions.save_draft || readiness?.actions.create_record
                ? <Button type="button" variant="secondary" disabled={blocked} onClick={openAppointment}>{t(visitLabel)}</Button>
                : !readinessLoading && (identity || preparePatient) && patientDetails)} />}
          {active === "payment" && !canSeePaymentAmounts && <p className="bk-empty">{t("medical.page.accessDenied")}</p>}
          {active === "payment" && canSeePaymentAmounts && !waitingPreparation && client && user && <CalendarAppointmentPayments appointment={appointment} client={client} userId={user.id} timeZone={business.timezone}
            currency={business.currency} dental={business.business_type === "dentistry"}
            canCreate={canPreparePayment && canSeePaymentAmounts} canViewPlan={canViewPlans} onFormOpen={setPanelBusy}
            openLedger={() => setLedgerFor(ledgerKey)}
            preparation={savedPreparation?.payment} discardPreparation={discardButton(savedPreparation?.payment)} onPreparationUsed={refreshPreparation} />}
          {active === "materials" && appointment.branch && !waitingPreparation && <BookingStockVisit key={appointment.id}
            business={business.id} appointment={appointment.id} timezone={business.timezone}
            branch={appointment.branch} branchName={appointment.branch_name || ""} canReadCatalog={canPrepareStock}
            upcoming={Date.parse(appointment.start_at) > Date.now() && !["cancelled", "no_show", "completed"].includes(appointment.status)}
            onDirtyChange={setDirty} onPendingChange={setSavePending}
            preparation={savedPreparation?.materials} discardPreparation={discardButton(savedPreparation?.materials)}
            onPreparationUsed={refreshPreparation} />}
          {active === "plan" && (patientId ? <CalendarPatientPlans key={patientId} businessId={business.id}
            clientId={patientId} userId={user?.id} appointment={appointment} timezone={business.timezone} />
            : <p className="text-sm text-platforma-subtle">{t("calendar.card.noLinkedPlan")}</p>)}
          {active === "team" && <BookingTeam summary={savedSchedule || ""} busy={blocked} saved={{
            appointment, scheduleTarget: setScheduleActionTarget, actions: visitActions,
            participation: localOverviewEnabled ? (overviewState ?? (localOverview.data?.assistants.length ? <ul className="space-y-2">
              {localOverview.data.assistants.map(row => <li key={row.id} className="rounded-card bg-surface-muted p-4">
                <p className="font-medium">{row.name}</p><p className="text-sm text-platforma-subtle">{t(`medical.assistants.state.${row.state}`)}</p>
              </li>)}
            </ul> : <p className="text-sm text-platforma-subtle" role="status">{t("medical.assistants.empty")}</p>))
              : patient.isFetching ? <LoadingState /> : normalizeAppError(patient.error).category === "not_found" ? <p className="text-sm text-platforma-subtle" role="status">{t("calendar.card.noPatientProfile")}</p>
              : <AppointmentAssistants expanded scope={{ business_id: business.id, appointment_id: appointment.id, patient_id: identity?.id }} onPending={setPanelBusy} />,
          }} />}
          {active === "documents" && <CalendarDocumentTabs key={appointment.id} onChange={select => void attempt(select, false)}
            scope={{ businessId: business.id, userId: user?.id, clientId: canViewPatient ? patientId ?? undefined : undefined, timezone: business.timezone, disabled: blocked,
              actionTarget: visitFileActionTarget,
              readOnlyCatalog: hasPreparationAccess && branch && !completed && !appointment.is_archived && !localOverviewEnabled ?
                <BookingTemplatePicker business={business.id} branch={branch} userId={user?.id} disabled={blocked} /> : undefined }}
            templates={waitingPreparation || (!completed && !localOverviewEnabled && clinical.isPending) ? <LoadingState />
              : !completed && !localOverviewEnabled && documents?.context?.encounter ? <div className="bd-group" ref={setDocumentTemplatesTarget} />
              : <ReadOnlyBookingCatalog />}
            system={<CalendarVisitSystemForms appointment={appointment} userId={user?.id} timezone={business.timezone}
            patientPath={canViewPatient && patientId ? patientPath(`/app/clients/${patientId}`) : undefined}
            canOpenExam={canOpenClinical || !!documents?.context?.encounter}
            form058Path={canOpenCompletedForm || (localOverviewEnabled && completed && capabilities?.medical_workspace?.record_registry)
              ? `/app/appointments/${appointment.id}?tab=documents&form=058`
              : (documents?.context ?? readiness)?.actions.save_draft
                ? `/app/appointments/${appointment.id}?tab=document-new&form=058` : undefined}
            canViewPayments={canSeePaymentAmounts}
            canPrintClinical={canViewPatient && !!patientId && !appointment.is_archived &&
              capabilities?.medical_workspace?.booking_printables === true}
            canPrintPreliminary={canSeePaymentAmounts && !!appointment.client && !appointment.is_archived &&
              business.financial_source_mode !== "external" && !["cancelled", "no_show"].includes(appointment.status) &&
              (completed || appointment.booked_price != null)}
            canReconcile={canSeePaymentAmounts && !!appointment.client && business.financial_source_mode !== "external" &&
              getPermissionScope(user, business.id, "payments") === "business"}
            disabled={blocked} openPath={openSystemDocument} />}
            documents={<>
          <div className="bd-heading" data-testid="booking-visit-document-header">
            <h3>{t("medical.booking.draft.visitDocuments")}</h3>
            <div ref={setVisitFileActionTarget} />
          </div>
          {savedPreparation?.template && <div className="flex flex-wrap items-center justify-between gap-2 rounded-card bg-surface-muted p-4 text-sm">
            <div>
              {savedPreparation.template.available && <p className="font-semibold">{savedPreparation.template.title}</p>}
              <p className="text-platforma-subtle">{t(savedPreparation.template.available ? "medical.booking.draft.templatePreparationWaiting" : "medical.booking.saved.templateUnavailable")}</p>
            </div>
            {discardButton(savedPreparation.template)}
          </div>}
          {!waitingPreparation && (localOverviewEnabled ? (overviewState ?? (localOverview.data?.documents.length ? <ul className="space-y-2">
            {localOverview.data.documents.map(row => <li key={row.id} className="rounded-card bg-surface-muted p-4">
              <p className="font-medium">{row.template_code}</p><p className="text-sm text-platforma-subtle">{t(documentStates[row.state])}</p>
            </li>)}
          </ul> : <p className="text-sm text-platforma-subtle" role="status">{t("calendar.card.noVisitDocuments")}</p>))
          : completed ? (branch ? <Suspense fallback={<LoadingState />}>
            <CompletedVisitDocuments businessId={business.id} branchId={branch} clientId={patientId} appointmentId={appointment.id}
              userId={user?.id} onIssuanceOpen={setPanelBusy} bookingPresentation />
          </Suspense> : <p className="bd-empty">{t("medical.booking.docs.empty")}</p>)
          : clinical.isPending ? <LoadingState /> : clinical.error ? <ErrorState inFlow error={clinical.error}
            action={documentsStatus >= 500 ? <Button variant="secondary" disabled={clinical.isFetching}
              onClick={() => void clinical.refetch({ cancelRefetch: false })}>{t("common.retry")}</Button> : undefined}
            onReadRetry={() => clinical.refetch({ cancelRefetch: false })} retrying={clinical.isFetching} /> : <Suspense fallback={<LoadingState />}>
            {documents?.context?.encounter ? <DocumentWorkspace active context={documents.context} onEditor={setPanelBusy} canEdit={() => true}
              preparedTemplate={savedPreparation?.template?.available ? savedPreparation.template : undefined}
              onTemplateUsed={refreshPreparation} bookingAppointmentId={appointment.id} bookingTemplateTarget={documentTemplatesTarget} />
              : documents?.headPatientId && branch ? <HeadDocumentsWorkspace businessId={business.id} patientId={documents.headPatientId}
                branchId={branch} sourceAppointmentId={appointment.id} onEditor={setPanelBusy} bookingAppointmentId={appointment.id} />
              : <p className="bd-empty">{t("medical.booking.docs.empty")}</p>}
          </Suspense>)}
          {canViewPatient && !appointment.is_archived && (completed || localOverviewEnabled || (!clinical.isPending && !documents?.headPatientId)) &&
            (capabilities?.medical_workspace?.record_registry === true || hasPermission(user, business.id, "medical_files")) &&
            <CalendarVisitFiles appointment={appointment} userId={user?.id} onState={setVisitFileState} actionTarget={visitFileActionTarget} />}
          {canViewPatient && patientId && <CalendarPatientDocumentHistory key={patientId} businessId={business.id} userId={user?.id}
            clientId={patientId} appointmentId={appointment.id} timezone={business.timezone} disabled={blocked} openPath={openSystemDocument} />}
          {canViewPatient && canOpenClinical && patientId && <Button variant="ghost" className="-ml-3 text-brand-700"
            onClick={() => openPath(patientPath(`/app/clients/${patientId}/documents`))}>{t("medical.documents.openPatientRegister")}</Button>}
            </>} />}
        </>}
      </div>}
      </div>
      </VisitDetailsContext.Provider>
    </Modal>
    {ledgerKey && ledgerKey === ledgerFor && ledgerClient && user &&
      <BookingLedgerSheet key={ledgerKey} businessId={business.id} userId={user.id} timezone={business.timezone}
        client={{ id: ledgerClient, label: (draft ? draftPreview?.patient : client?.full_name) || "" }} visit={appointmentId}
        onClose={() => setLedgerFor(undefined)}
        onJournal={appointment ? () => void attempt(() => {
          setLedgerFor(undefined);
          const returnTo = location.pathname + location.search + location.hash;
          const returnState = { ...location.state, bookingPaymentAppointment: appointment.id };
          void navigate(returnTo, { replace: true, state: returnState });
          void navigate(`/app/payments?client=${ledgerClient}`, { state: { recordReturnTo: returnTo, recordReturnState: returnState } });
        }) : undefined} />}
  </>;
}
