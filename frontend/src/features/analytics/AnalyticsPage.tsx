import FinanceLayout from "./finance/FinanceWorkspace";
import { FinanceScreen } from "./finance/FinancePanels";
import { useSectionQueryFailure } from "../../components/ui/SectionReadFailure";
import { calendarText } from "../../components/ui/calendarText";
import { useMutation, useQuery } from "@tanstack/react-query";
import { CalendarDays, ChevronDown, Download, HelpCircle, History, RefreshCw } from "lucide-react";
import { useState, useEffect, useRef } from "react";
import { useSearchParams } from "react-router";
import { analyticsApi } from "../../api/analytics";
import { normalizeAppError } from "../../api/appError";
import { analyticsExports } from "../../api/analyticsExports";
import { usePageHeader } from "../../components/layout/PageHeaderContext";
import { CrmListToolbar, CrmListWorkspace } from "../../components/crm/CrmListWorkspace";
import { ActionMenu } from "../../components/ui/ActionMenu";
import { Button } from "../../components/ui/Button";
import { StatusNotice } from "../../components/ui/StatusNotice";
import { DatePickerPanel, isCalendarDate, type DateRangeValue } from "../../components/ui/DateRangePicker";
import { Dialog } from "../../components/ui/Overlay";
import { EmptyState, ErrorState, LoadingState } from "../../components/ui/StateViews";
import { useActiveBusiness } from "../../hooks/useBusiness";
import { dateInTimeZone } from "../../lib/format";
import { useI18n } from "../../lib/i18n";
import type { Business, Id } from "../../types";
import type { WorkspaceEntitySelection, WorkspaceReport, WorkspaceRecordSelection } from "../../types/analyticsWorkspace";
import { useAuth } from "../auth/AuthProvider";
import { FinancialSummary } from "./FinancialSummary";
import { RecordDetails } from "./RecordDetails";
import { CrmEntityDetails } from "./CrmEntityDetails";
import { ExportHistory } from "./ExportHistory";
import { Overview, ServicesTable, SourcesTable, TeamTable } from "./WorkspaceSections";

const tabs = ["overview", "sources", "services", "team", "finance"] as const;
type Tab = typeof tabs[number];
const reports: Record<Tab, WorkspaceReport> = {
  overview: "records_overview", sources: "records_sources", services: "workspace_services", team: "records_team", finance: "workspace_finance",
};
function recentPeriod(today: string, days: number) {
  const from = new Date(`${today}T12:00:00Z`);
  from.setUTCDate(from.getUTCDate() - days + 1);
  return { from: from.toISOString().slice(0, 10), to: today };
}

export function AnalyticsPage() {
  const { business, isLoading } = useActiveBusiness();
  const { user } = useAuth();
  const { t } = useI18n();
  if (isLoading) return <LoadingState scope="page" />;
  if (!business || !user) return <EmptyState title={t("analytics.noBusiness")} />;
  return <AnalyticsWorkspacePage key={`${user.id}:${business.id}`} business={business} userId={user.id} />;
}

function AnalyticsWorkspacePage({ business, userId }: { business: Business; userId: Id }) {
  const { t, language } = useI18n();
  const { setPageHeader } = usePageHeader();
  const [params, setParams] = useSearchParams();
  const today = dateInTimeZone(new Date(), business.timezone);
  const defaults = recentPeriod(today, 30);
  const start = params.get("start") || defaults.from;
  const end = params.get("end") || defaults.to;
  const active = tabs.includes(params.get("tab") as Tab) ? params.get("tab") as Tab : "overview";
  const sourcesParams = new URLSearchParams(params);
  sourcesParams.set("tab", "sources");
  const context = `${userId}:${business.id}:${start}:${end}:${active}`;
  const periodAnchor = useRef<HTMLButtonElement>(null);
  const tabList = useRef<HTMLElement>(null);
  const [detail, setDetail] = useState<{ context: string; selection: WorkspaceRecordSelection | WorkspaceEntitySelection } | null>(null);
  const openRecords = (selection: WorkspaceRecordSelection) => setDetail({ context, selection });
  const openEntities = (selection: WorkspaceEntitySelection) => setDetail({ context, selection });
  useEffect(() => { setDetail(null); }, [context]);
  const [help, setHelp] = useState(false);
  const [historyOpen, setHistoryOpen] = useState(false);
  const [periodOpen, setPeriodOpen] = useState(false);
  useEffect(() => {
    setPageHeader({ title: t(active === "finance" ? "financePilot.title" : "analytics.title") });
    return () => setPageHeader(null);
  }, [active, setPageHeader, t]);
  useEffect(() => {
    const list = tabList.current;
    const selected = list?.querySelector<HTMLElement>('[aria-current="page"]');
    if (!list || !selected) return;
    const reveal = () => {
      const left = selected.getBoundingClientRect().left - list.getBoundingClientRect().left + list.scrollLeft;
      if (left < list.scrollLeft) list.scrollLeft = left;
      else if (left + selected.offsetWidth > list.scrollLeft + list.clientWidth) {
        list.scrollLeft = left + selected.offsetWidth - list.clientWidth;
      }
    };
    reveal();
    const observer = new ResizeObserver(reveal);
    observer.observe(list);
    return () => observer.disconnect();
  }, [active, language]);
  const metrics = useQuery({
    queryKey: ["analytics-workspace", userId, business.id, start, end],
    queryFn: ({ signal }) => analyticsApi.workspace(business.id, { start, end }, { signal }), retry: false,
  });
  const sectionFailure = useSectionQueryFailure(metrics);
  const maxDays = metrics.data?.period.max_days ?? 366;
  const validPeriod = (value: DateRangeValue) => isCalendarDate(value.from) && isCalendarDate(value.to)
    && value.from >= "0002-01-01" && value.to <= "9998-12-31" && value.from <= value.to
    && (Date.parse(`${value.to}T12:00:00Z`) - Date.parse(`${value.from}T12:00:00Z`)) / 86400000 + 1 <= maxDays;
  const periodValid = validPeriod({ from: start, to: end });
  const errorCategory = metrics.error ? normalizeAppError(metrics.error).category : null;
  const retainReport = Boolean(metrics.data) && ["temporary", "offline", "rate_limit"].includes(errorCategory || "");
  const exportMutation = useMutation({
    mutationFn: async () => ({ context, job: await analyticsExports.request(business.id, { start, end }, reports[active]) }),
  });
  const receipt = exportMutation.data?.context === context ? exportMutation.data : undefined;
  const jobId = receipt?.job?.id;
  const job = useQuery({
    queryKey: ["analytics-export", userId, business.id, jobId],
    queryFn: () => analyticsExports.job(jobId!, business.id), enabled: Boolean(jobId), retry: false,
    refetchInterval: query => query.state.error || ["succeeded", "failed"].includes(query.state.data?.status || "") ? false : 3000,
  });
  const download = useMutation({ mutationFn: () => analyticsExports.download(jobId!, business.id) });
  const currentJob = job.data || receipt?.job;
  const canExport = Boolean(metrics.data) && !metrics.error && (active !== "team" || metrics.data?.team.available);
  function changeTab(tab: Tab) { setParams(previous => { const next = new URLSearchParams(previous); next.set("tab", tab); return next; }); }
  function closePeriod(restore = true) { setPeriodOpen(false); if (restore) periodAnchor.current?.focus(); }
  function applyPeriod(draft: DateRangeValue) {
    if (!validPeriod(draft)) return;
    setParams(previous => { const next = new URLSearchParams(previous); next.set("start", draft.from); next.set("end", draft.to); return next; });
    closePeriod();
  }
  function openPeriod() { setPeriodOpen(current => !current); }
  const dateLabel = (day: string) => isCalendarDate(day)
    ? new Intl.DateTimeFormat(language, { day: "numeric", month: language === "kk" ? "numeric" : "short", year: "numeric", timeZone: "UTC" }).format(new Date(`${day}T12:00:00Z`)) : day;

  const navigation = (
      <nav ref={tabList} aria-label={t("analyticsWorkspace.sections")} className="relative flex min-w-0 max-w-full gap-1 overflow-x-auto max-sm:w-full">
        {tabs.map(tab => <Button key={tab} variant={active === tab ? "secondary" : "ghost"} aria-current={active === tab ? "page" : undefined} onClick={() => changeTab(tab)} className="min-h-11 shrink-0 whitespace-nowrap px-3">{t(`analyticsWorkspace.${tab}`)}</Button>)}
      </nav>
  );
  const toolbar = (
      <div className="min-w-0 max-sm:w-full"><CrmListToolbar testId="analytics-toolbar">
        <Button ref={periodAnchor} data-calendar-trigger type="button" variant="secondary" onClick={openPeriod} className="min-h-11 min-w-0 justify-between gap-2 px-3 max-sm:basis-full" aria-haspopup="dialog" aria-expanded={periodOpen} aria-label={`${t("analyticsWorkspace.period")}: ${dateLabel(start)} — ${dateLabel(end)}`}><span>{calendarText(start)} – {calendarText(end)}</span><CalendarDays size={18} className="shrink-0" aria-hidden="true" /></Button>
        <ActionMenu label={t("analyticsWorkspace.exportMenu")}
          triggerClassName="ml-0 h-auto min-h-11 justify-center border border-platforma-control bg-surface-card text-platforma-text max-sm:flex-1"
          triggerContent={<><Download size={16} aria-hidden="true" /><span>{t("analyticsWorkspace.exportMenu")}</span><ChevronDown size={14} aria-hidden="true" /></>}
          items={[
            { key: "csv", label: t("analyticsWorkspace.download"), icon: Download, disabled: !canExport || exportMutation.isPending, onSelect: () => exportMutation.mutate() },
            { key: "history", label: t("exportHistory.title"), icon: History, onSelect: () => setHistoryOpen(true) },
          ]} />
        <Button variant="ghost" size="icon" className="h-11 w-11" aria-label={t("analyticsWorkspace.refresh")} title={t("analyticsWorkspace.refresh")} disabled={metrics.isFetching || !periodValid} onClick={() => void metrics.refetch()}><RefreshCw size={16} aria-hidden="true" /></Button>
        <Button variant="ghost" size="icon" className="h-11 w-11" aria-label={t("analyticsWorkspace.method")} title={t("analyticsWorkspace.method")} onClick={() => setHelp(true)}><HelpCircle size={17} aria-hidden="true" /></Button>
      </CrmListToolbar></div>
  );
  const body = <>
    {metrics.data?.comparison && periodValid ? <p className="text-xs text-platforma-subtle sm:text-right" data-testid="analytics-comparison-period">
      {metrics.data.comparison.available ? t("analyticsWorkspace.comparedPeriod", { start: dateLabel(metrics.data.comparison.period.start), end: dateLabel(metrics.data.comparison.period.end) }) : t("analyticsWorkspace.comparisonUnavailable")}
    </p> : null}
    {!periodValid ? <StatusNotice tone="warning" title={t("analyticsWorkspace.periodLimit", { days: maxDays })} action={<Button variant="secondary" onClick={openPeriod}>{t("analyticsWorkspace.period")}</Button>} /> : null}
    {exportMutation.error || download.error ? <ErrorState error={exportMutation.error || download.error} /> : null}
    {receipt && !receipt.job ? <p role="status" className="text-sm text-platforma-subtle">{t("analyticsWorkspace.downloaded")}</p> : null}
    {currentJob ? <div role="status" className="flex flex-wrap items-center gap-3 rounded-control border border-platforma-border bg-surface-muted p-3 text-sm">
      <span>{t(`analyticsWorkspace.export.${currentJob.status}`)}</span>
      {currentJob.status === "succeeded" ? <Button variant="secondary" isLoading={download.isPending} onClick={() => download.mutate()}>{t("analyticsWorkspace.download")}</Button> : null}
    </div> : null}
    {job.error ? <ErrorState error={job.error} action={<Button variant="secondary" onClick={() => void job.refetch()}>{t("analyticsWorkspace.refresh")}</Button>} /> : null}
    {retainReport ? <ErrorState error={metrics.error} title={t("analyticsWorkspace.refreshFailed")} action={<Button variant="secondary" disabled={metrics.isFetching || !periodValid} onClick={() => void metrics.refetch()}>{t("analyticsWorkspace.refresh")}</Button>} /> : null}
    {metrics.isPending ? <LoadingState scope="page" /> : metrics.error && !retainReport ? (periodValid ? <ErrorState error={metrics.error} action={errorCategory === "permission" || errorCategory === "authentication" ? undefined : <Button variant="secondary" onClick={() => void metrics.refetch()}>{t("analyticsWorkspace.refresh")}</Button>} /> : null) : metrics.data ? <>
      <div aria-busy={metrics.isFetching}>
        {active === "overview" ? <Overview data={metrics.data} onRecords={openRecords} onEntities={openEntities} sourcesHref={`?${sourcesParams}`} />
          : active === "sources" ? <SourcesTable data={metrics.data} onRecords={openRecords} />
          : active === "services" ? <ServicesTable data={metrics.data} onRecords={openRecords} />
          : active === "team" ? <TeamTable data={metrics.data} onRecords={openRecords} />
          : <FinancialSummary report={metrics.data.financial} comparison={metrics.data.comparison} />}
      </div>
      <p className="text-xs text-platforma-subtle">{t("analyticsWorkspace.updated", { time: new Intl.DateTimeFormat(language, { dateStyle: "short", timeStyle: "short", timeZone: business.timezone }).format(new Date(metrics.data.generated_at)) })} · {metrics.data.period.timezone}</p>
    </> : null}
    <Dialog title={detail?.selection.title || t("appointments.title")} open={Boolean(detail && detail.context === context && (!metrics.error || retainReport))} onClose={() => setDetail(null)} size="lg">
      {detail && detail.context === context && (!metrics.error || retainReport) ? ("kind" in detail.selection
        ? <CrmEntityDetails key={JSON.stringify(detail)} business={business} userId={userId} selection={detail.selection} />
        : <RecordDetails key={JSON.stringify(detail)} business={business} userId={userId} selection={detail.selection} />) : null}
    </Dialog>
    <Dialog title={t("exportHistory.title")} open={historyOpen} onClose={() => setHistoryOpen(false)} size="lg">
      {historyOpen ? <ExportHistory business={business} userId={userId} /> : null}
    </Dialog>
    {periodOpen && <DatePickerPanel anchor={periodAnchor} label={t("analyticsWorkspace.period")} value={{ from: start, to: end }} today={today} onApply={applyPeriod} onClose={closePeriod} validate={validPeriod} validationMessage={t("analyticsWorkspace.periodLimit", { days: maxDays })} />}
    <Dialog title={t("analyticsWorkspace.method")} open={help} onClose={() => setHelp(false)} size="sm">
      <dl className="space-y-4 text-sm">{["period", "recordCompletion", "noShow", "history", "money", "comparison"].map(key => <div key={key}><dt className="font-bold">{t(`analyticsWorkspace.method.${key}`)}</dt><dd className="mt-1 leading-6 text-platforma-subtle">{t(`analyticsWorkspace.method.${key}Text`)}</dd></div>)}</dl>
    </Dialog>
  </>;
  if (active === "finance") return <FinanceLayout page="analytics">
    <FinanceScreen title={t("fin.analytics")} testId="analytics-workspace" scope={{ start, end }} actions={toolbar}>
      {navigation}
      {sectionFailure ?? body}
    </FinanceScreen>
  </FinanceLayout>;
  if (sectionFailure) return sectionFailure;
  return <CrmListWorkspace title={t("analytics.title")} testId="analytics-workspace">
    <div className="flex min-w-0 flex-wrap items-center justify-between gap-2 border-b border-platforma-border pb-2">
      {navigation}{toolbar}
    </div>
    {body}
  </CrmListWorkspace>;
}
