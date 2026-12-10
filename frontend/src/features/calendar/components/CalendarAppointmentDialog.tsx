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
import type { BookingPreview, BookingSaveMode } from "../../../components/forms/AppointmentForm";
import { emptySecondAssignment } from "../../../components/forms/BookingVisitExtras";
import { Button } from "../../../components/ui/Button";
import { Modal } from "../../../components/ui/Modal";
import { StatusBadge } from "../../../components/ui/StatusBadge";
import { ErrorState, LoadingState } from "../../../components/ui/StateViews";
import { Tabs } from "../../../components/ui/Tabs";
import { formatDateTime } from "../../../lib/format";
import { useI18n } from "../../../lib/i18n";
import { canViewVisitPlans, getPermissionScope, hasPermission } from "../../../lib/permissions";
import type { Appointment, Business } from "../../../types";
import { useAuth } from "../../auth/AuthProvider";
import { VisitStockPanel, type PickedStock } from "../../management/VisitStockPanel";
import type { PaymentPreparation } from "../../payments/PaymentForm";
import { AppointmentAssistants } from "../../medical/AppointmentAssistants";
import { usePatientRoute } from "../../medical/PatientWorkspaceScope";
import { AppointmentPlanPanel } from "../AppointmentPlanPanel";
import { appointmentDisplayStatus, clinicalAppointmentEntryLabel, dentalVisitRefreshInterval, hasClinicalAppointmentEntry } from "../appointmentDisplayStatus";
import { CalendarAppointmentPayments } from "./CalendarAppointmentPayments";
import { CalendarBookingForm, type CalendarBookingDraft } from "./CalendarBookingForm";
import { CalendarBookingPreview, extraBookingTabs, type BookingPreviewTab } from "./CalendarBookingPreview";
import { CalendarPatientPlans } from "./CalendarPatientPlans";
import { CalendarSavedBookingFields } from "./CalendarSavedBookingFields";

export type CalendarVisit = CalendarBookingDraft | { appointment: Appointment };
type Tab = "visit" | BookingPreviewTab;
const labels: Record<Tab, string> = { visit: "calendar.card.recordTab", payment: "calendar.card.payment", materials: "stock.materials", plan: "plans.plan", team: "calendar.card.team", documents: "medical.documents.title",
  tasks: "medical.booking.draft.tasks", family: "medical.booking.draft.family", identity: "medical.booking.draft.identity", referrals: "medical.booking.draft.referrals" };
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
  const confirm = useActionConfirm();
  const cache = useQueryClient();
  const navigate = useNavigate();
  const location = useLocation();
  const patientPath = usePatientRoute();
  const [tab, setTab] = useState<Tab>("visit");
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
  const [more, setMore] = useState(false);
  const moreButton = useRef<HTMLButtonElement>(null);
  const [dirty, setDirty] = useState(false);
  const [savePending, setSavePending] = useState(false);
  const [patientPending, setPatientPending] = useState(false);
  const [actionPending, setActionPending] = useState(false);
  const [panelBusy, setPanelBusy] = useState(false);
  const confirming = useRef(false);
  const leaveApproved = useRef(false);
  const heading = useRef<HTMLSpanElement>(null);
  const focusOnSave = useRef(false);
  const draft = "appointment" in visit ? undefined : visit;
  const summary = "appointment" in visit ? visit.appointment : undefined;
  const appointmentId = summary?.id;
  const pending = savePending || patientPending;
  const canViewPatient = hasPermission(user, business.id, "clients");
  const canViewTasks = hasPermission(user, business.id, "tasks");
  const canViewPayments = canViewPatient && hasPermission(user, business.id, "payments");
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
    enabled: !!draft, retry: false,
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
  const blocked = pending || actionPending || panelBusy || discard.isPending;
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
  const hasUnsaved = dirty || (!!draft && hasPreparation);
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
  const localOverview = useQuery({
    queryKey: ["local-appointment-overview", business.id, appointmentId, user?.id],
    queryFn: ({ signal }) => medicalClinicalApi.localAppointmentOverview({ business_id: business.id, appointment_id: appointmentId! }, signal),
    enabled: localOverviewEnabled && !!appointment && (tab === "team" || tab === "documents"),
    staleTime: 0, gcTime: 0, retry: false,
  });

  useLayoutEffect(() => {
    if (appointmentId === undefined || !focusOnSave.current) return;
    focusOnSave.current = false;
    heading.current?.focus();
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
    focusOnSave.current = true;
    setTab(saveFromTab.current ?? "visit");
    saveFromTab.current = undefined;
    setMore(false);
    onSaved(saved);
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
    if (leavingWindow ? hasUnsaved : dirty) {
      confirming.current = true;
      try {
        if (!(await confirm({ title: t("taskWorkspace.discardTitle"), confirmLabel: t("taskWorkspace.discard"), tone: "warning" })).confirmed) return;
      } finally { confirming.current = false; }
    }
    setDirty(false);
    action();
  }
  function openPath(path: string, preparationAppointment?: number) {
    void attempt(() => {
      leaveApproved.current = true;
      void navigate(path, { state: { recordReturnTo: recordReturnTo ?? (location.pathname + location.search),
        patientPreparationAppointment: preparationAppointment } });
    });
  }
  const openAppointment = () => { if (appointmentId !== undefined) openPath(`/app/appointments/${appointmentId}`); };

  const headerVisit = appointment ?? (card.isPending ? summary : undefined);
  const tabs: Tab[] = ["visit", ...(canViewPayments && (draft || client || (card.isPending && summary?.client)) ? ["payment" as const] : []),
    ...(draft || (headerVisit?.branch && !headerVisit.is_archived) ? ["materials" as const] : []), ...(canViewPlans ? ["plan" as const] : []),
    ...(medical ? ["team", "documents"] as const : [])];
  const extraTabs = extraBookingTabs.filter(value => canViewPatient || value === "tasks" || value === "referrals");
  const chosenExtra = extraTabs.find(value => value === tab);
  const active = chosenExtra ?? (tabs.includes(tab) ? tab : "visit");
  const selectTab = (next: Tab, fromMore = false) => {
    const select = () => {
      saveFromTab.current = undefined;
      setMore(false);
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
      ? <ErrorState inFlow error={patient.error} onReadRetry={() => patient.refetch()} retrying={patient.isFetching} /> : null;
  const patientTags = patientTagsQuery.error ? [] : (patientTagsQuery.data ?? []).filter(tag => tag.tag_name);
  const editNotes = !appointment?.is_archived && data?.available_action_details?.some(action => action.id === "add_note" && action.allowed) === true;
  const documents = clinical.error ? undefined : clinical.data;
  const documentsStatus = normalizeAppError(clinical.error).status ?? 0;
  const parentContacts = (["mother", "father"] as const).map(parent => ({ parent,
    name: identity?.demographics[`${parent}_name`], phone: identity?.demographics[`${parent}_phone`] }));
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
  const draftDay = Number.isFinite(draftInstant) ? new Intl.DateTimeFormat(language, {dateStyle: "long", timeZone: "UTC"}).format(draftInstant) : "";
  const draftTime = (value?: string) => value && Number.isFinite(Date.parse(value))
    ? new Intl.DateTimeFormat(language, { hour: "2-digit", minute: "2-digit", timeZone: business.timezone }).format(new Date(value)) : "";
  const draftRange = [draftTime(draftPreview?.start), draftTime(draftPreview?.end)].filter(Boolean).join("–");
  const draftRoom = draftPreview?.room || (draft && "slot" in draft ? draft.slot.roomName : "");
  const draftSummary = [draftDay, draftRange, draftPreview?.branch, draftRoom].filter(Boolean).join(" · ");
  const savedSummary = headerVisit && [
    `${formatDateTime(headerVisit.start_at, business.timezone, true, language)} – ${draftTime(headerVisit.end_at)}`,
    headerVisit.branch_name, room, headerVisit.resource_name,
  ].filter(Boolean).join(" · ");
  const headerSummary = draft ? draftSummary : savedSummary;
  return <>
    {(hasUnsaved || pending) && <DraftGuard dirty={hasUnsaved} pending={pending} saved={leaveApproved} />}
    <Modal open size="xl" backdropClassName="px-3 py-2"
      bodyClassName="overscroll-y-contain px-3 pb-3 pt-0 sm:px-5 sm:pb-3.5 sm:pt-0 sm:[scrollbar-gutter:stable] min-[1080px]:pb-2"
      className="h-[calc(100dvh-1rem)] max-h-none max-w-[72rem] sm:max-h-none [&>header]:h-auto [&>header]:min-h-[46px] [&>header]:py-0 [&>header>h2]:whitespace-normal [&>footer]:min-h-[45px] [&>footer]:px-2.5 [&>footer]:py-1.5 sm:[&>footer]:px-5 [&>.platforma-notification-viewport]:[--notification-bottom:max(64px,env(safe-area-inset-bottom),calc(var(--notification-nav-clearance,0px)+var(--notification-gap)))]"
      title={<span ref={heading} tabIndex={-1} className="flex flex-wrap items-center gap-x-2.5 gap-y-0">{draft ? t("calendar.newBooking") : name ? t("calendar.card.recordTitle", { name }) : t(labels.visit)}
        {headerVisit && <>
          <span className="whitespace-nowrap text-xs font-medium text-platforma-subtle">№ {headerVisit.id}</span>
          <StatusBadge status={appointmentDisplayStatus(headerVisit)} />
        </>}
        {draft && <span className="rounded-full border border-platforma-border px-2 py-0.5 text-[11px] font-semibold leading-4 text-platforma-subtle">
          {t(draftRange ? "medical.booking.draft.freeSlot" : "medical.booking.draft.chooseTime")}
        </span>}
        {headerSummary && <span className="block min-w-0 basis-full break-words text-xs font-medium leading-4 text-platforma-subtle sm:basis-auto" data-testid="booking-slot-summary">
          {headerSummary}
        </span>}</span>}
      onClose={() => void attempt(close)} closeOnBackdrop={false} testId={draft ? "calendar-create-dialog" : "calendar-appointment-dialog"}
      footer={draft ? <div ref={setDraftFooter} /> : appointment && data && <div className="flex flex-wrap items-start justify-between gap-1.5">
        <AppointmentCardActions key={appointment.id} data={data} timeZone={business.timezone} disabled={dirty || savePending || panelBusy}
          onPendingChange={setActionPending} secondaryPrimary={Boolean(visitPrimary || preparePatient || dirty)}
          allowAdministrativeCompletion={allowAdministrativeCompletion} showScheduleAction={active === "team"} scheduleActionTarget={active === "visit" ? scheduleActionTarget : null} />
        <div className="ml-auto min-w-0 max-w-md space-y-1">
          {readinessHint && <div className="flex flex-wrap items-center justify-end gap-x-2 text-right text-xs text-platforma-subtle">
            <p id={`${id}-visit-readiness`} role="status">{t(readinessHint)}</p>
            {readinessFailure && <Button size="sm" variant="ghost" className="min-h-11 sm:min-h-9" disabled={blocked || readinessFailure.isFetching}
              onClick={() => void readinessFailure.refetch({ cancelRefetch: false })}>{t("common.retry")}</Button>}
          </div>}
          <div className="flex flex-wrap justify-end gap-1.5">
            <div ref={setSavedFooter} className="empty:hidden" />
            {preparePatient && <Button size="sm" className="min-h-11 sm:min-h-9" variant={canOpenClinical || dirty ? "secondary" : "primary"} disabled={blocked}
              onClick={() => openPath(`${patientPath(`/app/clients/${patientId}/patient-data`)}?branch=${branch}`, appointment.id)}>
              {t(preparation.state === "profile_required" ? "medical.preparation.enterData" : "medical.pagePatientData")}
            </Button>}
            <Button size="sm" className="min-h-11 sm:min-h-9" variant={visitPrimary && !dirty ? "primary" : "secondary"} disabled={blocked}
              aria-describedby={readinessHint ? `${id}-visit-readiness` : undefined} onClick={openAppointment}>
              {t(visitLabel)}
            </Button>
          </div>
        </div>
      </div>}>
        <div className="sticky top-0 z-10 mb-2 flex min-w-0 border-b border-platforma-border bg-surface-card pt-1">
          <Tabs value={active} options={[...tabs, ...(chosenExtra ? [chosenExtra] : [])].map(value => ({ value, label: t(labels[value]) }))}
            onChange={next => { if (next !== active) selectTab(next); }} idPrefix={id} ariaLabel={t("clients.card.sections")} appearance="underline"
            className="min-w-0 border-b-0 bg-surface-card [&_[role=tab]]:min-h-11 max-[480px]:[&_[role=tab]]:px-2 max-[480px]:[&_[role=tab]]:text-xs" />
          <div className="relative shrink-0" onKeyDown={event => {
            if (event.key !== "Escape" || !more) return;
            event.preventDefault(); setMore(false); moreButton.current?.focus();
          }}>
            <button ref={moreButton} type="button" className="platforma-focus-ring min-h-11 px-2 text-sm font-semibold hover:bg-surface-hover max-[480px]:text-xs"
              aria-expanded={more} aria-controls={`${id}-booking-more`} onClick={() => setMore(value => !value)} disabled={blocked}>
              {t("medical.booking.draft.more")}
            </button>
            <div id={`${id}-booking-more`} hidden={!more} className="absolute right-0 top-full z-10 w-max max-w-60 rounded-card border border-platforma-border bg-surface-card p-1 shadow-card">
              {extraTabs.map(next => <button key={next} type="button"
                className="platforma-focus-ring block min-h-9 w-full rounded-control px-3 py-1 text-left text-sm hover:bg-surface-hover"
                onClick={() => selectTab(next, true)}>
                {t(labels[next])}
              </button>)}
            </div>
          </div>
        </div>
      {draft ? <>
        <div id={`${id}-panel-visit`} role="tabpanel" aria-labelledby={`${id}-tab-visit`} hidden={active !== "visit"}>
          <CalendarBookingForm draft={draft} business={business} userId={user?.id} onSaved={finishBooking}
            onBookingPreview={setDraftPreview} childRequest={childRequest}
            preparation={bookingPreparation}
            bookingAssistant={bookingAssistant} onBookingAssistantChange={setBookingAssistant}
            bookingSecond={{ value: second, onChange: setSecond }}
            bookingFooter={{ target: draftFooter, revealForm: () => {
              saveFromTab.current = active;
              if (active !== "visit") flushSync(() => setTab("visit"));
            } }}
            onReadRestricted={close} onCancel={() => void attempt(close)} onDirtyChange={setDirty} onSavePending={setSavePending} onPatientPending={setPatientPending} />
        </div>
        {active !== "visit" && <div id={`${id}-panel-${active}`} role="tabpanel" aria-labelledby={`${id}-tab-${active}`}
          tabIndex={0} className="platforma-focus-ring space-y-4 rounded-control">
          <CalendarBookingPreview tab={active} value={draftPreview} businessId={business.id} userId={user?.id} currency={business.currency}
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
      </> : <>
      {card.isPending ? <LoadingState /> : card.error ? <ErrorState inFlow error={card.error} onReadRetry={() => card.refetch({ cancelRefetch: false })} retrying={card.isFetching} /> : !appointment || !data ? <p role="status">{t("crmCard.loadError")}</p> : <>
        <div key={active} id={`${id}-panel-${active}`} role="tabpanel" aria-labelledby={`${id}-tab-${active}`} tabIndex={0} className="platforma-focus-ring space-y-4 rounded-control">
          {waitingPreparation && <LoadingState />}
          {preparationTab && (discard.error || (persisted.error && normalizeAppError(persisted.error).status !== 404)) && <ErrorState inFlow
            error={discard.error || persisted.error} onReadRetry={() => { discard.reset(); return persisted.refetch(); }} />}
          {active === "visit" && <CalendarSavedBookingFields appointment={appointment} client={data.client} identity={identity}
            timeZone={business.timezone} currency={business.currency} canViewPrice={canViewPayments}
            scheduleActionTarget={setScheduleActionTarget} reasonTarget={setReasonTarget} patientState={patientState}
            statusTarget={setStatusTarget} recordNumber={readiness?.active_record?.number || clinical.data?.context?.active_record?.number}
            patientActions={patientId && canViewPatient && <div className="flex flex-wrap gap-1.5">
              <Button size="sm" variant="secondary" onClick={() => openPath(patientPath(`/app/clients/${patientId}`))}>{t("medical.page.patientCard")}</Button>
              {capabilities?.medical_workspace?.patient_data && <Button size="sm" variant="ghost" onClick={() => openPath(patientPath(`/app/clients/${patientId}/patient-data`))}>{t("calendar.card.patientData")}</Button>}
            </div>}
            visitNotes={<AppointmentNotesEditor key={appointment.id} appointment={appointment} canEdit={editNotes}
              booking={{ reasonTarget, statusTarget, profileEnabled: business.business_type === "dentistry", canViewPatient: !!data.client && canViewPatient,
                canEditPatientStatus: hasPermission(user, business.id, "clients", "update"), patientStatus: data.client?.booking_status,
                source: data.client?.source_detail, patientNote: data.client?.notes }}
              label={t("medical.booking.visitNote")} footer={savedFooter} onDirtyChange={setDirty} onPendingChange={setSavePending}
              onSavedAndClose={() => { leaveApproved.current = true; close(); }} />}
            details={patientTags.length > 0 && <div><h4 className="text-sm font-semibold">{t("medical.booking.tags")}</h4>
                <ul className="mt-1 flex flex-wrap gap-1.5">{patientTags.map(tag => <li key={tag.id}
                  className="break-all rounded-full bg-surface-muted px-2 py-1 text-xs">{tag.tag_name}</li>)}</ul>
              </div>}
            history={<details className="space-y-3">
                <summary className="platforma-focus-ring cursor-pointer text-sm font-semibold">{t("crmCard.timeline")}</summary>
                <EntityTimelineList data={data} locale={language} timeZone={business.timezone} />
              </details>}
          />}
          {active === "tasks" && <section className="space-y-3">
            <h3 className="font-semibold">{t("medical.booking.draft.visitTasks")}</h3>
            {canViewTasks ? (data.tasks.length ? <ul className="space-y-1.5">{data.tasks.map(task => <li key={task.id}>
              <Button variant="secondary" onClick={() => openPath(`/app/tasks/${task.id}`)}>{task.title}</Button>
            </li>)}</ul> : <p role="status" className="text-sm text-platforma-subtle">{t("tasks.emptyTitle")}</p>)
              : <p role="status" className="text-sm text-platforma-subtle">{t("medical.denied")}</p>}
          </section>}
          {active === "family" && <section className="space-y-3">
            <h3 className="font-semibold">{t("medical.booking.draft.familyTitle")}</h3>
            {patientState || (identity ? <dl className="grid gap-3 sm:grid-cols-2">
              {parentContacts.filter(contact => contact.name || contact.phone).map(({ parent, name, phone }) => <div key={parent}>
                <dt className="text-sm text-platforma-subtle">{t(`calendar.card.${parent}_name`)}</dt>
                <dd>{[name, phone].filter(Boolean).join(" · ")}</dd>
              </div>)}
            </dl> : <p role="status" className="text-sm text-platforma-subtle">{t("calendar.card.noPatientProfile")}</p>)}
            {identity && patientId && <Button variant="secondary" onClick={() => openPath(patientPath(`/app/clients/${patientId}/patient-data`))}>{t("calendar.card.patientData")}</Button>}
          </section>}
          {active === "identity" && <section className="space-y-3">
            <h3 className="font-semibold">{t("medical.booking.draft.identityTitle")}</h3>
            {patientState || (identity ? <p>{t(identity.identity_status === "verified" ? "medical.verified" : "medical.unverified")}</p>
              : <p role="status" className="text-sm text-platforma-subtle">{t("calendar.card.noPatientProfile")}</p>)}
            {identity && patientId && <Button variant="secondary" onClick={() => openPath(patientPath(`/app/clients/${patientId}/patient-data`))}>{t("calendar.card.patientData")}</Button>}
            <p className="text-sm text-platforma-subtle">{t("medical.booking.draft.externalLookup")}. {t("medical.booking.draft.noProvider")}</p>
          </section>}
          {active === "referrals" && <section className="space-y-3">
            <h3 className="font-semibold">{t("medical.booking.draft.referrals")}</h3>
            <p role="status" className="text-sm text-platforma-subtle">{t("medical.booking.saved.referralsUnavailable")}</p>
          </section>}
          {active === "payment" && !waitingPreparation && client && user && <CalendarAppointmentPayments appointment={appointment} client={client} userId={user.id} timeZone={business.timezone}
            currency={business.currency} dental={business.business_type === "dentistry"}
            canCreate={canPreparePayment} canViewPlan={canViewPlans} onFormOpen={setPanelBusy}
            preparation={savedPreparation?.payment} discardPreparation={discardButton(savedPreparation?.payment)} onPreparationUsed={refreshPreparation} />}
          {active === "materials" && !waitingPreparation && <VisitStockPanel business={business.id} appointment={appointment.id} timezone={business.timezone}
            showUnavailable onDirtyChange={setDirty} onPendingChange={setSavePending}
            preparation={savedPreparation?.materials} discardPreparation={discardButton(savedPreparation?.materials)}
            onPreparationUsed={refreshPreparation} />}
          {active === "plan" && (appointment.visit_plan ? <AppointmentPlanPanel showUnavailable appointment={appointment} timeZone={business.timezone} />
            : client ? <CalendarPatientPlans businessId={business.id} clientId={client.id} userId={user?.id} openPlans={planId =>
              openPath(`/app/appointments?view=plans&client=${client.id}${planId ? `&plan=${planId}` : ""}`)} />
              : <p className="text-sm text-platforma-subtle">{t("calendar.card.noLinkedPlan")}</p>)}
          {active === "team" && <>
            <dl className="rounded-card bg-surface-muted p-4"><dt className="text-sm text-platforma-subtle">{t("appointment.resource")}</dt><dd className="font-semibold">{appointment.resource_name || t("appointment.noResource")}</dd></dl>
            {appointment.booking_assistant_name && <dl className="rounded-card bg-surface-muted p-4">
              <dt className="text-sm text-platforma-subtle">{t("medical.booking.assistant")}</dt>
              <dd className="font-semibold">{appointment.booking_assistant_name}</dd>
            </dl>}
            {appointment.second_resource && <dl className="grid gap-3 rounded-card bg-surface-muted p-4 sm:grid-cols-2">
              <div><dt className="text-sm text-platforma-subtle">{t("medical.booking.secondStaff")}</dt><dd className="font-semibold">{appointment.second_resource_name}</dd></div>
              <div><dt className="text-sm text-platforma-subtle">{t("medical.booking.secondRoom")}</dt><dd className="font-semibold">{appointment.second_room_name}</dd></div>
            </dl>}
            {localOverviewEnabled ? (overviewState ?? (localOverview.data?.assistants.length ? <ul className="space-y-2">
              {localOverview.data.assistants.map(row => <li key={row.id} className="rounded-card bg-surface-muted p-4">
                <p className="font-medium">{row.name}</p><p className="text-sm text-platforma-subtle">{t(`medical.assistants.state.${row.state}`)}</p>
              </li>)}
            </ul> : <p className="text-sm text-platforma-subtle" role="status">{t("medical.assistants.empty")}</p>))
              : patient.isFetching ? <LoadingState /> : normalizeAppError(patient.error).category === "not_found" ? <p className="text-sm text-platforma-subtle" role="status">{t("calendar.card.noPatientProfile")}</p>
              : <AppointmentAssistants expanded scope={{ business_id: business.id, appointment_id: appointment.id, patient_id: identity?.id }} onPending={setPanelBusy} />}
          </>}
          {active === "documents" && canViewPatient && canOpenClinical && patientId && <div className="flex justify-end">
            <Button variant="secondary" onClick={() => openPath(patientPath(`/app/clients/${patientId}/documents`))}>{t("medical.documents.openPatientRegister")}</Button>
          </div>}
          {active === "documents" && savedPreparation?.template && <div className="flex flex-wrap items-center justify-between gap-2 rounded-card bg-surface-muted p-4 text-sm">
            <div>
              {savedPreparation.template.available && <p className="font-semibold">{savedPreparation.template.title}</p>}
              <p className="text-platforma-subtle">{t(savedPreparation.template.available ? "medical.booking.draft.templatePreparationWaiting" : "medical.booking.saved.templateUnavailable")}</p>
            </div>
            {discardButton(savedPreparation.template)}
          </div>}
          {active === "documents" && !waitingPreparation && (localOverviewEnabled ? (overviewState ?? (localOverview.data?.documents.length ? <ul className="space-y-2">
            {localOverview.data.documents.map(row => <li key={row.id} className="rounded-card bg-surface-muted p-4">
              <p className="font-medium">{row.template_code}</p><p className="text-sm text-platforma-subtle">{t(documentStates[row.state])}</p>
            </li>)}
          </ul> : <p className="text-sm text-platforma-subtle" role="status">{t("calendar.card.noVisitDocuments")}</p>))
          : completed ? (branch ? <Suspense fallback={<LoadingState />}>
            <CompletedVisitDocuments businessId={business.id} branchId={branch} clientId={patientId} appointmentId={appointment.id}
              userId={user?.id} onIssuanceOpen={setPanelBusy} />
          </Suspense> : <p className="text-sm text-platforma-subtle">{t("calendar.card.noVisitDocuments")}</p>)
          : clinical.isPending ? <LoadingState /> : clinical.error ? <ErrorState inFlow error={clinical.error}
            action={documentsStatus >= 500 ? <Button variant="secondary" disabled={clinical.isFetching}
              onClick={() => void clinical.refetch({ cancelRefetch: false })}>{t("common.retry")}</Button> : undefined}
            onReadRetry={() => clinical.refetch({ cancelRefetch: false })} retrying={clinical.isFetching} /> : <Suspense fallback={<LoadingState />}>
            {documents?.context?.encounter ? <DocumentWorkspace active context={documents.context} onEditor={setPanelBusy} canEdit={() => true}
              preparedTemplate={savedPreparation?.template?.available ? savedPreparation.template : undefined}
              onTemplateUsed={refreshPreparation} />
              : documents?.headPatientId && branch ? <HeadDocumentsWorkspace businessId={business.id} patientId={documents.headPatientId}
                branchId={branch} sourceAppointmentId={appointment.id} onEditor={setPanelBusy} />
              : <p className="text-sm text-platforma-subtle">{t("calendar.card.noVisitDocuments")}</p>}
          </Suspense>)}
        </div>
      </>}</>}
    </Modal>
  </>;
}
