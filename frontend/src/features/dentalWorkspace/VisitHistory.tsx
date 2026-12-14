import { ChevronRight, History } from "lucide-react";
import { useContext, type ReactNode } from "react";
import { useLocation, useNavigate } from "react-router";
import { formatTimelineEventText } from "../../components/crm/drawers/timelineHelpers";
import { useI18n } from "../../lib/i18n";
import type { ActivityEvent } from "../../types/activity";
import { useAuth } from "../auth/AuthProvider";
import { AppointmentExamHistory } from "../medical/ClinicalHistory";
import { Block, Head, LinkBtn, Row, Switch } from "./elements";
import { ExamBrowser, FinishedExam } from "./ReadExams";
import { VisitScope } from "./VisitScope";
import { useVisitLabels } from "./visitContext";

export function VisitHistory({ clinical, events, labels, more, children }: {
  clinical: boolean; events: ActivityEvent[]; labels: ReadonlyMap<string, string>; more?: boolean; children?: ReactNode;
}) {
  const { visit, zone } = useContext(VisitScope)!;
  const { t } = useI18n();
  const { date, clock } = useVisitLabels(zone);
  const { user } = useAuth();
  const navigate = useNavigate();
  const location = useLocation();
  const params = new URLSearchParams(location.search);
  const medical = clinical && (params.get("history") === "clinical" || params.has("exam") || params.has("source_visit"));
  const rows = events.filter(event => event.entity_type === "Appointment" && event.entity_id === String(visit.id));
  const choose = (kind: string) => {
    if (kind === "events") {
      for (const key of ["exam", "source_visit", "history"]) params.delete(key);
    } else params.set("history", "clinical");
    navigate({ search: params.toString() }, { state: location.state });
  };
  const when = (instant: string) => date(instant, true) + ", " + clock(instant);
  return <>
    {clinical && <div className="toolbar">
      <Switch name={t("dental.page.historyType")} opts={{ events: t("dental.page.statusHistory"), clinical: t("medical.history.patientTitle") }}
        value={medical ? "clinical" : "events"} choose={choose} />
    </div>}
    {medical ? <AppointmentExamHistory businessId={visit.business} clientId={visit.client ?? undefined} appointmentId={visit.id}
      userId={user?.id} render={(scope, onDenied) => <ExamBrowser scope={scope} zone={zone} onDenied={onDenied} appointment={visit.id} />} />
      : <Block>
        <Head title={t("dental.page.recordEvents", { id: visit.id })} />
        {rows.map(event => {
          const label = labels.get(event.event_type);
          const from = event.metadata?.previous_start_at;
          const to = event.metadata?.start_at;
          const detail = [
            typeof from === "string" && typeof to === "string" && Number.isFinite(Date.parse(from)) && Number.isFinite(Date.parse(to)) &&
              when(from) + " → " + when(to),
            typeof event.metadata?.reason === "string" && event.metadata.reason, when(event.created_at), event.actor_name,
          ].filter(Boolean).join(" / ");
          return <Row icon={History} key={event.id} label={label ? t(label) : formatTimelineEventText(event, t)} detail={detail} />;
        })}
        {!rows.length && <p className="hint">{t("tasks.noHistory")}</p>}
        {more && <LinkBtn onClick={() => navigate("/app/timeline?entity_type=Appointment&entity_id=" + visit.id)}>{t("nav.timeline")}</LinkBtn>}
        {clinical && visit.status === "completed" && <LinkBtn onClick={() => choose("clinical")}>
          {t("medical.clinical.revisions")} <ChevronRight size={15} aria-hidden /></LinkBtn>}
      </Block>}
    {children && <div className="pv-native">{children}</div>}
  </>;
}

export function CompletedExam({ version }: { version: number | null }) {
  const { visit, zone, profile, canChart, showDocuments } = useContext(VisitScope)!;
  const { user } = useAuth();
  const location = useLocation();
  const navigate = useNavigate();
  const { t } = useI18n();
  const form = () => {
    const search = new URLSearchParams(location.search);
    search.set("tab", "documents");
    search.set("section", "form");
    search.delete("exam");
    navigate({ search: search.toString() }, { state: location.state });
  };
  return <div className="stack" data-testid="encounter-completed">
    <span className="sr-only" role="status">{t("medical.completion.done")}</span>
    <AppointmentExamHistory businessId={visit.business} clientId={visit.client ?? undefined} appointmentId={visit.id}
      userId={user?.id} render={(scope, onDenied) => <FinishedExam scope={scope} zone={zone} onDenied={onDenied} appointment={visit.id}
        freshVersion={version} profile={canChart ? profile : undefined} form={showDocuments ? form : undefined} />} />
  </div>;
}
