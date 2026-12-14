import { useQuery } from "@tanstack/react-query";
import { CalendarCheck, CalendarClock, CalendarDays, CalendarPlus, CalendarSearch, ChevronRight, CircleCheck, SlidersHorizontal } from "lucide-react";
import { useEffect, useRef, useState } from "react";
import { useLocation, useNavigate } from "react-router";
import { branchesApi } from "../../api/branches";
import { resourcesApi } from "../../api/resources";
import { visitPlansApi } from "../../api/visitPlans";
import { LoadingState, ErrorState } from "../../components/ui/StateViews";
import { useI18n } from "../../lib/i18n";
import { canViewVisitPlans } from "../../lib/permissions";
import type { Appointment } from "../../types";
import { useAuth } from "../auth/AuthProvider";
import { dentalVisitRefreshInterval } from "../calendar/appointmentDisplayStatus";
import { ActualVisitEntry } from "../medical/ActualVisitEntry";
import { Field, Pager } from "./controls";
import { Badge, Block, Button, Empty, Head, LinkBtn, Row, Sheet, Status, Switch, useWidth } from "./elements";
import { VisitRows } from "./patientDetails";
import { useVisitLabels } from "./visitContext";
import { readVisits, resetVisitFilters, statuses, visitSearch, type VisitFilters } from "./visitSearch";
import type { PatientPageProps } from "./PatientPage";

type Props = PatientPageProps & {
  go: (key: string, params?: Record<string, string | number>) => void;
  openVisit: (item: Appointment) => void; canRead: boolean;
};

export function PatientVisitsPage(props: Props) {
  const { client, userId, selected: { visit }, create, book, zone, openVisit } = props;
  const { t } = useI18n();
  const { user } = useAuth();
  const d = (key: string) => t(`dental.page.${key}`);
  const navigate = useNavigate();
  const location = useLocation();
  const search = new URLSearchParams(location.search);
  const current = visitSearch(search);
  const { filters, period, page, size } = current;
  const [editing, setEditing] = useState<VisitFilters | null>(null);
  const { today, date, label } = useVisitLabels(zone);
  const width = useWidth();
  const plans = canViewVisitPlans(user, client.business);
  const planMode = plans && period === "plans";
  const patient = { business: client.business, client: client.id };
  const branchQuery = useQuery({
    queryKey: ["patient-visit-branches", client.business, userId], enabled: !planMode,
    queryFn: () => branchesApi.listAll({ business: client.business }),
  });
  const doctorQuery = useQuery({
    queryKey: ["patient-visit-doctors", client.business, userId], enabled: !planMode, retry: false,
    queryFn: () => resourcesApi.listAll({ business: client.business, resource_group: "staff" }),
  });
  const query = useQuery({
    queryKey: ["appointments", "patient-visits", userId, patient, current, today], enabled: !planMode, retry: false, gcTime: 0,
    queryFn: ({ signal }) => readVisits(patient, current, today, signal),
    refetchInterval: dentalVisitRefreshInterval, refetchOnWindowFocus: "always",
  });
  const working = branchQuery.data?.filter(item => item.can_work && item.is_active && !item.archived_at) ?? [];
  const actual = filters.visitBranch ? working.find(item => String(item.id) === filters.visitBranch) : working.length === 1 ? working[0] : undefined;
  const items = query.error ? undefined : query.data;
  const list = useRef<HTMLDivElement>(null);
  const toolbar = useRef<HTMLDivElement>(null);
  const restored = useRef("");
  useEffect(() => {
    const { patientReturnFocus: id, patientReturnScroll: offset } = location.state || {};
    if (!items || !id || restored.current === location.key || typeof offset !== "number") return;
    const frame = requestAnimationFrame(() => {
      if (!list.current) return;
      restored.current = location.key;
      const control = Array.from(list.current.querySelectorAll<HTMLButtonElement>("[data-visit-id]"))
        .find(el => el.dataset.visitId === String(id));
      window.scrollTo({ top: offset, behavior: "instant" });
      control?.focus({ preventScroll: true });
    });
    return () => cancelAnimationFrame(frame);
  }, [items, location.key, location.state]);
  function update(values: Record<string, string | number>) {
    search.delete("scope");
    search.delete("visitPage");
    if (visit) search.set("v", String(visit.id));
    for (const [key, value] of Object.entries(values)) {
      if (value) search.set(key, String(value)); else search.delete(key);
    }
    navigate({ pathname: location.pathname, search: search.toString() }, {
      state: { ...location.state, patientReturnFocus: undefined, patientReturnScroll: undefined }, preventScrollReset: true,
    });
  }
  const branchOptions = [...new Map([
    ...props.recent.flatMap(item => item.branch && item.branch_name ? [[item.branch, item.branch_name] as const] : []),
    ...(branchQuery.data || []).map(item => [item.id, item.name] as const),
  ])];
  const doctorOptions = [...new Map([
    ...props.recent.flatMap(item => item.resource && item.resource_name ? [[item.resource, item.resource_name] as const] : []),
    ...(doctorQuery.data || []).map(item => [item.id, item.name] as const),
  ])];
  const count = [filters.visitBranch, filters.doctor, filters.status, filters.visitFrom || filters.visitTo].filter(Boolean).length;
  const controls = { all: d("all"), today: d("today"), next: d("future"), past: d("past") };
  const scope = planMode ? "plans" : Object.prototype.hasOwnProperty.call(controls, period) ? period : "all";
  const choose = (value: string) => update({ visitScope: value });
  const invalidDates = !!(editing?.visitFrom && editing.visitTo && editing.visitTo < editing.visitFrom);
  const keep = (patch: Partial<VisitFilters>) => setEditing(value => value && { ...value, ...patch });
  return <>
    <div className="spread toolbar">
      {plans ? <Switch name={d("chooseVisits")} opts={{ all: d("bookings"), plans: d("plans") }} value={planMode ? "plans" : "all"} choose={choose} />
        : <h2>{d("bookings")}</h2>}
      {create && !planMode && <Button icon={CalendarPlus} onClick={create}>{d("newBooking")}</Button>}
    </div>
    {planMode ? <BookingPlans {...props} /> : <>
      {visit && <div className="pinned-row">
        <Row label={t("dental.page.selectedVisit", { id: visit.id })} detail={[label(visit), visit.branch_name, visit.resource_name].filter(Boolean).join(" / ")}
          icon={CalendarCheck} onClick={() => openVisit(visit)}><Status visit={visit} /></Row>
      </div>}
      <div className="filterline" ref={toolbar}>
        {width < 590 ? <Field hide label={d("visitPeriod")} options={Object.entries(controls)} value={scope} onChange={choose} />
          : <Switch opts={controls} value={scope} choose={choose} name={d("visitPeriod")} />}
        <div className="flex">
          {count > 0 && <LinkBtn onClick={() => update(resetVisitFilters)}>{d("clear")}</LinkBtn>}
          <Button icon={SlidersHorizontal} onClick={() => setEditing(filters)}>{d("filters")}{count ? " (" + count + ")" : ""}</Button>
        </div>
      </div>
      {count > 0 && <p className="applied">{[
        filters.visitBranch && (branchOptions.find(([key]) => String(key) === filters.visitBranch)?.[1] || d("unavailable")),
        filters.doctor && (doctorOptions.find(([key]) => String(key) === filters.doctor)?.[1] || d("unavailable")),
        filters.status && t(`status.${filters.status}`), filters.visitFrom && d("from") + " " + date(filters.visitFrom, true),
        filters.visitTo && d("until") + " " + date(filters.visitTo, true),
      ].filter(Boolean).join(" / ")}</p>}
      <div className="table-sheet" ref={list}>
        {query.isPending ? <LoadingState /> : query.error ? <div className="pv-native">
          <ErrorState error={query.error} onReadRetry={() => query.refetch()} retrying={query.isFetching} />
          {page > 1 && <Button onClick={() => update({ visitPage: 1 })}>{d("allVisits")}</Button>}
        </div> : items?.results.length ? <>
          <VisitRows items={items.results} zone={zone} onVisit={openVisit} onBooking={book} />
          <Pager label={t("dental.page.visitTotal", { count: items.count })} total={items.count} per={size} page={page}
            resize={per => update({ per })} move={visitPage => { update({ visitPage }); toolbar.current?.scrollIntoView({ block: "start" }); }} />
        </> : <Empty icon={CalendarSearch} title={d("emptyVisits")} desc={d("changeFilter")}>
          <Button onClick={() => update({ visitScope: "all", ...resetVisitFilters })}>{d("allVisits")}</Button></Empty>}
      </div>
      <div className="spread toolbar">
        <LinkBtn onClick={() => navigate("/app/appointments?client=" + client.id)}>{t("clients.viewAll")}<ChevronRight size={16} aria-hidden /></LinkBtn>
        {actual && <div className="pv-native"><ActualVisitEntry key={actual.id}
          scope={{ business_id: client.business, client_id: client.id, branch_id: actual.id }} onOpenChange={props.onBusy} /></div>}
      </div>
    </>}
    {editing && <Sheet title={d("filters")} onClose={() => setEditing(null)}
      footer={<><LinkBtn onClick={() => setEditing(resetVisitFilters)}>{d("clear")}</LinkBtn>
        <Button kind="primary" disabled={invalidDates} onClick={() => { update(editing); setEditing(null); }}>{d("apply")}</Button></>}>
      <Field label={d("status")} options={[["", d("all")], ...statuses.map(key => [key, t(`status.${key}`)] as const)]} value={editing.status} onChange={status => keep({ status })} />
      <Field label={d("doctor")} options={[["", t("calendar.allDoctors")], ...doctorOptions]} value={editing.doctor} onChange={doctor => keep({ doctor })} />
      <Field label={d("branch")} options={[["", d("allBranches")], ...branchOptions]} value={editing.visitBranch} onChange={visitBranch => keep({ visitBranch })} />
      {doctorQuery.error && <Button onClick={() => void doctorQuery.refetch()}>{d("doctor")} · {t("common.retry")}</Button>}
      {branchQuery.error && <Button onClick={() => void branchQuery.refetch()}>{d("branch")} · {t("common.retry")}</Button>}
      <div className="form-grid">
        <Field label={d("from")} type="date" value={editing.visitFrom} onChange={visitFrom => keep({ visitFrom })} />
        <Field label={d("until")} type="date" value={editing.visitTo} onChange={visitTo => keep({ visitTo })} error={invalidDates ? d("visitDateError") : undefined} />
      </div>
    </Sheet>}
  </>;
}

export function BookingPlans({ client, selected, userId, zone, book, go, canRead }: Props) {
  const { t } = useI18n();
  const { date, clock } = useVisitLabels(zone);
  const [page, setPage] = useState(1);
  const navigate = useNavigate();
  const { visit } = selected;
  const root = "/app/appointments?view=plans&client=" + client.id;
  const query = useQuery({
    queryKey: ["visit-plans", client.business, "patient", client.id, userId, page],
    queryFn: ({ signal }) => visitPlansApi.list({ business: client.business, client: client.id, archived: false, page }, signal),
    retry: false, gcTime: 0,
  });
  if (query.isPending) return <LoadingState />;
  if (query.error) return <div className="pv-native"><ErrorState error={query.error} onReadRetry={() => query.refetch()} /></div>;
  const rows = query.data.results.filter(item => item.business === client.business && item.client === client.id);
  return <Block>
    <Head title={t("dental.page.plans")}>
      {visit && book && <Button icon={CalendarClock} onClick={() => book(visit, "plan")}>{t("dental.page.visitPlan", { id: visit.id })}</Button>}
    </Head>
    {rows.map(plan => <div className="timeline-plan" key={plan.id}>
      <LinkBtn onClick={() => navigate(root + "&plan=" + plan.id)}>{t("plans.plan")} № {plan.id} <ChevronRight size={16} aria-hidden /></LinkBtn>
      {plan.steps.map(step => <Row key={step.id} label={step.service_name} icon={step.status === "completed" ? CircleCheck : CalendarDays}
        detail={step.start_at ? date(step.start_at, true) + ", " + clock(step.start_at) : t("dental.page.noDate")}
        onClick={step.appointment ? () => navigate("/app/appointments/" + step.appointment + "?via=visits", {
          state: { recordReturnTo: "/app/patients/" + client.id + "/visits?visitScope=plans&v=" + step.appointment },
        }) : undefined}>
        <Badge kind={step.status === "completed" ? "green" : "plain"}>{step.removed_at ? t("plans.removed") : !step.appointment ? t("plans.unscheduled")
          : ["rescheduled", "created"].includes(step.status) ? t("records.planned") : t(`status.${step.status}`)}</Badge>
      </Row>)}
    </div>)}
    {!rows.length && <Empty title={t("dental.page.noPlans")} />}
    <div className="spread toolbar">
      <LinkBtn onClick={() => navigate(root)}>{t("dental.page.morePlans")} <ChevronRight size={16} aria-hidden /></LinkBtn>
      {canRead && <LinkBtn onClick={() => go("medical", { clinical: "plan" })}>{t("dental.page.plan")} <ChevronRight size={16} aria-hidden /></LinkBtn>}
    </div>
    {(query.data.next || page > 1) && <div className="flex">
      <Button disabled={page <= 1} onClick={() => setPage(page - 1)}>{t("pagination.previous")}</Button>
      <Button disabled={!query.data.next} onClick={() => setPage(page + 1)}>{t("pagination.next")}</Button>
    </div>}
  </Block>;
}
