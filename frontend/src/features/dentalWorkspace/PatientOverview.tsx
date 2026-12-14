import { useQuery } from "@tanstack/react-query";
import { CalendarClock, CalendarDays, CalendarPlus, ChevronRight, ShieldAlert } from "lucide-react";
import { branchesApi } from "../../api/branches";
import { medicalClinicalApi } from "../../api/medicalClinical";
import { formatTimelineEventText } from "../../components/crm/drawers/timelineHelpers";
import { ErrorState } from "../../components/ui/StateViews";
import { useI18n } from "../../lib/i18n";
import type { Appointment } from "../../types";
import { dentalVisitRefreshInterval, hasClinicalAppointmentEntry } from "../calendar/appointmentDisplayStatus";
import { DentalChart } from "./DentalChart";
import { Banner, Block, Button, Empty, Head, LinkBtn, Status, Tagline } from "./elements";
import { Allergy, Balance, Contacts, Tasks, VisitRows } from "./patientDetails";
import type { PatientPageProps } from "./PatientPage";
import { usePlanLinks } from "./usePlanLinks";
import { useVisitLabels } from "./visitContext";

type Props = PatientPageProps & {
  go: (section: string, extra?: Record<string, string | number>) => void;
  openVisit: (item: Pick<Appointment, "id" | "client" | "branch">) => void; showVisits: boolean; canRead: boolean;
  inspectTask: (id: number) => void; allTasks?: () => void; addTask?: () => void; onActivity: () => void; identity?: string;
};

function CurrentVisit({ zone, selected, next, identity, summary, enabledSummary, userId, client, go, openVisit, canProfile, book, create, failed }: Props) {
  const { t } = useI18n();
  const { day, today, date, reason, interval, visitType } = useVisitLabels(zone);
  const visit = selected.visit;
  const check = !!(visit && visit.visit_status !== "in_progress" && hasClinicalAppointmentEntry(visit));
  const preparation = useQuery({
    queryKey: ["appointment-patient-preparation", client.business, visit?.id, visit?.updated_at, userId],
    enabled: canProfile && check, retry: false, refetchInterval: dentalVisitRefreshInterval,
    queryFn: ({ signal }) => medicalClinicalApi.appointmentPreparation({ business_id: client.business, appointment_id: visit!.id }, signal),
  });
  const catalog = useQuery({
    queryKey: ["branch-catalog", visit?.branch, client.business, userId],
    queryFn: () => branchesApi.catalog(visit!.branch!),
    enabled: !!(visit?.branch && visit.reserved_resources?.length && !visit.primary_room), retry: false,
  });
  if (!visit) return <Block><Empty icon={CalendarDays} title={t(failed.upcoming ? "dental.page.unavailable" : "dental.page.noVisit")}
    desc={!failed.upcoming && create && t("dental.page.noVisitHint")}>
    {create && <Button onClick={create} icon={CalendarPlus}>{t("dental.page.chooseTime")}</Button>}
  </Empty></Block>;
  const rooms = visit.reserved_resources?.filter(item => item.resource === visit.primary_room || (!catalog.error &&
    catalog.data?.physical_resources?.some(resource => resource.id === item.resource && resource.resource_type === "room")));
  const readiness = canProfile && !preparation.error && check ? preparation.data : null;
  const needsIdentity = readiness ? readiness.state !== "identity_ready" : identity === "unverified";
  const needsCard = enabledSummary && !summary.error && summary.data?.overview.active_record === null;
  return <Block className="current-visit">
    <div className="spread visit-brow"><div className="flex"><h2>
      {day(visit.start_at) === today ? t("dental.page.today") + ", " + date(visit.start_at, false, true) : date(visit.start_at, true, true)}
    </h2><Status visit={visit} /></div>
      <span className="refnum">{t("dental.page.record", { id: visit.id })}</span>
    </div>
    <div className="visit-line">
      <div className="visit-time"><b>{interval(visit)}</b><small>{visitType(visit)}</small></div>
      <div className="current-who grow"><strong>{reason(visit)}</strong>
        <Tagline items={[visit.resource_name, visit.branch_name, rooms?.map(item => item.resource_name).join(", ")]} />
      </div>
      {book && <Button className="see-book" icon={CalendarClock} onClick={() => book(visit)}>{t("dental.page.toBooking")}</Button>}
    </div>
    {check && (needsIdentity || needsCard) && <Banner kind="warn" title={t(needsIdentity ?
      readiness?.state === "profile_required" ? "medical.preparation.profileNeeded" : "dental.page.noIdentity" : "dental.page.noCard")}
      desc={t(needsIdentity ? "dental.page.openProfile" : "dental.page.cardHint")} icon={ShieldAlert}>
      {needsIdentity && readiness?.can_prepare && canProfile && <LinkBtn onClick={() => go("administration")}>{t("dental.page.toProfile")}</LinkBtn>}
    </Banner>}
    {next && next.id !== visit.id && <button type="button" onClick={() => openVisit(next)} className="next-line clickable">
      <span>{t("dental.page.nextVisit")}</span><b>{date(next.start_at)}, {interval(next)}</b><span className="grow">{reason(next)}</span><ChevronRight size={16} aria-hidden />
    </button>}
  </Block>;
}

export function PatientOverview(props: Props) {
  const { t } = useI18n();
  const { card, summary, canRead, client, go, zone, showVisits, recent, enabledSummary, failed } = props;
  const { date } = useVisitLabels(zone);
  const data = canRead && enabledSummary && !summary.error ? summary.data : undefined;
  const last = data?.overview.latest_encounter;
  const content = data?.version?.content;
  const { describe } = usePlanLinks(showVisits && content?.plan_steps?.some(step => !!step.visit_step) ? props.clinicalScope : undefined, zone, props.selected.visit);
  const alert = content?.not_applicable?.allergies === undefined ? content?.allergies : undefined;
  const contraindications = content?.not_applicable?.contraindications === undefined ? content?.contraindications : undefined;
  return <div className="split overview-grid">
    <div className="stack left-flow">
      {showVisits && <CurrentVisit {...props} />}
      {enabledSummary && summary.error && <div className="pv-native">
        <ErrorState error={summary.error} inFlow onReadRetry={() => summary.refetch({ cancelRefetch: false })} retrying={summary.isFetching} />
      </div>}
      {data?.overview.active_record && <Block className="overview-chart">
        <Head title={t("dental.page.teeth")}>
          {last && <span className="date-label">{t("dental.page.on", { date: date(last.started_at, true) })}</span>}
          <LinkBtn onClick={() => go("medical")}>{t("dental.page.seeMedical")} <ChevronRight size={16} aria-hidden /></LinkBtn>
        </Head>
        {last ? <DentalChart rows={data.teeth} overview onSelect={tooth => go("medical", { tooth, snapshot: last.appointment_id, version: last.version_id })} />
          : <p className="hint">{t("dental.page.noChart")}</p>}
      </Block>}
      {showVisits && <Block className="recent-block">
        <Head title={t("dental.page.recent")}><LinkBtn onClick={() => go("visits")}>{t("dental.page.allVisits")} <ChevronRight size={16} aria-hidden /></LinkBtn></Head>
        {recent.length ? <VisitRows items={recent} compact zone={zone} onVisit={props.openVisit} />
          : <p className="hint">{t(failed.recent ? "dental.page.unavailable" : "dental.page.noRecent")}</p>}
      </Block>}
      {last && <Block className="plan-summary">
        <Head title={t("dental.page.plan")} desc={[date(last.started_at, true), last.primary_clinician_name].filter(Boolean).join(" · ")}>
          <LinkBtn onClick={() => go("medical", { clinical: "plan" })}>{t("dental.page.allSteps")} <ChevronRight size={16} aria-hidden /></LinkBtn>
        </Head>
        {content?.plan_steps?.length ? content.plan_steps.map((step, index) => {
          const { detail, target, linked } = describe(step);
          return <div className="line-item" key={step.id}>
            <b className="number">{index + 1}</b><div className="grow"><strong>{step.description}</strong><small>{detail}</small></div>
            {target && <LinkBtn onClick={() => props.openVisit({ id: target, client: client.id, branch: linked?.branch })}>
              {t("dental.page.intoVisit")} <ChevronRight size={15} aria-hidden /></LinkBtn>}
          </div>;
        }) : <p className="hint">{content?.plan || t("dental.page.noSteps")}</p>}
        {content?.diagnosis && <RowDiagnosis value={content.diagnosis} />}
      </Block>}
      {props.supplemental}
    </div>
    <div className="stack right-flow">
      <Allergy visit={props.selected.visit} zone={zone} text={alert} allowProbes={canRead} />
      <Contacts client={client} edit={props.edit} profile={props.canProfile ? () => go("administration", { section: "reps" }) : undefined} />
      {contraindications && <Block><Head title={t("medical.clinical.contraindications")} /><p>{contraindications}</p></Block>}
      {(props.canViewTasks || props.addTask) && <Tasks tasks={props.canViewTasks ? card.tasks : []} zone={zone} count={props.taskCount}
        add={props.addTask} all={props.allTasks} inspect={props.inspectTask} failed={failed.tasks} />}
      <Balance client={client} link={() => go("payments")} />
      <Block className="events">
        <Head title={t("dental.page.activity")} />
        <p>{card.timeline[0] ? formatTimelineEventText(card.timeline[0], t) : t("dental.page.noEvents")}</p>
        <LinkBtn onClick={props.onActivity}>{t("dental.page.allActivity")} <ChevronRight size={15} aria-hidden /></LinkBtn>
      </Block>
    </div>
  </div>;
}

function RowDiagnosis({ value }: { value: string }) {
  const { t } = useI18n();
  return <p className="pad-y"><strong>{t("medical.clinical.diagnosis")}</strong> · {value}</p>;
}
