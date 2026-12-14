import { useQueryClient } from "@tanstack/react-query";
import { ArrowLeft, ArrowUpRight, CalendarClock, CalendarDays, CalendarPlus, CalendarRange, ClipboardList, ContactRound, FilePenLine, History, ListChecks, MapPin, NotebookPen, Package, Stethoscope, UsersRound, Wallet } from "lucide-react";
import { lazy, Suspense, useState, type ContextType, type ReactNode, type RefCallback } from "react";
import { useLocation, useNavigate } from "react-router";
import type { AppointmentClinicalContext } from "../../api/medicalClinical";
import { BookingInitialTab } from "../../components/forms/BookingControls";
import type { ActionMenuItem } from "../../components/ui/ActionMenu";
import { LoadingState } from "../../components/ui/StateViews";
import { useActiveBusiness } from "../../hooks/useBusiness";
import { refreshAppointmentQueries } from "../../lib/appointmentCache";
import { useI18n } from "../../lib/i18n";
import { canViewVisitPlans, hasPermission } from "../../lib/permissions";
import type { Appointment, Client } from "../../types";
import type { CalendarVisit } from "../calendar/components/CalendarAppointmentDialog";
import { useAuth } from "../auth/AuthProvider";
import { CompletedVisitFollowUp } from "../medical/CompletedVisitFollowUp";
import { Banner, Block, Button, Head, LinkBtn, MenuBox, Row, Status, Tabs, Tagline, useEditorViewport, useWidth, type MenuAction } from "./elements";
import { patientURL, useVisitLabels } from "./visitContext";
import { VisitPayment } from "./VisitPayment";
import { VisitScope } from "./VisitScope";

const RelatedTasks = lazy(() => import("./RelatedTasks"));
const Booking = lazy(() => import("../calendar/components/CalendarAppointmentDialog").then(m => ({ default: m.CalendarAppointmentDialog })));
type Slot = RefCallback<HTMLDivElement>;
type Props = {
  title: string; visit: Appointment; client: Client | null; select: (key: string) => void; tab: string;
  menu: ActionMenuItem[]; transitions: ActionMenuItem[]; blocked: boolean;
  editNote?: () => void; reschedule?: () => void; to: string; backLabel: string;
  room: string; equipment: string[]; showDocuments: boolean; activeMedical: boolean;
  taskCount?: number; accessLost: boolean; retryAccess: () => void; warning?: ReactNode; events: ReactNode;
  save: Slot; completion: Slot; context: Slot; warnings: Slot; children: ReactNode;
};
type BookingTab = ContextType<typeof BookingInitialTab>;

export default function VisitPage(props: Props) {
  const { visit, menu, blocked, title, select, children } = props;
  const { user } = useAuth();
  const { business } = useActiveBusiness();
  const { t } = useI18n();
  const navigate = useNavigate();
  const location = useLocation();
  useEditorViewport();
  const width = useWidth();
  const cache = useQueryClient();
  const d = (key: string) => t(`dental.page.${key}`);
  const [followUp, setFollowUp] = useState<CalendarVisit | null>(null);
  const [requested, setRequested] = useState<BookingTab>(null);
  const [context, prepare] = useState<AppointmentClinicalContext | null>(null);
  const [finishedCard, completedChart] = useState<{ visit: number; business: number; number: string } | null>(null);
  const [revision, changeRevision] = useState<number | null>(null);
  const [draftEdited, setDraftEdited] = useState(false);
  const sameScope = context && props.activeMedical && context.business_id === visit.business && context.appointment.id === visit.id
    && (!visit.client || context.patient.client_id === visit.client) && context.appointment.branch_id === visit.branch;
  const chart = sameScope ? context.active_record : null;
  const rev = sameScope && context.encounter?.state === "draft" && context.actions.save_draft ? revision ?? context.encounter.revision : null;
  const zone = business?.timezone || "UTC";
  const { date, interval, reason } = useVisitLabels(zone);
  const tab = props.tab === "documents" || props.tab === "history" ? props.tab : "visit";
  const canBook = !!business && business.id === visit.business && hasPermission(user, visit.business, "appointments");
  const accessible = !!visit.client && hasPermission(user, visit.business, "clients");
  const showProfile = accessible && !!user?.capabilities?.[String(visit.business)]?.medical_workspace?.patient_data;
  const canTasks = hasPermission(user, visit.business, "tasks");
  const valid = !visit.is_archived && visit.status !== "cancelled" && visit.status !== "no_show";
  const documentStart = tab === "documents" && sameScope && valid && !!chart && !context.encounter &&
    context.actions.open_encounter && hasPermission(user, visit.business, "medical_documents");
  const payable = valid && accessible && canBook && hasPermission(user, visit.business, "payments");
  const team = canBook && props.activeMedical;
  const materials = canBook && valid && visit.branch && hasPermission(user, visit.business, "clinic_services");
  const completed = visit.status === "completed";
  const bookingPrimary = tab === "visit" && canBook && !completed && (!valid || (!props.activeMedical && !showProfile));
  const cardLabel = chart?.number || (sameScope ? d("noCard") : completed && props.activeMedical && !props.accessLost &&
    finishedCard?.business === visit.business && finishedCard.visit === visit.id ? finishedCard.number : undefined);
  const repeatItem = menu.find(item => item.key === "repeat");
  const source = props.client;
  const repeat = canBook && accessible && source && source.id === visit.client && source.business === visit.business
    && repeatItem && !props.accessLost && hasPermission(user, visit.business, "appointments", "create")
    ? () => {
      if (!blocked && !repeatItem.disabled) setFollowUp({
        prefill: { client: source.id, service: visit.service, branch: visit.branch, resource: visit.resource },
        client: source, fixedClient: true,
      });
    } : undefined;
  const open = (initial: BookingTab) => { if (canBook && !blocked) setRequested(initial); };
  const patient = accessible ? (section: string, extra?: Record<string, string | number>) => {
    navigate(patientURL(visit.client!, section, visit, true, extra), {
      state: { ...location.state, patientFromVisit: location.pathname + location.search },
    });
  } : undefined;
  const via = new URLSearchParams(location.search).get("via") || "";
  const backKeys: Record<string, string> = {
    visits: "toVisits", overview: "toOverview", files: "toDocuments", medical: "toChart", payments: "toPayment", administration: "toProfile",
  };
  const returning = patient && Object.prototype.hasOwnProperty.call(backKeys, via);
  const destination = returning && !props.to.startsWith("/app/patients/" + visit.client) ? patientURL(visit.client!, via, visit) : props.to;
  const back = () => navigate(destination, { state: returning ? {
    patientReturnScroll: location.state?.patientReturnScroll, patientReturnFocus: location.state?.patientReturnFocus,
    clientReturnTo: location.state?.clientReturnTo, clientListReturnKey: location.state?.clientListReturnKey,
  } : location.state?.recordReturnState });
  const details = [
    [d("type"), visit.booking_first_visit == null ? d("notKnown") : d(visit.booking_first_visit ? "initial" : "follow")],
    [t("appointment.service"), visit.service_name || d("serviceNeeded")],
    [d("doctor"), visit.resource_name || t("appointment.noResource")],
    [t("medical.page.room"), props.room],
    [d("assistant"), visit.booking_assistant_name],
    [d("branch"), visit.branch_name],
  ];
  const actions: MenuAction[] = [];
  if (canBook) actions.push({ icon: CalendarClock, label: t("dental.page.recordWindow", { id: visit.id }), onSelect: () => open("visit"), disabled: blocked });
  if (props.reschedule) actions.push({ icon: CalendarRange, label: t("appointments.reschedule"), onSelect: props.reschedule, disabled: blocked });
  if (payable) actions.push({ icon: Wallet, label: d("visitOperation"), onSelect: () => open("payment"), disabled: blocked });
  if (canBook && accessible && canViewVisitPlans(user, visit.business)) {
    actions.push({ icon: ClipboardList, label: t("plans.plan"), onSelect: () => open("plan"), disabled: blocked });
  }
  if (materials) actions.push({ icon: Package, label: t("stock.materials"), onSelect: () => open("materials"), disabled: blocked });
  if (team) actions.push({ icon: UsersRound, label: t("calendar.card.team"), onSelect: () => open("team"), disabled: blocked });
  if (showProfile) actions.push({ icon: ContactRound, label: d("personal"), onSelect: () => patient?.("administration") });
  if (props.editNote) actions.push({ icon: FilePenLine, label: t("appointment.notes"), onSelect: props.editNote, disabled: blocked });
  for (const a of [...menu, ...props.transitions]) {
    if (a.key === "repeat") {
      if (repeat) actions.push({ label: a.label, icon: a.icon, onSelect: repeat, disabled: blocked || a.disabled });
      continue;
    }
    if (a.key === "tasks" && !canTasks) continue;
    actions.push({ label: a.label, icon: a.icon, onSelect: () => a.onSelect(), disabled: a.disabled });
  }
  actions.push({ icon: History, label: d("statusHistory"), onSelect: () => select("history") });
  const scope = { visit, zone, select, showDocuments: props.showDocuments, profile: patient,
    templates: canBook && props.showDocuments ? () => open("documents") : undefined, busy: blocked,
    canProfile: showProfile, canChart: accessible && props.activeMedical, prepare, completedChart, edited: setDraftEdited, revision: changeRevision };
  const branchDetail = [visit.booking_first_visit == null ? "" : d(visit.booking_first_visit ? "initial" : "follow"), props.room, "№ " + visit.id].filter(Boolean).join(" / ");
  return <VisitScope.Provider value={scope}>
    <article className="pv-ui" data-testid="appointment-reference-page">
      <div className="pv-work" data-visit-workspace="">
        <div className="crumb">
          <LinkBtn icon={ArrowLeft} onClick={back}>{returning ? d(backKeys[via]) : props.backLabel}</LinkBtn>
          <span className="crumb-id">{t("dental.page.record", { id: visit.id })}</span>
        </div>
        <div className="entity">
          <div className="person-head">
            <div className="grow"><div className="heading">
              <h1 id="main-title" tabIndex={-1}>{patient ? <button className="inline-arrow" type="button"
                aria-label={d("openPatient") + ", " + title} title={d("openPatient")} onClick={() => patient("overview")}>
                {title}<ArrowUpRight size={18} aria-hidden /></button> : title}</h1>
              <Status visit={visit} />
            </div>
            <Tagline items={[<><CalendarDays size={15} aria-hidden />{date(visit.start_at, true, true)}, {interval(visit)}</>,
              visit.resource_name && <><Stethoscope size={15} aria-hidden />{visit.resource_name}</>,
              visit.branch_name && <><MapPin size={15} aria-hidden />{visit.branch_name}</>]} /></div>
          </div>
          <div className="actions-ui visit-acts">
            <div ref={props.save} className="pv-slot" hidden={tab !== "visit"} />
            {props.reschedule && !completed && visit.visit_status !== "in_progress" &&
              <Button icon={CalendarRange} className="desktop-act" disabled={blocked} onClick={props.reschedule}>{d("move")}</Button>}
            {completed && payable && <Button icon={Wallet} onClick={() => open("payment")} disabled={blocked}>{d("pay")}</Button>}
            <div ref={props.completion} className="pv-slot" hidden={tab !== "visit" && !documentStart} />
            {completed && repeat && <Button icon={CalendarPlus} kind="primary" onClick={repeat} disabled={blocked || repeatItem?.disabled}>{d("bookAgain")}</Button>}
            {tab !== "visit" && !completed && !documentStart && <Button icon={Stethoscope} kind="primary" onClick={() => select("visit")}>{d("toVisit")}</Button>}
            {bookingPrimary &&
              <Button kind="primary" icon={CalendarClock} onClick={() => open("visit")} disabled={blocked}>{d("bookWindow")}</Button>}
            <MenuBox title={d("visitActions")} kind="outline-icon" items={actions} />
          </div>
        </div>
        <div className="tabs-actions">
          <Tabs prefix="appointment-page" title={d("visitSections")} active={tab} choose={select} list={[
            { value: "visit", label: d("visit") },
            ...(props.showDocuments ? [{ value: "documents", label: d("documents") }] : []),
            { value: "history", label: d("history") },
          ]} />
          <div className="mini-links">
            {rev !== null && <small className={draftEdited ? "warn-text" : ""}>{draftEdited ? d("draftEdited") : t("dental.page.rev", { rev })}</small>}
            {canBook && !bookingPrimary && <LinkBtn className="desk-only" icon={CalendarClock} onClick={() => open("visit")} disabled={blocked}>{d("bookWindow")}</LinkBtn>}
          </div>
        </div>
        {props.warning && <div className="pv-native">{props.warning}</div>}
        {props.accessLost && <Banner title={t("medical.page.accessDenied")} kind="warn">
          <LinkBtn onClick={props.retryAccess}>{t("common.retry")}</LinkBtn>
        </Banner>}
        <div className="work-content">
          {tab === "visit" ? <div className="split visit-grid">
            <div className="stack visit-main">
              {width < 920 && <div className="brief-mobile"><strong>{reason(visit)}</strong><small>{branchDetail}</small></div>}
              <div ref={props.warnings} className="pv-slot" />
              {!valid && <Block><Head title={visit.is_archived ? t("status.archived") : d(visit.status === "no_show" ? "notAttended" : "cancelled")} />
                <LinkBtn icon={History} onClick={() => select("history")}>{d("statusHistory")}</LinkBtn></Block>}
              {children}
            </div>
            <div className="stack visit-aside">
              <Block className="info-visit">
                <Head title={d("visitSummary")}><span className="date-label">{interval(visit)}</span></Head>
                <div className="purpose"><small>{d("purpose")}</small><strong>{reason(visit)}</strong></div>
                <dl className="pairs">{details.map(([label, value]) => value && <div key={label}><dt>{label}</dt><dd>{value}</dd></div>)}</dl>
                {visit.notes && <p className="visit-note" id="appointment-booking-note"><NotebookPen size={16} aria-hidden />{visit.notes}</p>}
                {showProfile && <Row label={d("patientData")} icon={ContactRound} detail={cardLabel} onClick={() => patient?.("administration")} />}
              </Block>
              {payable && <VisitPayment visit={visit} open={() => open("payment")} />}
              {(materials || team || canTasks) && <Block className="extras">
                <Head title={d("operation")} />
                {materials && <Row icon={Package} label={t("stock.materials")} onClick={() => open("materials")} />}
                {team && <Row icon={UsersRound} label={t("calendar.card.team")} detail={visit.booking_assistant_name || d("noAssistant")} onClick={() => open("team")} />}
                {canTasks && <Row icon={ListChecks} label={t("nav.tasks")} detail={props.taskCount !== undefined && t("dental.page.taskCount", { count: props.taskCount })} onClick={() => select("tasks")} />}
              </Block>}
              {props.equipment.length > 0 && <Block><Head title={t("medical.page.visitEquipment")} />{props.equipment.join(", ")}</Block>}
              <div ref={props.context} className="pv-native" />
              {props.events}
              {completed && valid && <div className="pv-native"><CompletedVisitFollowUp businessId={visit.business} appointmentId={visit.id} userId={user?.id} /></div>}
            </div>
          </div> : children}
        </div>
        {props.tab === "tasks" && canTasks && <Suspense fallback={<LoadingState />}>
          <RelatedTasks business={visit.business} client={accessible ? visit.client ?? undefined : undefined}
            appointment={visit.id} title={title} zone={zone} initial="all" close={() => select("visit")} />
        </Suspense>}
      </div>
    </article>
    {followUp && repeat && business && <Suspense fallback={<LoadingState />}>
      <Booking visit={followUp} business={business} close={() => setFollowUp(null)}
        recordReturnTo={location.pathname + location.search} onSaved={appointment => {
          setFollowUp({ appointment });
          void refreshAppointmentQueries(cache);
        }} />
    </Suspense>}
    {requested && business && canBook && <BookingInitialTab.Provider value={requested}>
      <Suspense fallback={<LoadingState />}>
        <Booking visit={{ appointment: visit }} business={business} close={() => setRequested(null)}
          recordReturnTo={location.pathname + location.search} onSaved={() => { void refreshAppointmentQueries(cache); }} />
      </Suspense>
    </BookingInitialTab.Provider>}
  </VisitScope.Provider>;
}
