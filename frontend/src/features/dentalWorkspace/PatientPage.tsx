import { PatientScope } from "./PatientScope";
import { useQuery } from "@tanstack/react-query";
import { ArrowLeft, CalendarDays, CalendarPlus, ContactRound, History, ListChecks, NotebookTabs, ShieldAlert, ShieldCheck, Stethoscope, UserRoundPen } from "lucide-react";
import { lazy, Suspense, useEffect, useState, type ReactNode } from "react";
import { useLocation, useNavigate } from "react-router";
import { normalizeAppError } from "../../api/appError";
import { medicalClinicalApi, type ClinicalReadScope } from "../../api/medicalClinical";
import { medicalPatientsApi } from "../../api/medicalPatients";
import { ErrorState, LoadingState } from "../../components/ui/StateViews";
import { useI18n } from "../../lib/i18n";
import type { Appointment, Client, CrmCardPayload } from "../../types";
import { hasClinicalAppointmentEntry } from "../calendar/appointmentDisplayStatus";
import { TimelineList } from "../clients/components/ClientWorkspaceSections";
import type { useClientMedicalSummary } from "../clients/hooks/useClientMedicalSummary";
import { Block, Button, Empty, LinkBtn, MenuBox, Sheet, Tabs, Tagline, useEditorViewport, type MenuAction, type TabOption } from "./elements";
import { patientOrigin, patientURL, useVisitLabels, visitURL, type usePatientSelection } from "./visitContext";
import { PatientVisitsPage } from "./PatientVisitsPage";
import { PatientOverview } from "./PatientOverview";

import type { TaskTarget } from "./RelatedTasks";

const RelatedTasks = lazy(() => import("./RelatedTasks"));

export type PatientPageProps = {
  client: Client; card: CrmCardPayload; zone: string; userId: number;
  selected: ReturnType<typeof usePatientSelection>; next?: Appointment; recent: Appointment[];
  summary: ReturnType<typeof useClientMedicalSummary>; enabledSummary: boolean; clinicalScope?: ClinicalReadScope;
  actions: MenuAction[]; create?: () => void; edit?: () => void; book?: (item: Appointment, initial?: "payment" | "materials" | "plan" | "team" | "documents") => void;
  onBusy: (busy: boolean) => void;
  canViewTasks: boolean; taskCount?: number; canAddTask: boolean; canProfile: boolean; reviewsOnly?: boolean;
  failed: { upcoming: boolean; recent: boolean; tasks: boolean };
  tabs: TabOption[]; tab: string; returnTo: string; children: ReactNode; supplemental?: ReactNode;
};

export function PatientPage(props: PatientPageProps) {
  useEditorViewport();
  const { client, tab, selected, zone, userId, tabs, canProfile, actions, card, create, edit, book } = props;
  const { visit, fromVisit, invalid, pending, query } = selected;
  const { t } = useI18n();
  const navigate = useNavigate();
  const location = useLocation();
  const { label, birth } = useVisitLabels(zone);
  const [target, setTarget] = useState<TaskTarget>();
  const [activity, setActivity] = useState(false);
  const [profileActions, setProfileActions] = useState<HTMLDivElement | null>(null);
  const summary = props.enabledSummary && !props.summary.error ? props.summary.data : undefined;
  const overview = summary?.overview;
  const showVisits = tabs.some(entry => entry.value === "visits");
  const hasMedical = tabs.some(entry => entry.value === "medical");
  const branch = visit?.branch;
  // The reception projection requires its own explicit authorization, independent of chart access.
  const reception = useQuery({
    queryKey: ["patient-page-identity", client.business, client.id, userId, branch, tab === "administration"],
    enabled: canProfile && !!branch && !hasMedical && !pending && !invalid && !props.summary.isFetching,
    retry: false, gcTime: 0,
    queryFn: async ({ signal }) => {
      const scope = { business_id: client.business, branch_id: branch! };
      const access = await medicalPatientsApi.access(scope, signal);
      if (!access.actions.view) return null;
      const patient = await medicalPatientsApi.byClient(client.id, scope, signal);
      return patient.client_id === client.id && patient.business_id === client.business
        ? { identity_status: patient.identity_status, date_of_birth: patient.demographics.date_of_birth } : null;
    },
  });
  const identity = overview ?? (!hasMedical && canProfile && !reception.error ? reception.data : undefined);
  const verified = identity?.identity_status === "verified";
  const inProgress = visit?.visit_status === "in_progress";
  const startable = visit && hasMedical && (inProgress
    ? props.clinicalScope?.appointment_id === visit.id
    : hasClinicalAppointmentEntry(visit) && !overview?.active_record);
  const preparation = useQuery({
    queryKey: ["patient-page-readiness", client.business, client.id, userId, visit?.id, visit?.updated_at],
    enabled: !!startable, retry: false, gcTime: 0,
    queryFn: ({ signal }) => medicalClinicalApi.appointmentContext({ business_id: client.business, appointment_id: visit!.id }, signal),
  });
  const context = startable && !preparation.error && preparation.data?.patient.client_id === client.id &&
    preparation.data.appointment.id === visit.id && preparation.data.appointment.branch_id === branch ? preparation.data : undefined;
  const number = overview?.active_record?.number ?? context?.active_record?.number;
  const reserve = context?.reserved_number;
  const keys = new URLSearchParams(location.search);
  const more = keys.get("panel");
  useEffect(() => { setActivity(false); setTarget(undefined); }, [location.key, userId, client.id, client.business]);
  function go(section: string, extra?: Record<string, string | number>) {
    const target = patientURL(client.id, section, visit, fromVisit, extra);
    if (target !== location.pathname + location.search) navigate(target, { state: location.state });
  }
  function openVisit(item: Pick<Appointment, "id" | "client" | "branch">) {
    const origin = patientOrigin(client.id, location.search, tab, item);
    const target = visitURL(item, tab);
    navigate(target, { state: {
      recordReturnTo: origin, patientReturnScroll: window.scrollY, patientReturnFocus: item.id,
      clientReturnTo: props.returnTo, clientListReturnKey: location.state?.clientListReturnKey,
    } });
  }
  const newTask = props.canAddTask ? () => setTarget("create") : undefined;
  const allTasks = props.canViewTasks ? () => setTarget("all") : undefined;
  const back = () => navigate(props.returnTo, { state: { clientListReturnKey: location.state?.clientListReturnKey } });
  const resume = inProgress && !!context?.actions.save_draft;
  const primary = visit && !pending
    ? <Button kind="primary" icon={resume ? Stethoscope : CalendarDays} onClick={() => openVisit(visit)}>
        {t(fromVisit ? "dental.page.toVisit" : resume ? "dental.page.continue"
          : visit.status === "completed" && hasMedical ? "dental.page.openExam"
          : ["no_show", "cancelled"].includes(visit.status) ? "dental.page.toBooking" : "dental.page.openVisit")}
        {(fromVisit || !resume) && <span>{label(visit)}</span>}
      </Button>
    : create && !props.failed.upcoming ? <Button kind="primary" icon={CalendarPlus} onClick={create}>{t("dental.page.book")}</Button>
    : showVisits && tab !== "visits" ? <Button kind="primary" icon={CalendarDays} onClick={() => go("visits")}>{t("dental.page.allVisits")}</Button> : null;
  if (pending) return <LoadingState scope="page" />;
  if (invalid) {
    const failure = normalizeAppError(query.error);
    return <article className="pv-ui"><div className="pv-work">
      <LinkBtn icon={ArrowLeft} onClick={back}>{t("dental.page.toPeople")}</LinkBtn>
      {query.error && ![401, 403, 404].includes(failure.status ?? 0) ?
        <div className="pv-native"><ErrorState error={query.error} onReadRetry={() => query.refetch()} retrying={query.isFetching} /></div> :
        <Block><Empty icon={CalendarDays} title={t("dental.page.missingVisit")}>
          <Button onClick={() => navigate(patientURL(client.id, showVisits ? "visits" : "overview"), { replace: true })}>
            {t(showVisits ? "dental.page.allVisits" : "dental.page.overview")}
          </Button>
        </Empty></Block>}
    </div></article>;
  }
  return <article className="pv-ui" data-testid="client-reference-page">
    <div className="pv-work" data-patient-workspace="">
      <div className="crumb"><LinkBtn icon={ArrowLeft} onClick={() => visit && fromVisit ? openVisit(visit) : back()}>
        {visit && fromVisit ? t("dental.page.toVisit") + " № " + visit.id : t("dental.page.toPeople")}
      </LinkBtn></div>
      <div className="entity">
        <div className="person-head">
          <span className="portrait big" aria-hidden>{client.full_name.trim().split(/\s+/).slice(0, 2).map(name => name[0]).join("").toUpperCase()}</span>
          <div className="grow"><div className="heading">
            <h1 id="main-title" tabIndex={-1}>{client.full_name}</h1>
            {canProfile && identity && <button type="button" className={"verified " + (verified ? "" : "pending")}
              title={t("dental.page.identity")} onClick={() => go("administration")}>
              {verified ? <ShieldCheck size={15} aria-hidden /> : <ShieldAlert size={15} aria-hidden />}{t(verified ? "dental.page.verified" : "dental.page.verify")}
            </button>}
          </div>
          <Tagline items={[birth(identity?.date_of_birth), number ? t("dental.page.medical") + " " + number
            : reserve ? t("dental.page.reservation") + " " + reserve : null, "CRM № " + client.id]} /></div>
        </div>
        <div className="actions-ui patient-acts">
          {canProfile && tab !== "administration" && <Button icon={ContactRound} className="desktop-act" onClick={() => go("administration")}>{t("dental.page.profile")}</Button>}
          {tab === "administration" && <div ref={setProfileActions} className="profile-actions" />}
          {primary}
          <MenuBox title={t("dental.page.patientActions")} kind="outline-icon" items={[
            create && !!visit && { icon: CalendarPlus, label: t("dental.page.book"), onSelect: create },
            props.reviewsOnly && tab !== "administration" && { icon: ContactRound, label: t("medical.correction.title"), onSelect: () => go("administration") },
            canProfile && tab !== "administration" && { icon: ContactRound, label: t("dental.page.profileIdentity"), onSelect: () => go("administration") },
            edit && { icon: UserRoundPen, label: t("dental.page.contactNote"), onSelect: edit },
            visit && book && { icon: NotebookTabs, label: t("dental.page.recordWindow", { id: visit.id }), onSelect: () => book(visit) },
            allTasks && { icon: ListChecks, label: t("dental.page.patientTasks"), onSelect: allTasks },
            { icon: History, label: t("dental.page.activity"), onSelect: () => setActivity(true) },
            ...actions,
          ]} />
        </div>
      </div>
      <Tabs prefix="client-page" list={tabs.map(item => item.value === "administration" && props.reviewsOnly ? item : ({ ...item, label: t(`dental.page.${({
        files: "documents", payments: "payment", administration: "profile",
      } as Record<string, string>)[item.value] ?? item.value}`) }))} active={tab} title={t("dental.page.patientSections")} choose={go} />
      <div className="work-content" id={"client-page-panel-" + tab}>
        {tab === "overview" ? <PatientOverview {...props} go={go} openVisit={openVisit} showVisits={showVisits}
          addTask={newTask} allTasks={allTasks} inspectTask={setTarget} onActivity={() => setActivity(true)}
          identity={identity?.identity_status} canRead={hasMedical} /> : tab === "visits" && showVisits ?
          <PatientVisitsPage {...props} canRead={hasMedical} go={go} openVisit={openVisit} /> :
          <PatientScope.Provider value={{ ...props, go, openVisit, profileActions, cardNumber: number, reservation: reserve }}>
            {props.children}</PatientScope.Provider>}
      </div>
      {(target || (more === "tasks" && props.canViewTasks)) && <Suspense fallback={<LoadingState />}>
        <RelatedTasks key={client.id} business={client.business} client={client.id} zone={zone}
          title={client.full_name} initial={target ?? "all"}
          close={() => more === "tasks" ? go(tab) : setTarget(undefined)} />
      </Suspense>}
      {(activity || more === "activity") && <Sheet title={t("dental.page.activity")} desc={client.full_name}
        onClose={() => more ? go(tab) : setActivity(false)}>
        <div className="pv-native"><TimelineList cardTimeline={card.timeline} showEventType={false} /></div>
      </Sheet>}
    </div>
  </article>;
}
