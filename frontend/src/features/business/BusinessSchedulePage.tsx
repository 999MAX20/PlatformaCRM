import { useSectionQueriesFailure, useSectionQueryFailure } from "../../components/ui/SectionReadFailure";
import { useQuery } from "@tanstack/react-query";
import { ArrowRight, ChevronLeft, ChevronRight } from "lucide-react";
import { useEffect, useState } from "react";
import { Link, useSearchParams } from "react-router";
import { branchesApi, type Branch } from "../../api/branches";
import { resourcesApi } from "../../api/resources";
import { scheduleExceptionsApi, workingHoursApi } from "../../api/workingHours";
import { usePageHeader } from "../../components/layout/PageHeaderContext";
import { Button } from "../../components/ui/Button";
import { Input } from "../../components/ui/Input";
import { Modal } from "../../components/ui/Modal";
import { Select } from "../../components/ui/Select";
import { EmptyState, ErrorState, LoadingState } from "../../components/ui/StateViews";
import { usePageLoading } from "../../components/ui/PageLoadingBoundary";
import { Tabs } from "../../components/ui/Tabs";
import { SectionForbidden } from "../../app/routeGuards";
import { useActiveBusiness } from "../../hooks/useBusiness";
import { cn } from "../../lib/cn";
import { todayInTimeZone } from "../../lib/format";
import { useI18n } from "../../lib/i18n";
import type { Id } from "../../types";
import { BusinessWorkspaceNav } from "./components/BusinessWorkspaceNav";
import { ScheduleDayDialog } from "./components/ScheduleDayDialog";
import { BranchScheduleEditor } from "./components/BranchScheduleEditor";
import { useActionConfirm } from "../../components/actions/ActionConfirmProvider";
import { useMutation, useQueryClient } from "@tanstack/react-query";
import { scheduleCell, shiftDate, validDate, weekDates, weekdayKeys, weekdayLabelKeys, weekdayOf } from "./schedule";

export type ScheduleTarget = { id: Id | null; name: string; kind: "opening" | "staff" | "physical"; active: boolean };

export function BusinessSchedulePage({ embedded = false, shifts = false }: { embedded?: boolean; shifts?: boolean }) {
  const { t } = useI18n();
  const { business } = useActiveBusiness();
  const { setPageHeader } = usePageHeader();
  const [params, setParams] = useSearchParams();
  const branches = useQuery({ queryKey: ["branches", business?.id, "schedule"], queryFn: () => branchesApi.listAll({ business: business!.id, section: "schedule" }), enabled: !!business });
  useEffect(() => {
    if (embedded) return;
    setPageHeader({ title: t("nav.business") });
    return () => setPageHeader(null);
  }, [embedded, setPageHeader, t]);
  const available = (branches.data || []).filter(branch => !branch.archived_at && (branch.can_work || branch.can_manage || branch.can_edit_schedule));
  usePageLoading(branches.isLoading);
  const requestedBranch = params.get("branch");
  const requested = available.find(branch => String(branch.id) === requestedBranch);
  const deniedBranch = business?.business_type === "dentistry" && requestedBranch !== null && !requested;
  const selected = requested ?? (deniedBranch ? undefined : available[0]);
  const sectionFailure = useSectionQueryFailure(branches);
  if (sectionFailure) return sectionFailure;
  if (shifts && business && business.business_type !== "dentistry") return <SectionForbidden />;
  if (branches.isSuccess && deniedBranch) return <SectionForbidden />;
  return <div className="min-w-0 space-y-4">
    {!embedded && <BusinessWorkspaceNav />}
    {branches.isPending ? <LoadingState /> : branches.error ? <ErrorState error={branches.error} onReadRetry={() => branches.refetch({ cancelRefetch: false })} retrying={branches.isFetching} /> : selected && business ?
      <ScheduleWorkspace key={selected.id} branch={selected} branches={available} timeZone={business.timezone}
        onBranchChange={id => setParams(previous => { const next = new URLSearchParams(previous); next.set("branch", id); next.delete("resource"); return next; })}
        embedded={embedded} shifts={shifts} dental={business.business_type === "dentistry"} />
    : <EmptyState title={t("branches.empty")} action={<Link className="entity-text-link inline-flex min-h-11 items-center gap-2 text-sm" to="/app/business/branches">
      {t("branches.title")} <ArrowRight size={16} aria-hidden="true" />
    </Link>} />}
  </div>;
}

function ScheduleWorkspace({ branch, branches, timeZone, embedded, shifts, dental, onBranchChange }: {
  branch: Branch; branches: Branch[]; timeZone: string; embedded: boolean; shifts: boolean; dental: boolean;
  onBranchChange: (id: string) => void;
}) {
  const { t, language } = useI18n();
  const [params, setParams] = useSearchParams();
  const today = todayInTimeZone(timeZone);
  const shiftView = params.get("view") === "exceptions" ? "exceptions" : "weekly";
  const recurring = shifts && shiftView === "weekly";
  const date = validDate(params.get("date"), today);
  const dates = weekDates(recurring ? today : date);
  const [activeWeekday, setActiveWeekday] = useState(() => weekdayOf(today));
  const activeDate = recurring ? dates[activeWeekday] : date;
  const [search, setSearch] = useState("");
  const [edit, setEdit] = useState<{ target: ScheduleTarget; date: string; weekly: boolean } | null>(null);
  const [travel, setTravel] = useState(false);
  const [travelDirty, setTravelDirty] = useState(false);
  const confirm = useActionConfirm();
  const config = useQuery({ queryKey: ["branch-configuration", branch.id], queryFn: () => branchesApi.configuration(branch.id) });
  const resources = useQuery({ queryKey: ["resources", "business-schedule", branch.business, branch.id], queryFn: () => resourcesApi.listAll({ business: branch.business, branch: branch.id, section: "schedule" }) });
  const hours = useQuery({ queryKey: ["working-hours", "business-schedule", branch.business], queryFn: () => workingHoursApi.list({ business: branch.business, section: "schedule" }), enabled: !!branch.uses_business_defaults });
  const exceptions = useQuery({ queryKey: ["schedule-exceptions", "business-schedule", branch.business], queryFn: () => scheduleExceptionsApi.list({ business: branch.business, section: "schedule" }), enabled: !!branch.uses_business_defaults });
  const cache = useQueryClient();
  const travelMutation = useMutation({ mutationFn: (operation: () => Promise<unknown>) => operation(), onSuccess: async () => {
    await Promise.all(["branch-configuration", "branch-catalog", "available-slots"].map(key => cache.invalidateQueries({ queryKey: [key] })));
  } });
  const view = !shifts && ["opening", "physical"].includes(params.get("view") || "") ? params.get("view")! : "staff";
  const setDate = (value: string) => setParams(previous => { const next = new URLSearchParams(previous); next.set("date", value); return next; });
  function setShiftView(value: "weekly" | "exceptions") {
    setParams(previous => {
      const next = new URLSearchParams(previous);
      if (value === "weekly") next.delete("view");
      else next.set("view", value);
      return next;
    });
  }
  const error = config.error || resources.error || (branch.uses_business_defaults && (hours.error || exceptions.error));
  const sectionFailure = useSectionQueriesFailure([config, resources, ...(branch.uses_business_defaults ? [hours, exceptions] : [])]);
  if (sectionFailure) return sectionFailure;
  if (config.isPending || resources.isPending || (branch.uses_business_defaults && (hours.isPending || exceptions.isPending))) return <LoadingState initial />;
  if (error) return <ErrorState error={error} action={<Button onClick={() => void Promise.all([config.refetch(), resources.refetch(), ...(branch.uses_business_defaults ? [hours.refetch(), exceptions.refetch()] : [])])}>{t("common.retry")}</Button>} />;
  if (!config.data) return null;
  const targets: ScheduleTarget[] = view === "opening" ? [{ id: null, name: branch.name, kind: "opening", active: branch.is_active }] : (resources.data || [])
    .filter(resource => !resource.retired_at && (view === "staff" ? resource.resource_type === "staff" : resource.resource_type !== "staff"))
    .filter(resource => !embedded || view === "staff" || ["room", "hall", "box"].includes(resource.resource_type))
    .filter(resource => view !== "staff" || branch.uses_business_defaults || config.data!.assignments.some(row => row.resource === resource.id && row.is_active))
    .filter(resource => resource.name.toLocaleLowerCase().includes(search.trim().toLocaleLowerCase()))
    .map(resource => ({ id: resource.id, name: resource.name, kind: view as "staff" | "physical", active: resource.is_active }));
  if (embedded && !shifts && view !== "opening") targets.unshift({ id: null, name: branch.name, kind: "opening", active: branch.is_active });
  const shortDate = (value: string) => language === "kk" ? `${Number(value.slice(-2))} ${t(`calendar.month.${Number(value.slice(5, 7))}`)}` : new Intl.DateTimeFormat(language === "ru" ? "ru-RU" : "en-GB", { day: "numeric", month: "short", timeZone: "UTC" }).format(new Date(`${value}T12:00:00Z`));
  const period = `${shortDate(dates[0])} – ${shortDate(dates[6])}`;
  const canEdit = branch.can_edit_schedule ?? branch.can_manage;
  const weeklyTarget = targets.find(target => String(target.id) === params.get("resource")) ?? targets[0];
  function renderCell(target: ScheduleTarget, value: string) {
    const state = scheduleCell({ automatic: !!branch.uses_business_defaults, config: config.data!,
      hours: hours.data || [], exceptions: exceptions.data || [], resource: target.id,
      date: recurring ? today : value, recurringWeekday: recurring ? weekdayOf(value) : undefined });
    const dayLabel = recurring ? t(weekdayLabelKeys[weekdayOf(value)]) : shortDate(value);
    const overrideLabel = t(shifts ? "management.shiftException" : "branches.dateOverride");
    const intervals = state.intervals.map(interval => ({
      time: `${interval.start}–${interval.end}`,
      room: shifts && target.kind === "staff" ? config.data!.physical_resources.find(room => room.id === interval.room)?.name || t("calendar.dayUnassignedRoom") : undefined,
    }));
    const accessibleStatus = state.absent ? t("branches.absences") : intervals.map(({ time, room }) => room ? `${time}, ${room}` : time).join("; ") || t(state.configured ? "workingHours.dayOff" : "branches.scheduleMissing");
    return <button type="button" className={cn("management-schedule-cell platforma-focus-ring flex min-h-16 w-full min-w-0 flex-col items-center justify-center gap-0.5 rounded-control px-1.5 py-2 text-sm tabular-nums hover:bg-surface-hover", !recurring && value === today && "bg-brand-50/50")}
      aria-label={`${target.name}, ${dayLabel}, ${accessibleStatus}${shifts && state.override ? `, ${overrideLabel}` : ""}`} title={accessibleStatus}
      onClick={() => setEdit({ target, date: value, weekly: recurring || (!!branch.uses_business_defaults && target.id === null) })}>
      {state.absent ? <span className="management-cell-text text-platforma-subtle">{t("branches.absences")}</span> : intervals.length ? intervals.map(({ time, room }, index) => <span key={index} className={cn("max-w-full", index > 0 && "management-schedule-extra")}>
        <span className="management-cell-text">{time}</span>
        {room && <span className="management-cell-text text-xs text-platforma-subtle">{room}</span>}
      </span>) : <span className="text-platforma-subtle">{state.configured ? t("workingHours.dayOff") : "—"}</span>}
      {!state.absent && intervals.length > 1 && <span className="management-schedule-summary text-xs text-brand-700">
        {shifts && state.override ? `${overrideLabel} (+${intervals.length - 1})` : `+${intervals.length - 1}`}
      </span>}
      {state.override && <span className={cn("management-cell-text text-xs text-brand-700", intervals.length > 1 && "management-schedule-extra")} title={overrideLabel}>{overrideLabel}</span>}
    </button>;
  }
  return <div className="min-w-0 space-y-5">
    <header className="flex flex-wrap items-center justify-between gap-3">
      <div className="flex flex-wrap items-baseline gap-x-3 gap-y-1">
        <h2 className="text-xl font-semibold">{t(shifts ? "management.shifts" : "nav.workingHours")}</h2>
        {!recurring && <p className="text-sm text-platforma-subtle">{period}</p>}
      </div>
      {canEdit && <div className="flex flex-wrap gap-2">
        {branches.length > 1 && <Button variant="secondary" onClick={() => setTravel(true)}>{t("branches.travel")}</Button>}
        {!shifts && <Button disabled={!weeklyTarget} onClick={() => weeklyTarget && setEdit({ target: weeklyTarget, date, weekly: true })}>{t("business.weekTemplate")}</Button>}
      </div>}
    </header>
    {shifts && <Tabs className="w-fit max-w-full" value={shiftView} onChange={setShiftView} ariaLabel={t("management.shifts")} appearance="underline"
      options={[{ value: "weekly", label: t("workingHours.weekTitle") }, { value: "exceptions", label: t("management.shiftExceptions") }]} />}
    <div className="management-toolbar" data-testid="management-schedule-toolbar">
      {view !== "opening" && <div className="management-toolbar-search"><Input label={t("management.search")} placeholder={t("resources.searchPlaceholder")} value={search} onChange={event => setSearch(event.target.value)} /></div>}
      <div className="management-toolbar-field management-toolbar-branch"><Select label={t("branches.branch")} value={branch.id} options={branches.map(item => ({ value: item.id, label: item.name }))} onChange={event => onBranchChange(event.target.value)} /></div>
      {!recurring && <>
        <div className="management-toolbar-field"><Input label={t("appointment.date")} type="date" value={date} onChange={event => event.target.value && setDate(validDate(event.target.value, today))} /></div>
        <div className="management-week-navigation">
          <Button variant="secondary" size="icon" aria-label={t("business.previousWeek")} onClick={() => setDate(shiftDate(date, -7))}><ChevronLeft size={18} /></Button>
          <Button variant="secondary" onClick={() => setDate(today)}>{t("business.today")}</Button>
          <Button variant="secondary" size="icon" aria-label={t("business.nextWeek")} onClick={() => setDate(shiftDate(date, 7))}><ChevronRight size={18} /></Button>
        </div>
      </>}
      {!shifts && <Tabs className="max-w-full" value={view} onChange={value => { setSearch(""); setParams(previous => { const next = new URLSearchParams(previous); next.set("view", value); next.delete("resource"); return next; }); }} ariaLabel={t("nav.workingHours")}
        options={[{ value: "staff", label: t(embedded ? "management.specialists" : "business.staff") }, { value: "physical", label: t(embedded ? "management.rooms" : "branches.physicalResources") }, ...(!embedded || view === "opening" ? [{ value: "opening", label: t("branches.openingHours") }] : [])]} />}
    </div>
    <div className="flex gap-1 overflow-x-auto pb-1 md:hidden" aria-label={t("branches.weekday")}>
      {dates.map((value, index) => <button key={value} type="button" aria-label={recurring ? t(weekdayLabelKeys[index]) : undefined} aria-pressed={value === activeDate} onClick={() => recurring ? setActiveWeekday(index) : setDate(value)} className={cn("platforma-focus-ring flex min-h-12 min-w-0 flex-1 flex-col items-center justify-center rounded-control border text-xs", value === activeDate ? "border-brand-200 bg-brand-50 text-brand-700" : "border-platforma-border bg-surface-card")}><span>{t(weekdayKeys[index])}</span>{!recurring && <span className="mt-1 font-semibold">{Number(value.slice(-2))}</span>}</button>)}
    </div>
    {targets.length ? <>
      <div className="hidden overflow-x-auto rounded-card border border-platforma-border bg-surface-card md:block">
        <table className="management-schedule-table w-full min-w-[42rem] table-fixed text-sm"><caption className="sr-only">{branch.name} · {recurring ? t("workingHours.weekTitle") : period}</caption>
          <thead><tr className="border-b border-platforma-border"><th scope="col" className="w-44 p-3 text-left font-semibold">{t(view === "opening" ? "branches.branch" : view === "staff" ? embedded ? "management.specialists" : "business.staff" : embedded ? "management.rooms" : "nav.resources")}</th>{dates.map((value, index) => <th scope="col" key={value} className="p-2 font-medium"><span className="block">{t(weekdayKeys[index])}</span>{!recurring && <span className="mt-1 block text-xs text-platforma-subtle">{shortDate(value)}</span>}</th>)}</tr></thead>
          <tbody>{targets.map(target => <tr key={target.id ?? "opening"} className="border-b border-platforma-border last:border-0"><th scope="row" className="p-3 text-left font-medium"><span className="management-cell-text" title={target.name}>{target.name}</span>{!target.active && <span className="mt-1 block text-xs text-platforma-subtle">{t("branches.paused")}</span>}</th>{dates.map(value => <td key={value} className="border-l border-platforma-border p-1 align-middle">{renderCell(target, value)}</td>)}</tr>)}</tbody>
        </table>
      </div>
      <div className="divide-y divide-platforma-border rounded-card border border-platforma-border bg-surface-card md:hidden">
        {targets.map(target => <div key={target.id ?? "opening"} className="grid grid-cols-[minmax(0,1fr)_minmax(0,1fr)] items-center gap-3 p-3"><p className="break-words text-sm font-semibold">{target.name}{!target.active && <span className="block text-xs font-normal text-platforma-subtle">{t("branches.paused")}</span>}</p>{renderCell(target, activeDate)}</div>)}
      </div>
    </> : <div className="rounded-card border border-platforma-border bg-surface-card p-6 text-sm"><p>{t("resources.noResultsTitle")}</p><Link className="mt-3 inline-flex min-h-11 items-center text-brand-700 underline" to={`/app/business/${view === "staff" ? "staff" : "resources"}?branch=${branch.id}`}>{t(view === "staff" ? "business.staff" : "branches.physicalResources")}</Link></div>}
    {edit && <ScheduleDayDialog branch={branch} target={edit.target} targets={targets} date={edit.date} weekly={edit.weekly} config={config.data} hours={hours.data || []} exceptions={exceptions.data || []} dental={dental} shiftToday={shifts ? today : undefined} onClose={() => setEdit(null)} />}
    <Modal title={t("branches.travel")} open={travel} onClose={async () => {
      if (travelMutation.isPending) return;
      if (travelDirty && !(await confirm({ title: t("workingHours.discardChanges"), confirmLabel: t("actions.discardChanges"), tone: "warning" })).confirmed) return;
      setTravelDirty(false); setTravel(false);
    }}>
      {travelMutation.error && <ErrorState inFlow error={travelMutation.error} />}
      <BranchScheduleEditor tab="travel" branch={branch} branches={branches} config={config.data} save={operation => travelMutation.mutateAsync(operation)} disabled={travelMutation.isPending || !branch.is_active} onDirtyChange={setTravelDirty} />
    </Modal>
  </div>;
}
