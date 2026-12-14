import { Empty as VisitEmpty, Button as VisitButton } from "../dentalWorkspace/elements";
import { VisitHistory } from "../dentalWorkspace/VisitHistory";
import { useCrmConfirm } from "../../components/actions/useCrmConfirm";
import { useSectionQueryFailure } from "../../components/ui/SectionReadFailure";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { ArrowLeft, ChevronDown, CalendarClock, CalendarDays, Check, RotateCcw, X, Stethoscope, UserRound, FolderOpen, DoorOpen, Armchair, LockKeyhole, FilePenLine } from "lucide-react";
import type { ReactNode } from "react";
import { lazy, Suspense, useCallback, useEffect, useEffectEvent, useRef, useState } from "react";
import { Link, useBlocker, useLocation, useNavigate, useParams } from "react-router";
import { ClinicalAppointmentEntry, type ClinicalEntryHandle } from "../medical/ClinicalAppointmentEntry";
import { CompletedVisitFollowUp } from "../medical/CompletedVisitFollowUp";
import { CompletedVisitDocuments } from "../medical/documents/CompletedVisitDocuments";
import { AppointmentExamHistory } from "../medical/ClinicalHistory";
import { AppointmentPreparationCard } from "../medical/AppointmentPreparationCard";
import { CorrectionAccessPanel } from "../medical/CorrectionAccessPanel";
import type { RoleDraftState } from "../medical/roles/MedicalRoleCommand";
import { Tabs } from "../../components/ui/Tabs";
import "../medical/entityPages.css";
import { EntityAttachmentsPanel } from "../../components/crm/drawers/EntityAttachmentsPanel";
import { EntityNotesPanel } from "../../components/crm/drawers/EntityNotesPanel";
import { AppointmentNotesEditor } from "../../components/crm/appointment-card/AppointmentCardOverview";
import { VisitStockPanel } from "../management/VisitStockPanel";

import {
  appointmentsApi,
  type AppointmentReschedulePayload,
} from "../../api/appointments";
import { crmCardsApi } from "../../api/crmCards";
import { branchesApi } from "../../api/branches";
import { medicalClinicalApi } from "../../api/medicalClinical";
import { normalizeAppError } from "../../api/appError";
import { useActionConfirm } from "../../components/actions/ActionConfirmProvider";
import { useActionFeedback } from "../../components/actions/useActionFeedback";
import {
  EntityWorkspaceEmptyState,
  EntityWorkspaceLoadingState,
  EntityWorkspaceRoot,
} from "../../components/crm";
import { AppointmentRescheduleForm } from "../../components/forms/AppointmentRescheduleForm";
import { formatTimelineEventText } from "../../components/crm/drawers/timelineHelpers";
import { Button } from "../../components/ui/Button";
import { StatusBadge } from "../../components/ui/StatusBadge";
import { SectionForbidden } from "../../app/routeGuards";
import { ErrorState, LoadingState } from "../../components/ui/StateViews";
import { Modal } from "../../components/ui/Modal";
import { dateInTimeZone, formatDateTime } from "../../lib/format";
import { refreshAppointmentQueries } from "../../lib/appointmentCache";
import { appointmentDisplayStatus, dentalVisitRefreshInterval, hasClinicalAppointmentEntry } from "./appointmentDisplayStatus";
import { useI18n } from "../../lib/i18n";
import { useActiveBusiness } from "../../hooks/useBusiness";
import { useEntityData } from "../../hooks/useEntityData";
import type { ActivityEvent, Appointment, Task } from "../../types";
import { useAuth } from "../auth/AuthProvider";
import { recordReturnPath } from "./recordFilters";
import { useDentalWorkspace, usePatientRoute } from "../medical/PatientWorkspaceScope";
import { canViewVisitPlans, hasPermission } from "../../lib/permissions";
import { TaskEditor } from "../tasks/components/TaskEditor";
import { useUnsavedEntryWarning } from "../auth/useUnsavedEntryWarning";
import { ClinicalPageSlots } from "../medical/clinicalPageSlots";
import { ActionMenu, type ActionMenuItem } from "../../components/ui/ActionMenu";
import "../medical/appointmentReference.css";
import { VisitPreparation } from "../dentalWorkspace/VisitPreparation";

const VisitPage = lazy(() => import("../dentalWorkspace/VisitPage"));

function asNumericId(value: string | undefined): number | null {
  const id = Number(value);
  return Number.isFinite(id) && id > 0 ? id : null;
}

function appointmentTab(search: string) {
  return ({ timeline: "history", documents: "documents", "document-new": "document-new", files: "files", tasks: "tasks" }[
    new URLSearchParams(search).get("tab") || ""
  ] || "visit");
}

function getAllowedStatusActions(appointment: Appointment) {
  if (appointment.status === "created" || appointment.status === "rescheduled")
    return ["confirmed", "completed", "cancelled", "no_show"] as Appointment["status"][];
  if (appointment.status === "confirmed")
    return ["completed", "cancelled", "no_show"] as Appointment["status"][];
  return [] as Appointment["status"][];
}

const statusActivityLabels = new Map([
  ["appointment_confirmed", "status.confirmed"],
  ["appointment_completed", "records.completed"],
  ["appointment_cancelled", "records.cancelled"],
  ["appointment_no_show", "records.no_show"],
  ["appointment_rescheduled", "appointments.rescheduledNotice"],
]);

export function AppointmentWorkspacePage() {
  const confirmCrm = useCrmConfirm();
  const { t, language } = useI18n();
  const patientPath = usePatientRoute();
  const dentalWorkspace = useDentalWorkspace();
  const navigate = useNavigate();
  const location = useLocation();
  const confirmAction = useActionConfirm();
  const { notifyError, notifySuccess } = useActionFeedback();
  const queryClient = useQueryClient();
  const { business } = useActiveBusiness();
  const { user } = useAuth();
  const { resources } = useEntityData({ resources: true });
  const { id: routeId } = useParams();
  const appointmentId = asNumericId(routeId);
  const reschedulePending = useRef(false);
  const [rescheduleOpen, setRescheduleOpen] = useState(false);
  const [editOpen, setEditOpen] = useState(false);
  const [handledForm, setHandledForm] = useState("");
  const handledCancellation = useRef("");
  const [taskOpen, setTaskOpen] = useState(false);
  const [transientTab, setTransientTab] = useState<{ key: string; tab: string }>();
  const approvedTabSearch = useRef<string | null>(null);
  const [deniedScope, setDeniedScope] = useState("");
  const scope = `${business?.id}:${appointmentId}:${user?.id}`;
  const routeTab = appointmentTab(location.search);
  const requestedTab = transientTab?.key === location.key ? transientTab.tab : routeTab;
  const tab = deniedScope === scope && (requestedTab === "documents" || requestedTab === "document-new") ? "visit"
    : requestedTab;
  const returnTab = transientTab?.key === location.key && (routeTab === "documents" || routeTab === "history")
    ? routeTab : "visit";
  const documentPage = tab === "document-new";
  const openDocumentPage = (next: "document-new" | "documents" | "visit") => {
    const params = new URLSearchParams(location.search);
    params.delete("form");
    if (next === "visit") params.delete("tab");
    else params.set("tab", next);
    const search = params.toString();
    navigate({ pathname: location.pathname, search: search ? `?${search}` : "" },
      { replace: next !== "document-new" });
  };
  const [createDocument, setCreateDocument] = useState<number | false>(false);
  const [requiredDocument, setRequiredDocument] = useState<{ scope: string; version: number } | null>(null);
  const clearCreateDocument = useCallback(() => setCreateDocument(false), []);
  const [rescheduleDirty, setRescheduleDirty] = useState(false);
  useUnsavedEntryWarning(rescheduleDirty);
  const closeReschedule = async () => { if (!reschedulePending.current && (!rescheduleDirty || (await confirmCrm(t("medical.clinical.discard"))))) setRescheduleOpen(false); };
  const [clinicalDirty, setClinicalDirtyState] = useState(false);
  const clinicalDirtyRef = useRef(false);
  const setClinicalDirty = useCallback((dirty: boolean) => {
    clinicalDirtyRef.current = dirty;
    setClinicalDirtyState(dirty);
  }, []);
  const [clinicalEpoch, setClinicalEpoch] = useState(0);
  const [saveSlot, setSaveSlot] = useState<HTMLDivElement | null>(null);
  const [completionSlot, setCompletionSlot] = useState<HTMLDivElement | null>(null);
  const [warningsSlot, setWarningsSlot] = useState<HTMLDivElement | null>(null);
  const [contextSlot, setContextSlot] = useState<HTMLDivElement | null>(null);
  const [panelDirty, setPanelDirty] = useState(false);
  const [panelPending, setPanelPending] = useState(false);
  const onCorrectionDraft = useCallback(({ dirty, pending }: RoleDraftState) => {
    setPanelDirty(dirty);
    setPanelPending(pending);
  }, []);
  useUnsavedEntryWarning(panelDirty || panelPending);
  const clinical = useRef<ClinicalEntryHandle>(null);
  const medical = user?.capabilities?.[String(business?.id)]?.modules?.medical_records === true;
  const denied = useCallback(() => {
    setDeniedScope(scope); setTransientTab(undefined); setClinicalDirty(false); setCreateDocument(false); setRequiredDocument(null);
  }, [scope, setClinicalDirty]);
  const workspace = user?.capabilities?.[String(business?.id)]?.medical_workspace;
  const canViewClinicalWorkspace = workspace?.record_registry === true;
  const clinicalEnabled = medical && canViewClinicalWorkspace && deniedScope !== scope;
  const blocker = useBlocker(({ currentLocation, nextLocation }) =>
    (clinicalDirtyRef.current || rescheduleDirty || panelDirty || panelPending) &&
    !(nextLocation.pathname === currentLocation.pathname && nextLocation.search === approvedTabSearch.current));
  useEffect(() => {
    if (blocker.state !== "blocked") return;
    if (reschedulePending.current || panelPending) { blocker.reset(); return; }
    let active = true;
    void (async () => {
      if ((panelDirty || rescheduleDirty) && !(await confirmCrm(t("medical.clinical.discard")))) return false;
      if (!active || reschedulePending.current) return false;
      return clinical.current?.beforeLeave() ?? true;
    })().then(allowed => {
      if (active) { if (allowed) blocker.proceed(); else blocker.reset(); }
    });
    return () => { active = false; };
  }, [blocker, rescheduleDirty, panelDirty, panelPending, t, confirmCrm]);
  async function selectTab(next: string, create: number | false = false) {
    if (panelPending || (panelDirty && !(await confirmCrm(t("medical.clinical.discard"))))) return;
    setPanelDirty(false);
    if (!clinicalDirty || await clinical.current?.beforeLeave()) {
      if (clinicalDirty) setClinicalEpoch(value => value + 1);
      setClinicalDirty(false); setCreateDocument(create);
      if (next === "visit" || next === "documents" || next === "history") {
        setTransientTab(undefined);
        navigateTab(next);
      } else {
        setTransientTab({ key: location.key, tab: next });
      }
    }
  }
  const navigateTab = useCallback((next: "visit" | "documents" | "history") => {
    const search = new URLSearchParams(location.search);
    if (next !== "history") {
      if (search.has("source_visit") || search.has("history")) search.delete("exam");
      search.delete("source_visit");
      search.delete("history");
    }
    if (next !== "documents") { search.delete("section"); search.delete("form"); search.delete("tooth"); }
    if (next === "visit") search.delete("tab");
    else search.set("tab", next === "history" ? "timeline" : next);
    const target = search.size ? `?${search}` : "";
    if (target === location.search) return;
    approvedTabSearch.current = target;
    try {
      navigate({ pathname: location.pathname, search: target, hash: location.hash }, { state: location.state, preventScrollReset: true });
    } finally {
      approvedTabSearch.current = null;
    }
  }, [location.pathname, location.search, location.hash, location.state, navigate]);
  useEffect(() => {
    if (!requiredDocument) return;
    if (requiredDocument.scope !== scope || !clinicalEnabled) {
      setRequiredDocument(null);
      return;
    }
    if (clinicalDirty || panelDirty || panelPending || rescheduleDirty) return;
    setCreateDocument(requiredDocument.version);
    setTransientTab(undefined);
    navigateTab("documents");
    setRequiredDocument(null);
    document.getElementById("appointment-page-tab-documents")?.focus();
  }, [requiredDocument, scope, clinicalEnabled, clinicalDirty, panelDirty, panelPending, rescheduleDirty, navigateTab]);

  const cardQuery = useQuery({
    queryKey: ["crm-card", "appointment", appointmentId, business?.id, user?.id],
    queryFn: () =>
      crmCardsApi.get({ type: "appointment", id: appointmentId as number, business: business?.id }),
    enabled: Boolean(appointmentId && business),
  });

  const appointment = cardQuery.data?.appointment || null;
  const client = cardQuery.data?.client || null;
  const reservations = appointment?.reserved_resources || [];
  const visitCatalog = useQuery({
    queryKey: ["branch-catalog", appointment?.branch, business?.id, user?.id],
    queryFn: () => branchesApi.catalog(appointment!.branch!),
    enabled: medical && tab === "visit" && Boolean(appointment?.branch && reservations.length),
    retry: false,
  });
  const checkPreparation = Boolean(medical && appointment && client && hasClinicalAppointmentEntry(appointment) &&
    appointment.visit_status !== "in_progress" &&
    tab === "visit" && user?.capabilities?.[String(appointment.business)]?.medical_workspace?.patient_data);
  const preparationQuery = useQuery({
    queryKey: ["appointment-patient-preparation", appointment?.business, appointment?.id, appointment?.updated_at, user?.id],
    queryFn: ({ signal }) => medicalClinicalApi.appointmentPreparation({ business_id: appointment!.business, appointment_id: appointment!.id }, signal),
    enabled: checkPreparation,
    refetchOnMount: "always",
    refetchInterval: dentalVisitRefreshInterval,
    retry: false,
  });
  const preparation = checkPreparation && !preparationQuery.error ? preparationQuery.data : null;
  const showPreparation = preparation && (preparation.state !== "identity_ready" || !clinicalEnabled);
  const preparationFailed = checkPreparation && preparationQuery.error &&
    normalizeAppError(preparationQuery.error).category !== "permission";
  const returnPath = recordReturnPath(location.state?.recordReturnTo);
  const calendarReturn = medical && /^\/app\/(calendar|dashboard)(\?|$)/.test(returnPath);
  const lead = cardQuery.data?.lead || null;
  const tasks = cardQuery.data?.tasks || [];
  const timeline = cardQuery.data?.timeline || [];
  const statusHistory = medical ? timeline.filter(event =>
    event.entity_type === "Appointment" && event.entity_id === String(appointmentId) && statusActivityLabels.has(event.event_type)) : [];
  const canUpdateAppointment = !!appointment && !appointment.is_archived &&
    cardQuery.data?.available_action_details?.some(action =>
      action.resource === "appointments" && action.action === "update" && action.allowed) === true;
  const canAddNote = !!appointment && !appointment.is_archived && cardQuery.data?.available_action_details?.some(action => action.id === "add_note" && action.allowed) === true;
  const statusActions =
    appointment && canUpdateAppointment
      ? getAllowedStatusActions(appointment).filter(status => status !== "cancelled"
          || cardQuery.data?.available_action_details?.some(action => action.id === "cancel" && action.allowed))
      : [];
  const canReschedule =
    appointment && canUpdateAppointment
      ? cardQuery.data?.available_action_details?.some(action => action.id === "reschedule" && action.allowed) === true
      : false;
  const formParams = new URLSearchParams(location.search);
  const requestedForm = formParams.get("form");
  const requestedDate = formParams.get("date") || "";
  const requestedTime = formParams.get("time") || "";
  const pendingForm = appointment && handledForm !== location.key ? requestedForm : null;
  useEffect(() => {
    if (pendingForm !== "edit" && pendingForm !== "reschedule") return;
    setHandledForm(location.key);
    setEditOpen(pendingForm === "edit");
    setRescheduleOpen(pendingForm === "reschedule" && canReschedule);
  }, [location.key, pendingForm, canReschedule]);

  const invalidateAppointment = async (updated?: Appointment) => {
    await refreshAppointmentQueries(queryClient, updated);
  };

  const statusMutation = useMutation<
    Appointment,
    Error,
    { status: Appointment["status"]; reason?: string; expected_updated_at: string }
  >({
    mutationFn: ({ status, reason, expected_updated_at }) => {
      if (!appointmentId) throw new Error(t("appointments.title"));
      if (status === "confirmed") return appointmentsApi.confirm(appointmentId, expected_updated_at);
      if (status === "cancelled")
        return appointmentsApi.cancel(appointmentId, { reason: reason || "", expected_updated_at });
      if (status === "completed")
        return appointmentsApi.complete(appointmentId, expected_updated_at, reason);
      if (status === "no_show")
        return appointmentsApi.noShow(appointmentId, { reason: reason || "", expected_updated_at });
      return appointmentsApi.get(appointmentId);
    },
    onSuccess: async (updated) => {
      notifySuccess(t("appointments.actionDone"));
      await invalidateAppointment(updated);
    },
    onError: (error) => notifyError(error, { actionLabel: t("common.refresh"), retry: () => invalidateAppointment() }),
  });

  const rescheduleMutation = useMutation<
    Appointment,
    Error,
    AppointmentReschedulePayload
  >({
    mutationFn: (payload) => {
      if (!appointmentId) throw new Error(t("appointments.title"));
      reschedulePending.current = true;
      return appointmentsApi.reschedule({ id: appointmentId, payload });
    },
    onSettled: () => { reschedulePending.current = false; },
    onSuccess: async (updated) => {
      setRescheduleOpen(false);
      notifySuccess(t("appointments.rescheduledNotice"));
      await invalidateAppointment(updated);
    },
    onError: (error) =>
      notifyError(error, {
        actionLabel: t("common.refresh"),
        retry: () => invalidateAppointment(),
      }),
  });

  async function requestReasonAction(status: Appointment["status"]) {
    const expected_updated_at = appointment?.updated_at;
    if (!expected_updated_at) return;
    const result = await confirmAction({
      title: t(status === "completed" ? "records.earlyCompletion" : "appointments.statusReasonTitle"),
      description: t(status === "completed" ? "records.earlyCompletionReason" : "appointments.statusReasonPlaceholder"),
      confirmLabel: getAppointmentActionLabel(status, t),
      tone: "warning",
      reason: {
        label: t("appointments.statusReason"),
        placeholder: t(status === "completed" ? "records.earlyCompletionReason" : "appointments.statusReasonPlaceholder"),
        required: true,
        minLength: 3,
      },
    });
    if (!result.confirmed || !result.reason) return;
    statusMutation.mutate({ status, reason: result.reason, expected_updated_at });
  }

  const openCancellation = useEffectEvent(() => {
    if (statusActions.includes("cancelled") && !clinicalDirty && !panelDirty && !panelPending) {
      void requestReasonAction("cancelled");
    }
  });
  useEffect(() => {
    if (pendingForm !== "cancel" || handledCancellation.current === location.key) return;
    handledCancellation.current = location.key;
    openCancellation();
  }, [location.key, pendingForm]);

  const sectionFailure = useSectionQueryFailure(cardQuery);
  // Treat missing/withdrawn targets alike and never keep a stale editor in the tree.
  if (dentalWorkspace && medical && (!appointmentId || (cardQuery.error && [403, 404].includes(normalizeAppError(cardQuery.error).status ?? 0)))) {
    const patients = hasPermission(user, business?.id, "clients");
    return <article className="pv-ui"><div className="pv-work">
      <VisitEmpty icon={LockKeyhole} title={t("dental.page.unavailableSection")} desc={t("dental.page.checkVisitAccess")}>
        <VisitButton onClick={() => navigate(patients ? "/app/patients" : "/app/appointments", { replace: true })}>
          {t(patients ? "dental.page.toPeople" : "medical.page.toAppointments")}
        </VisitButton>
      </VisitEmpty>
    </div></article>;
  }
  if (sectionFailure) return <EntityWorkspaceRoot>{sectionFailure}</EntityWorkspaceRoot>;
  if (!appointmentId)
    return <EntityWorkspaceEmptyState title={t("records.legacyUnavailable")} />;
  if (cardQuery.isLoading || resources.isLoading)
    return <EntityWorkspaceLoadingState />;
  const pageError = cardQuery.error || resources.error;
  if (pageError && normalizeAppError(pageError).status === 404)
    return <EntityWorkspaceEmptyState title={t("actions.errorUnavailable")} />;
  if (pageError && (!appointment || [401, 403, 404].includes(normalizeAppError(pageError).status || 0)))
    return (
      <EntityWorkspaceRoot><ErrorState error={pageError} action={<Button variant="secondary" onClick={() => { void cardQuery.refetch(); void resources.refetch(); }}>{t("common.retry")}</Button>} /></EntityWorkspaceRoot>
    );
  if (!appointment) {
    return (
      <EntityWorkspaceEmptyState
        title={t("appointments.title")}
        description={t("calendar.freeDayHint")}
      />
    );
  }

  const clinicalDocuments = clinicalEnabled && hasPermission(user, appointment.business, "medical_documents");
  const deskDocuments = !canViewClinicalWorkspace && Boolean(appointment.client && appointment.branch)
    && (workspace?.print_ready || hasPermission(user, appointment.business, "medical_documents", "issue"));
  const dental = medical && !documentPage && user?.capabilities?.[String(appointment.business)]?.business_type === "dentistry";
  const clinicalFiles = dental && clinicalEnabled && hasPermission(user, appointment.business, "medical_files");
  const showDocuments = medical && (clinicalDocuments || clinicalFiles || deskDocuments);
  if ((tab === "documents" && !showDocuments) || (documentPage && (!clinicalDocuments
    || appointment.status === "completed" || !hasPermission(user, appointment.business, "medical_documents", "create")))) {
    return <SectionForbidden />;
  }
  const title =
    client?.full_name || appointment.client_name || t("common.client");
  if (!dental && medical && canViewClinicalWorkspace && appointmentTab(location.search) === "history"
    && new URLSearchParams(location.search).has("exam")) {
    return <EntityWorkspaceRoot>
      <header className="entity-identity"><div className="entity-heading"><h1>{title}</h1></div></header>
      <AppointmentExamHistory key={scope} businessId={appointment.business} clientId={appointment.client ?? undefined}
        appointmentId={appointment.id} userId={user?.id} />
    </EntityWorkspaceRoot>;
  }
  const resourceTypes = new Map([...(resources.data || []), ...(visitCatalog.data?.physical_resources || [])]
    .map(resource => [resource.id, resource.resource_type]));
  const equipmentNames = reservations.filter(reservation => resourceTypes.get(reservation.resource) === "equipment")
    .map(reservation => reservation.resource_name);
  const roomNames = reservations.filter(reservation => resourceTypes.get(reservation.resource) === "room")
    .map(reservation => reservation.resource_name);
  const roomLabel = roomNames.join(", ") || (reservations.some(reservation => !resourceTypes.has(reservation.resource))
    ? t(visitCatalog.isFetching ? "common.loadingData" : "medical.page.roomUnavailable") : t("plans.notAssigned"));

  const transitionItems: ActionMenuItem[] = statusActions.filter(status => !medical || status !== "completed").map(status => ({
    key: status, label: getAppointmentActionLabel(status, t), icon: status === "confirmed" ? Check : X,
    disabled: clinicalDirty || panelDirty || panelPending || !!pageError || statusMutation.isPending,
    onSelect: () => {
      if (status === "cancelled" || status === "no_show" || (status === "completed" && Date.now() < new Date(appointment.end_at).getTime())) void requestReasonAction(status);
      else statusMutation.mutate({ status, expected_updated_at: appointment.updated_at });
    },
  }));
  const menuItems: ActionMenuItem[] = [];
  menuItems.push({ key: "calendar", label: t("nav.calendar"), icon: CalendarClock, onSelect: () => navigate(`/app/calendar?date=${dateInTimeZone(appointment.start_at, business?.timezone || "UTC")}`) });
  if (appointment.visit_plan && canViewVisitPlans(user, appointment.business)) menuItems.push({ key: "plan", label: t("plans.plan"), icon: CalendarClock, onSelect: () => navigate(`/app/appointments?view=plans&plan=${appointment.visit_plan}`) });
  const correctionScope = medical && appointment.status === "completed" && appointment.branch && appointment.client && clinicalEnabled
    ? { business_id: appointment.business, branch_id: appointment.branch, client_id: appointment.client } : null;
  if (correctionScope) menuItems.push({ key: "correction", label: t("medical.correctionAccess.title"), icon: FilePenLine,
    onSelect: () => void selectTab("history") });
  if (hasPermission(user, business?.id, "appointments", "create") && client) menuItems.push({ key: "repeat", label: t("appointments.repeatBooking"), icon: CalendarClock, onSelect: () => navigate(`/app/appointments?create=1&client=${client.id}&service=${appointment.service || ""}&resource=${appointment.resource || ""}&branch=${appointment.branch || ""}`) });
  if (hasPermission(user, business?.id, "tasks", "create")) menuItems.push({ key: "new-task", label: t("taskWorkspace.create"), icon: CalendarClock, onSelect: () => setTaskOpen(true) });
  for (const [key, label] of [["notes", t("crmCard.notes")], ["files", t("crmCard.attachments")], ["tasks", t("nav.tasks")]]) {
    menuItems.push({ key, label, icon: CalendarClock, onSelect: () => void selectTab(key) });
  }

  const content = (
    <section className={dental ? tab !== "documents" || !deskDocuments ? "pv-stage" : "pv-native" : undefined} role={documentPage ? undefined : "tabpanel"} id={`appointment-page-panel-${tab === "history" || tab === "documents" ? tab : "visit"}`} aria-labelledby={documentPage ? undefined : `appointment-page-tab-${tab === "history" || tab === "documents" ? tab : "visit"}`}>
      {dental && tab === "history" ? <VisitHistory clinical={!!clinicalEnabled} events={timeline}
        labels={statusActivityLabels} more={!!cardQuery.data?.meta?.has_more.timeline}>
        {correctionScope && <CorrectionAccessPanel key={scope} scope={correctionScope} onState={onCorrectionDraft} />}
      </VisitHistory> : medical && tab === "history" ? <div className="space-y-4">
        {statusHistory.length > 0 && <AppointmentSection title={t("appointments.statusHistory")}>
          <div className="space-y-2">{statusHistory.map(event => <ActivityRow key={event.id} event={event} />)}</div>
        </AppointmentSection>}
        {canViewClinicalWorkspace && <AppointmentExamHistory key={scope} businessId={appointment.business} clientId={appointment.client ?? undefined}
          appointmentId={appointment.id} userId={user?.id} />}
        {!canViewClinicalWorkspace && !statusHistory.length && <p className="entity-empty">{t("tasks.noHistory")}</p>}
        {correctionScope && <CorrectionAccessPanel key={scope} scope={correctionScope} onState={onCorrectionDraft} />}
      </div> :
        showDocuments && (deskDocuments || appointment.status === "completed") && appointment.branch && tab === "documents" ?
        <CompletedVisitDocuments key={scope} businessId={appointment.business} clientId={appointment.client}
          branchId={appointment.branch} appointmentId={appointment.id} userId={user?.id} onIssuanceOpen={setPanelDirty} onFileState={onCorrectionDraft} /> :
        checkPreparation && preparationQuery.isLoading ? <LoadingState /> :
        preparationFailed ? <ErrorState error={preparationQuery.error} onReadRetry={() => preparationQuery.refetch()} /> :
        showPreparation && client && dental ? <VisitPreparation readiness={preparation} reload={() => void preparationQuery.refetch()} /> :
        showPreparation && client ? <AppointmentPreparationCard phase="preparation" title={t("medical.preparation.title")}
          testId="appointment-patient-preparation">
          <p role="status" className="entity-note">{t(preparation.state === "identity_ready" ? "medical.preparation.waitForClinician" : preparation.state === "profile_required"
            ? preparation.can_prepare ? "medical.preparation.profile" : "medical.preparation.waitForProfile"
            : preparation.can_prepare && !canViewClinicalWorkspace ? "medical.clinical.verifyFirst" : "medical.preparation.waitForIdentity")}</p>
          {preparation.can_prepare && <Link className="entity-text-link platforma-focus-ring"
            to={patientPath(`/app/clients/${client.id}/patient-data?branch=${appointment.branch}`)}
            state={{ patientPreparationAppointment: appointment.id }}>{t(preparation.state === "profile_required" ? "medical.preparation.enterData" : "medical.pagePatientData")}</Link>}
          {canViewClinicalWorkspace && preparation.state !== "identity_ready" && <Button type="button" variant="secondary"
            isLoading={preparationQuery.isFetching} onClick={() => void preparationQuery.refetch()}>{t("common.refresh")}</Button>}
        </AppointmentPreparationCard> : clinicalEnabled && (!dental || hasClinicalAppointmentEntry(appointment) || appointment.status === "completed" || tab === "documents") ? <ClinicalAppointmentEntry key={`${scope}:${clinicalEpoch}`} businessId={appointment.business} appointmentId={appointment.id} embedded pageLayout
        appointmentCompleted={appointment.status === "completed"}
        initialTab="encounter" externalTab={tab === "documents" ? tab : "encounter"} navigationRef={clinical} onDirtyChange={setClinicalDirty} onInitialAccessDenied={denied}
        createDocument={createDocument} onCreateDocumentHandled={clearCreateDocument}
        documentCreation={documentPage ? { onBack: () => openDocumentPage("visit"), onSaved: () => openDocumentPage("documents") } : undefined}
        onOpenDocuments={create => {
          if (create === true) {
            openDocumentPage("document-new");
            return;
          }
          if (typeof create === "number") {
            setRequiredDocument({ scope, version: create });
            return;
          }
          void selectTab("documents").then(() => document.getElementById("appointment-page-tab-documents")?.focus());
        }} /> :
        dental ? hasClinicalAppointmentEntry(appointment) ? <p className="hint">{t("dental.page.examRestricted")}</p> : null :
        <section className="entity-page-section"><h2>{appointment.service_name || t("calendar.visit")}</h2><p className="entity-note">{appointment.notes || t("crmCard.noNotes")}</p></section>}
      {!documentPage && (!medical || (tab !== "history" && tab !== "documents")) && <>
        {lead && <Link className="entity-text-link" to={`/app/leads/${lead.id}`}>{t("crmCard.leadNumber", { id: lead.id })}</Link>}
        {appointment.source_conversation && <Link className="entity-text-link" to={`/app/conversations/${appointment.source_conversation}`}>{t("nav.conversations")}</Link>}
      </>}
      {!documentPage && tab === "visit" && appointment.branch && <div className={dental ? "pv-native" : undefined}><VisitStockPanel key={scope} business={appointment.business}
        appointment={appointment.id} timezone={business?.timezone} onDirtyChange={setPanelDirty} onPendingChange={setPanelPending}
        hideEmpty={medical && hasClinicalAppointmentEntry(appointment) && appointment.visit_status !== "in_progress"} /></div>}
    </section>
  );
  return (
    <>
      <ClinicalPageSlots.Provider value={{ save: saveSlot, completion: completionSlot, context: contextSlot, warnings: warningsSlot }}>
        {dental ? <Suspense fallback={<LoadingState />}>
          <VisitPage title={title} key={scope} visit={appointment} client={client} tab={tab} select={next => void selectTab(next)}
            menu={menuItems} transitions={transitionItems} blocked={!!(clinicalDirty || panelPending || panelDirty || pageError)}
            reschedule={canReschedule ? () => setRescheduleOpen(true) : undefined} editNote={canUpdateAppointment ? () => setEditOpen(true) : undefined}
            to={patientPath(returnPath)} backLabel={t(calendarReturn ? "calendar.card.backToSchedule" : "medical.page.toAppointments")}
            room={roomLabel} equipment={equipmentNames} activeMedical={clinicalEnabled} showDocuments={!!showDocuments} accessLost={deniedScope === scope} retryAccess={() => setDeniedScope("")}
            taskCount={cardQuery.data?.meta?.has_more.tasks ? undefined : tasks.filter(item => !["done", "cancelled"].includes(item.status)).length}
            save={setSaveSlot} completion={setCompletionSlot} context={setContextSlot} warnings={setWarningsSlot}
            warning={pageError ? <ErrorState error={pageError} onReadRetry={() => cardQuery.refetch({ cancelRefetch: false })} retrying={cardQuery.isFetching} /> : null}
            events={statusHistory.length > 0 && <details className="pv-native entity-context-panel appointment-status-summary">
              <summary className="platforma-focus-ring">{t("appointments.statusHistory")}</summary>
              {statusHistory.slice(0, 3).map(event => <ActivityRow key={event.id} event={event} />)}
              <Button variant="ghost" onClick={() => void selectTab("history")}>{t("tasks.history")}</Button></details>}>
            {content}
          </VisitPage>
        </Suspense> : <article className="entity-reference-page appointment-reference-page" data-testid="appointment-reference-page">
        {!documentPage && <nav aria-label={t("common.back")}>
          <Link className="entity-back platforma-focus-ring" to={patientPath(returnPath)} state={location.state?.recordReturnState}>
            <ArrowLeft size={18} />{t(calendarReturn ? "calendar.card.backToSchedule" : "medical.page.toAppointments")}
          </Link>
        </nav>}
        <header className="entity-identity">
          {client && !documentPage && <span className="entity-avatar" aria-hidden><UserRound size={22} strokeWidth={1.7} /></span>}
          <div className={medical && !documentPage ? "entity-heading appointment-visit-identity" : "entity-heading"}>
            <h1>{title}</h1>
            {documentPage && <p className="text-sm text-platforma-subtle">{formatDateTime(appointment.start_at, business?.timezone, true, language)}</p>}
            {client && <Link className="entity-text-link appointment-patient-link" to={patientPath(`/app/clients/${client.id}`)}><FolderOpen size={16} aria-hidden />{t(medical ? "medical.page.patientCard" : "leads.openClient")}</Link>}
          </div>
          {!documentPage && <div className="entity-header-actions">
            {transitionItems.length ? <ActionMenu label={t("medical.page.status")} items={transitionItems}
              triggerClassName="appointment-status-trigger" triggerContent={<><span>{t(`status.${appointmentDisplayStatus(appointment)}`)}</span><ChevronDown size={16} /></>} /> : <StatusBadge status={appointmentDisplayStatus(appointment)} />}
            {canReschedule && <Button variant="secondary" disabled={clinicalDirty || panelDirty || panelPending} onClick={() => setRescheduleOpen(true)}><RotateCcw size={16} />{t("appointments.reschedule")}</Button>}
            <ActionMenu label={t("appointments.actions")} items={menuItems} />
            <div ref={setSaveSlot} className="appointment-save-slot" hidden={tab !== "visit"} />
          </div>}
        </header>
        {!documentPage && <Tabs value={tab === "history" || tab === "documents" ? tab : "visit"} onChange={next => void selectTab(next)} appearance="underline" idPrefix="appointment-page" className="entity-page-tabs" ariaLabel={title}
          options={[{ value: "visit", label: t(medical ? "medical.page.encounter" : "calendar.visit") }, ...(showDocuments ? [{ value: "documents", label: t("medical.documents.title") }] : []), { value: "history", label: t("tasks.history") }]} />}
        {pageError && <ErrorState error={pageError} onReadRetry={() => cardQuery.refetch({ cancelRefetch: false })} retrying={cardQuery.isFetching} />}
        <div className={medical && (tab === "history" || tab === "documents" || documentPage) ? undefined : "entity-page-columns"}>
          <aside className="appointment-context" hidden={medical && (tab === "history" || tab === "documents" || documentPage)}><div className="entity-context-panel">{deniedScope === scope && <p role="status" className="appointment-access-notice">{t("medical.page.accessDenied")}</p>}<AppointmentSection title={t("calendar.visit")}>
              <div ref={setWarningsSlot} />
              <div className="appointment-visit-meta">
                <MetaRow icon={<Stethoscope size={22} />} label={t("appointment.service")} value={appointment.service_name || t("common.service")} />
                <MetaRow icon={<UserRound size={22} />} label={t("appointment.resource")} value={appointment.resource_name || t("appointment.noResource")} />
                {medical && <MetaRow icon={<DoorOpen size={22} />} label={t("medical.page.room")} value={roomLabel} />}
                {medical && equipmentNames.length > 0 && <MetaRow icon={<Armchair size={22} />} label={t("medical.page.visitEquipment")} value={equipmentNames.join(", ")} />}
                <MetaRow
                  icon={<CalendarDays size={22} />}
                  label={t("medical.page.appointmentTime")}
                  value={formatDateTime(appointment.start_at, business?.timezone, true, language)}
                />
                {appointment.notes ? (
                  <p id="appointment-booking-note" className="rounded-control bg-surface-subtle p-3 leading-6">
                    {appointment.notes}
                  </p>
                ) : null}
              </div>
            </AppointmentSection>
            <div ref={setContextSlot} />
            </div>
            {appointment.status === "completed" && hasPermission(user, business?.id, "appointments", "create") && client && <Button variant="primary" onClick={() => navigate(`/app/appointments?create=1&client=${client.id}&service=${appointment.service || ""}&resource=${appointment.resource || ""}&branch=${appointment.branch || ""}`)}>{t("appointments.repeatBooking")}</Button>}
            {medical && tab === "visit" && appointment.status === "completed" && !appointment.is_archived &&
              <CompletedVisitFollowUp key={scope} businessId={appointment.business} appointmentId={appointment.id} userId={user?.id} />}
            <div ref={setCompletionSlot} className="appointment-clinical-actions" hidden={tab !== "visit"} />
            {medical && tab === "visit" && statusHistory.length > 0 && <details className="entity-context-panel appointment-status-summary">
              <summary className="platforma-focus-ring cursor-pointer font-semibold">{t("appointments.statusHistory")}</summary>
              <div className="mt-3 space-y-2">{statusHistory.slice(0, 3).map(event => <ActivityRow key={event.id} event={event} />)}</div>
              <Button variant="ghost" onClick={() => void selectTab("history")}>{t("tasks.history")}</Button>
            </details>}
          </aside>
          <div className="entity-page-main">
            {content}
            <section hidden={tab !== "history" || medical}>
              <AppointmentSection
              title={t("tasks.history")}
              className="lg:col-span-2"
            >
              <div className="space-y-2">
                {timeline.map((event) => (
                  <ActivityRow key={event.id} event={event} />
                ))}
                {cardQuery.data?.meta?.has_more.timeline ? <Link className="platforma-focus-ring text-brand-700" to={`/app/timeline?entity_type=Appointment&entity_id=${appointment.id}`}>{t("nav.timeline")}</Link> : null}
                {!timeline.length ? (
                  <p className="text-sm font-semibold text-platforma-subtle">
                    {t("tasks.noHistory")}
                  </p>
                ) : null}
              </div>
            </AppointmentSection>
</section>
          </div>
        </div>
      </article>}
            <Modal open={!dental && tab === "tasks"} title={t("nav.tasks")} onClose={() => void selectTab(returnTab)}><AppointmentSection title={t("nav.tasks")}>
              <div className="space-y-2">
                {tasks.map((task) => (
                  <TaskRow
                    key={task.id}
                    task={task}
                    onOpen={() => navigate(`/app/tasks/${task.id}`)}
                  />
                ))}
                {cardQuery.data?.meta?.has_more.tasks ? <Link className="platforma-focus-ring text-brand-700" to={`/app/tasks?tab=all&appointment_ids=${appointment.id}`}>{t("nav.tasks")}</Link> : null}
                {!tasks.length ? (
                  <p className="text-sm font-semibold text-platforma-subtle">
                    {t("taskWorkspace.empty")}
                  </p>
                ) : null}
              </div>
            </AppointmentSection>

</Modal>
            <Modal open={tab === "files"} title={t("crmCard.attachments")} onClose={() => void selectTab(returnTab)} closeOnBackdrop={false}>
              {tab === "files" && cardQuery.data && <EntityAttachmentsPanel data={cardQuery.data} entity={{ type: "appointment", id: appointment.id }} readOnly={!canUpdateAppointment || !!pageError} onDirtyChange={setPanelDirty} onPendingChange={setPanelPending} />}
            </Modal>
            <Modal open={tab === "notes"} title={t("crmCard.notes")} onClose={() => void selectTab(returnTab)} closeOnBackdrop={false}>
              {tab === "notes" && cardQuery.data && <EntityNotesPanel data={cardQuery.data} entity={{ type: "appointment", id: appointment.id }} readOnly={!canAddNote || !!pageError} onDirtyChange={setPanelDirty} onPendingChange={setPanelPending} locale={language} timeZone={business?.timezone || "UTC"} />}
            </Modal>
      </ClinicalPageSlots.Provider>

      <Modal open={editOpen} title={t("appointment.notes")} closeOnBackdrop={false}
        onClose={async () => { if (!panelPending && (!panelDirty || (await confirmCrm(t("medical.clinical.discard"))))) setEditOpen(false); }}>
        {editOpen && (canUpdateAppointment
          ? <AppointmentNotesEditor key={appointment.id} appointment={appointment} canEdit onDirtyChange={setPanelDirty} onPendingChange={setPanelPending} />
          : <p role="status">{t("voice.command.denied")}</p>)}
      </Modal>
      <Modal
        title={t("appointments.rescheduleTitle")}
        open={rescheduleOpen}
        onClose={closeReschedule}
      >
        {!canReschedule ? <p role="status">{t("voice.command.denied")}</p> : <AppointmentRescheduleForm
          appointment={appointment}
          businessId={appointment.business}
          resources={resources.data || []}
          onCancel={closeReschedule}
          onDirtyChange={setRescheduleDirty}
          onSubmit={(payload) => rescheduleMutation.mutateAsync(payload)}
          isSubmitting={rescheduleMutation.isPending}
          timeZone={business?.timezone || "Asia/Almaty"}
          requestedDate={requestedForm === "reschedule" && /^\d{4}-\d{2}-\d{2}$/.test(requestedDate) ? requestedDate : undefined}
          requestedTime={requestedForm === "reschedule" && /^(?:[01]\d|2[0-3]):[0-5]\d$/.test(requestedTime) ? requestedTime : undefined}
        />}
      </Modal>
      {taskOpen ? <TaskEditor business={appointment.business} zone={business?.timezone || "UTC"} initialClient={client?.id} initialAppointment={appointment.id} onClose={() => setTaskOpen(false)} onSaved={async () => { setTaskOpen(false); await invalidateAppointment(); }} /> : null}
    </>
  );
}

function getAppointmentActionLabel(
  status: Appointment["status"],
  t: (key: string) => string,
) {
  if (status === "confirmed") return t("appointment.actionConfirm");
  if (status === "completed") return t("appointment.actionComplete");
  if (status === "cancelled") return t("appointment.actionCancel");
  if (status === "no_show") return t("appointment.actionNoShow");
  return t(`status.${status}`);
}

function AppointmentSection({
  title,
  className,
  children,
}: {
  title: string;
  className?: string;
  children: ReactNode;
}) {
  return (
    <section className={className}>
      <h2 className="mb-3 text-sm font-semibold text-platforma-text">{title}</h2>
      <div className="rounded-card border border-platforma-border bg-platforma-card p-4 shadow-platforma-card">
        {children}
      </div>
    </section>
  );
}

function MetaRow({ label, value, icon }: { label: string; value: ReactNode; icon?: ReactNode }) {
  return (
    <div className="appointment-meta-row">
      {icon && <span aria-hidden="true">{icon}</span>}
      <span>{label}</span>
      <span className="text-right text-platforma-text">{value}</span>
    </div>
  );
}

function TaskRow({ task, onOpen }: { task: Task; onOpen: () => void }) {
  const { t, language } = useI18n();
  return (
    <button
      type="button"
      className="w-full rounded-card border border-platforma-border bg-surface-subtle p-3 text-left transition hover:border-brand-200 hover:bg-brand-50"
      onClick={onOpen}
    >
      <div className="flex items-start justify-between gap-3">
        <div className="min-w-0">
          <p className="truncate text-sm font-semibold text-platforma-text">
            {task.title}
          </p>
          <p className="mt-1 text-xs font-semibold text-platforma-muted">
            {task.due_at ? formatDateTime(task.due_at, undefined, false, language) : t("tasks.groupNoDue")}
          </p>
        </div>
        <StatusBadge status={task.status} />
      </div>
    </button>
  );
}

function ActivityRow({ event }: { event: ActivityEvent }) {
  const { t, language } = useI18n();
  const label = statusActivityLabels.get(event.event_type);
  const previousTime = event.metadata?.previous_start_at;
  const currentTime = event.metadata?.start_at;
  return (
    <div className="flex gap-3 rounded-card bg-surface-subtle p-3">
      <span className="grid h-8 w-8 shrink-0 place-items-center rounded-control bg-platforma-card text-brand-600">
        <CalendarClock size={16} />
      </span>
      <div className="min-w-0">
        <p className="text-sm font-semibold text-platforma-text">
          {label ? t(label) : formatTimelineEventText(event, t)}
        </p>
        {typeof previousTime === "string" && typeof currentTime === "string" ? <p className="mt-1 text-sm text-platforma-subtle">{formatDateTime(previousTime, undefined, false, language)} → {formatDateTime(currentTime, undefined, false, language)}</p> : null}
        {typeof event.metadata?.reason === "string" && event.metadata.reason ? <p className="mt-1 whitespace-pre-wrap break-words text-sm text-platforma-subtle">{t("crmCard.timelineFieldReason")}: {event.metadata.reason}</p> : null}
        <p className="mt-1 text-xs font-semibold text-platforma-muted">
          {formatDateTime(event.created_at, undefined, false, language)}{event.actor_name ? ` · ${event.actor_name}` : ""}
        </p>
      </div>
    </div>
  );
}
