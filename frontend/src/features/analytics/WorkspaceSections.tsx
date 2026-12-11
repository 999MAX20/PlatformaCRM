import { ArrowUpRight, ChevronDown, ChevronRight, Search } from "lucide-react";
import { useState, type ReactNode } from "react";
import { Link } from "react-router";
import { Button } from "../../components/ui/Button";
import { Card, CardHeader, Surface } from "../../components/ui/Card";
import { Input } from "../../components/ui/Input";
import { Select } from "../../components/ui/Select";
import { ForbiddenState } from "../../components/ui/StateViews";
import { dateInTimeZone, formatMoney } from "../../lib/format";
import { useI18n } from "../../lib/i18n";
import type { WorkspaceEntitySelection } from "../../types/analyticsWorkspace";
import { RecordMetric, type ReportProps } from "./Comparison";
import { includePreviousGroups } from "./comparisonValues";
import { MetricsTable } from "./MetricsTable";

export function MetricValue({ value, percent = false }: { value: number | null; percent?: boolean }) {
  const { language } = useI18n();
  return <>{value === null ? "—" : `${new Intl.NumberFormat(language).format(value)}${percent ? "%" : ""}`}</>;
}

export function ReportTable({ title, columns, rows }: { title: string; columns: string[]; rows: ReactNode[][] }) {
  const { t } = useI18n();
  return <Card className="min-w-0 overflow-hidden"><CardHeader><h2 className="text-base font-bold">{title}</h2></CardHeader>
    {rows.length ? <div className="overflow-x-auto" tabIndex={0} role="region" aria-label={title}>
      <table className="w-full text-left text-[13px] tabular-nums"><caption className="sr-only">{title}</caption>
        <thead className="bg-surface-muted text-xs text-platforma-subtle"><tr>{columns.map((column, i) => <th key={i} scope="col" className={`whitespace-nowrap px-4 py-3 font-semibold ${i ? "text-right" : "text-left"}`}>{column}</th>)}</tr></thead>
        <tbody className="divide-y divide-platforma-border">{rows.map((row, i) => <tr key={i} className="hover:bg-surface-hover">{row.map((cell, j) => j === 0
          ? <th key={j} scope="row" className="min-w-36 px-4 py-3 font-semibold">{cell}</th>
          : <td key={j} className="whitespace-nowrap px-4 py-3 text-right">{cell}</td>)}</tr>)}</tbody>
      </table></div> : <p className="p-4 text-sm text-platforma-subtle">{t("analyticsWorkspace.empty")}</p>}
  </Card>;
}

const metrics = ["total", "completed", "cancelled", "no_show"] as const;
type Metric = typeof metrics[number];
const metricLabels: Record<Metric, string> = {
  total: "appointments.title", completed: "records.completed",
  cancelled: "records.cancelled", no_show: "records.no_show",
};
const serviceMetrics = ["total", "completed", "no_show"] as const;

function MetricSort<T extends Metric>({ value, onChange, options }: {
  value: T; onChange: (value: T) => void; options: readonly T[];
}) {
  const { t } = useI18n();
  return <Select aria-label={t("analyticsWorkspace.sort")} value={value} portal
    onChange={event => onChange(event.target.value as T)}
    options={options.map(metric => ({ value: metric, label: t(`analyticsWorkspace.sort.${metric}`) }))} />;
}

export function SourcesTable({ data, onRecords }: ReportProps) {
  const [sort, setSort] = useState<Metric>("total");
  const { t, language } = useI18n();
  if (!data.availability.appointments) return <ForbiddenState />;
  const previous = data.comparison?.available ? data.comparison.record_sources : [];
  const comparison = new Map(previous.map(row => [row.source, row]));
  const rows = includePreviousGroups(data.record_sources, previous, row => row.source, row => ({ ...row, total: 0, completed: 0, cancelled: 0, no_show: 0 }))
    .map(row => ({ ...row, label: t(`appointment.source.${row.source}`) }))
    .sort((left, right) => right[sort] - left[sort] || left.label.localeCompare(right.label, language));
  return <MetricsTable title={t("records.sources")} firstColumn={t("analyticsWorkspace.source")}
    columns={metrics.map(metric => ({ key: metric, label: t(metricLabels[metric]) }))}
    actions={rows.length > 0 && <MetricSort value={sort} onChange={setSort} options={metrics} />}
    testId="analytics-source-table"
    rows={rows.map(row => ({
      key: row.source, label: row.label,
      cells: metrics.map(metric => <RecordMetric data={data} onRecords={onRecords}
        label={`${row.label} · ${t(metricLabels[metric])}`} value={row[metric]} previous={comparison.get(row.source)?.[metric] ?? 0}
        filters={{ source: row.source, metric }} />),
    }))} />;
}

export function ServicesTable({ data, onRecords }: ReportProps) {
  const [search, setSearch] = useState("");
  const [sort, setSort] = useState<typeof serviceMetrics[number]>("total");
  const { t, language } = useI18n();
  if (!data.availability.appointments) return <ForbiddenState />;
  const previous = data.comparison?.available ? data.comparison.services : [];
  const comparison = new Map(previous.map(row => [row.service_id, row]));
  const query = search.trim().toLocaleLowerCase(language);
  const rows = includePreviousGroups(data.services, previous, row => row.service_id ?? "without-service", row => ({ ...row, total: 0, completed: 0, no_show: 0 }))
    .map(row => ({ ...row, label: row.service__name ?? t("leadForm.noService") }))
    .filter(row => row.label.toLocaleLowerCase(language).includes(query))
    .sort((left, right) => right[sort] - left[sort] || left.label.localeCompare(right.label, language));
  const hasServices = data.services.length > 0 || previous.length > 0;
  const number = new Intl.NumberFormat(language);
  return <MetricsTable title={t("analyticsWorkspace.services")} firstColumn={t("analyticsWorkspace.service")}
    columns={serviceMetrics.map(metric => ({ key: metric, label: t(metricLabels[metric]) }))}
    testId="analytics-service-table"
    actions={hasServices && <div className="flex min-w-0 flex-wrap items-center gap-2 max-sm:w-full">
      <div className="w-64 max-w-full max-sm:w-full">
        <Input type="search" value={search} aria-label={t("analyticsWorkspace.searchServices")} placeholder={t("analyticsWorkspace.searchServices")}
          leftIcon={<Search size={16} />} onChange={event => setSearch(event.target.value)} />
      </div>
      <MetricSort value={sort} onChange={setSort} options={serviceMetrics} />
    </div>}
    empty={query && hasServices ? <div className="flex flex-wrap items-center gap-2">
      <p>{t("common.noResults")}</p><Button variant="ghost" className="min-h-11" onClick={() => setSearch("")}>{t("common.clear")}</Button>
    </div> : undefined}
    rows={rows.map(row => ({
      key: row.service_id ?? "without-service", label: row.label,
      cells: serviceMetrics.map(metric => {
        const service = row.service_id === null ? { without_service: true as const } : { service: row.service_id };
        return <>
          <RecordMetric data={data} onRecords={onRecords}
            label={`${row.label} · ${t(metricLabels[metric])}`} value={row[metric]} previous={comparison.get(row.service_id)?.[metric] ?? 0}
            filters={{ ...service, metric }} />
          {metric !== "total" && row.total > 0 && <span className="block text-xs text-platforma-subtle">
            {t("analyticsWorkspace.metricFraction", { numerator: number.format(row[metric]), total: number.format(row.total) })}
          </span>}
        </>;
      }),
    }))} />;
}

export function TeamTable({ data, onRecords }: ReportProps) {
  const [view, setView] = useState<"period" | "now">("period");
  const { t } = useI18n();
  if (!data.team.available) return <ForbiddenState title={t("analytics.teamHidden")} />;
  const previous = new Map(data.comparison?.available ? data.comparison.team.map(row => [row.id, row]) : []);
  const period = view === "period";
  const columns = period
    ? [{ key: "appointments", label: t("appointments.title") }, { key: "completed", label: t("records.completed") }]
    : [{ key: "open", label: t("dashboard.openTasks") }, { key: "overdue", label: t("analytics.overdueTasks") },
      { key: "unanswered", label: t("analytics.unansweredConversations") }];
  return <div className="space-y-3">
    <div className="flex flex-wrap items-center gap-x-4 gap-y-1 text-sm text-platforma-subtle">
      <p className="font-medium">{t(`analyticsWorkspace.scope.${data.team.scope}`)}</p>
      {period ? <details className="group">
        <summary className="platforma-focus-ring flex min-h-8 cursor-pointer list-none items-center gap-1 rounded-control [&::-webkit-details-marker]:hidden">
          {t("analyticsWorkspace.teamCoverageTitle")} <ChevronDown className="group-open:rotate-180" size={14} aria-hidden="true" />
        </summary>
        <p className="pb-1.5">{t("analyticsWorkspace.teamCoverage")}</p>
      </details> : <p className="leading-5">{t("analyticsWorkspace.queueScope")}</p>}
    </div>
    <MetricsTable title={t("analytics.employees")} firstColumn={t("analyticsWorkspace.employee")}
      columns={columns} testId="analytics-team-table"
      actions={<div className="flex flex-wrap gap-1" role="group" aria-label={t("analyticsWorkspace.teamView")}>
        {(["period", "now"] as const).map(option => <Button key={option} variant={view === option ? "secondary" : "ghost"}
          className="min-h-11" aria-pressed={view === option} onClick={() => setView(option)}>
          {t(`analyticsWorkspace.teamView.${option}`)}
        </Button>)}
      </div>}
      rows={data.team.rows.map(row => ({
        key: row.id, label: row.name,
        cells: period ? (["appointments", "completed_appointments"] as const).map((key, index) => <RecordMetric
          data={data} onRecords={onRecords} label={`${row.name} · ${columns[index].label}`} value={row[key]} previous={previous.get(row.id)?.[key] ?? null}
          filters={{ responsible_user: row.id, metric: key === "appointments" ? "total" : "completed" }} />) : [
          <MetricValue value={row.open_tasks} />, <MetricValue value={row.overdue_tasks} />, <MetricValue value={row.unanswered} />,
        ],
      }))} />
  </div>;
}

export function Overview({ data, onRecords, onEntities, sourcesHref }: ReportProps & {
  sourcesHref: string; onEntities: (selection: WorkspaceEntitySelection) => void;
}) {
  const previous = data.comparison?.available ? data.comparison.appointments : null;
  const { t } = useI18n();
  const { appointments } = data;
  const statuses = appointments.by_status || {};
  const oldStatuses = previous?.by_status || {};
  const hasAppointments = data.availability.appointments;
  const statusRows = [
    { label: t("analyticsWorkspace.completed"), value: statuses.completed || 0, previous: oldStatuses.completed || 0, metric: "completed" as const },
    { label: t("analyticsWorkspace.planned"), value: (statuses.created || 0) + (statuses.confirmed || 0) + (statuses.rescheduled || 0), previous: (oldStatuses.created || 0) + (oldStatuses.confirmed || 0) + (oldStatuses.rescheduled || 0), metric: "planned" as const },
    { label: t("analyticsWorkspace.cancelled"), value: statuses.cancelled || 0, previous: oldStatuses.cancelled || 0, metric: "cancelled" as const },
    { label: t("analytics.noShow"), value: statuses.no_show || 0, previous: oldStatuses.no_show || 0, metric: "no_show" as const },
  ];
  const stats = [
    { label: t("appointments.title"), value: appointments.total, previous: previous?.total ?? null, metric: "total" as const },
    { label: t("records.completed"), value: appointments.completed, previous: previous?.completed ?? null, metric: "completed" as const,
      rate: { label: t("records.completionRate"), value: appointments.completion_rate, previous: previous?.completion_rate ?? null } },
    { label: t("analytics.noShow"), value: hasAppointments ? statuses.no_show ?? 0 : null, previous: previous?.by_status ? oldStatuses.no_show ?? 0 : null, metric: "no_show" as const,
      rate: { label: t("analytics.noShowRate"), value: appointments.no_show_rate, previous: previous?.no_show_rate ?? null } },
  ];
  const sourceTotals = new Map(data.comparison?.available ? data.comparison.record_sources.map(row => [row.source, row.total]) : []);
  const topSources = [...data.record_sources].sort((left, right) => right.total - left.total).filter(row => row.total > 0).slice(0, 5);
  const max = Math.max(1, ...statusRows.map(row => row.value));
  const attention = [
    { label: t("analytics.overdueTasks"), value: data.current.overdue_tasks, href: "/app/tasks?tab=all&bucket=overdue" },
    { label: t("analytics.unansweredConversations"), value: data.current.unanswered, href: "/app/conversations?status=open&unanswered=true" },
    { label: t("records.pendingResult"), value: data.current.pending_records, href: "/app/appointments?attention=pending_result" },
  ].filter(item => item.value !== null);
  return <div className="space-y-3" data-testid="analytics-overview">
    {hasAppointments ? <>
      <dl className="grid grid-cols-2 gap-2 sm:grid-cols-3">
        {stats.map(stat => <Surface as="div" key={stat.metric} padding="sm"
          className={stat.metric === "total" ? "max-sm:col-span-full" : "min-w-0"}>
          <dt className="text-sm font-medium text-platforma-subtle">{stat.label}</dt>
          <dd className="mt-1 flex flex-wrap items-start gap-x-5 gap-y-1">
            <span className="text-xl font-semibold tabular-nums text-platforma-ink">
              <RecordMetric data={data} onRecords={onRecords} label={stat.label} value={stat.value}
                previous={stat.previous} filters={{ metric: stat.metric }} />
            </span>
            {stat.rate && <span className="text-base font-medium tabular-nums text-platforma-ink">
              <RecordMetric data={data} onRecords={onRecords} label={stat.rate.label} value={stat.rate.value}
                previous={stat.rate.previous} filters={{ metric: stat.metric }} percent />
            </span>}
          </dd>
        </Surface>)}
      </dl>
      <div className="grid items-start gap-3 lg:grid-cols-2">
        <Card>
          <CardHeader><h2 className="font-semibold text-platforma-ink">{t("analyticsWorkspace.statusBreakdown")}</h2></CardHeader>
          <dl className="divide-y divide-platforma-border px-4">
            {statusRows.map(row => <div key={row.metric} className="grid grid-cols-[minmax(0,1fr)_9rem] items-center gap-2 py-1.5 text-sm">
              <dt className="grid min-w-0 items-center gap-2 sm:grid-cols-[minmax(0,1.1fr)_minmax(0,1fr)]">
                <span className="break-words">{row.label}</span>
                <span aria-hidden="true" className="h-1.5 overflow-hidden rounded-full bg-surface-muted">
                  <span className={`block h-full rounded-full ${row.metric === "no_show" ? "bg-platforma-danger" : "bg-brand-500"}`}
                    style={{ width: `${row.value / max * 100}%` }} />
                </span>
              </dt>
              <dd className="text-right font-semibold tabular-nums"><RecordMetric data={data} onRecords={onRecords} label={row.label}
                value={row.value} previous={row.previous} filters={{ metric: row.metric }} /></dd>
            </div>)}
          </dl>
        </Card>
        <Card>
          <CardHeader className="flex flex-wrap items-center justify-between gap-x-2 gap-y-1">
            <h2 className="font-semibold text-platforma-ink">{t("analyticsWorkspace.topSources")}</h2>
            <Link className="platforma-focus-ring inline-flex min-h-8 items-center gap-1 rounded-control text-sm text-brand-600 hover:underline" to={sourcesHref}>
              {t("analyticsWorkspace.allSources")}<ChevronRight size={15} aria-hidden="true" />
            </Link>
          </CardHeader>
          {topSources.length ? <dl className="divide-y divide-platforma-border px-4">
            {topSources.map(row => {
              const label = t(`appointment.source.${row.source}`);
              return <div className="flex items-center justify-between gap-2 py-1.5 text-sm" key={row.source}>
                <dt className="min-w-0 break-words">{label}</dt>
                <dd className="text-right font-semibold tabular-nums"><RecordMetric data={data} onRecords={onRecords}
                  label={label} value={row.total} previous={sourceTotals.get(row.source) ?? 0} filters={{ metric: "total", source: row.source }} /></dd>
              </div>;
            })}
          </dl> : <p className="p-4 text-sm text-platforma-subtle">{t("analyticsWorkspace.empty")}</p>}
        </Card>
      </div>
    </> : <ForbiddenState />}
    <OverviewComposition data={data} onRecords={onRecords} onEntities={onEntities} />
    {attention.length > 0 && <Card>
      <CardHeader>
        <h2 className="font-semibold text-platforma-ink">{t("analyticsWorkspace.attentionNow")}</h2>
        <p className="mt-1 text-xs text-platforma-subtle">{t("analyticsWorkspace.queueScope")}</p>
      </CardHeader>
      <ul className="divide-y divide-platforma-border">
        {attention.map(item => <li key={item.href}><Link to={item.href}
          className="platforma-focus-ring flex min-h-11 items-center gap-3 rounded-control px-4 py-2.5 text-sm hover:bg-surface-hover">
          <span className="min-w-0 flex-1">{item.label}</span>
          <span className="font-semibold tabular-nums"><MetricValue value={item.value} /></span><ArrowUpRight size={16} aria-hidden="true" />
        </Link></li>)}
      </ul>
    </Card>}
  </div>;
}

function OverviewComposition({ data, onRecords, onEntities }: ReportProps & {
  onEntities: (selection: WorkspaceEntitySelection) => void;
}) {
  const { t, language } = useI18n();
  const estimate = data.service_estimate;
  const receipts = data.financial.state === "available" ? data.financial.receipts : null;
  const { start, end } = data.period;
  const period = new URLSearchParams({ start, end });
  const canOpenCashflow = data.financial.source?.provider === "manual" && end <= dateInTimeZone(new Date(), data.period.timezone);
  const financeHref = canOpenCashflow ? `/app/finance/cashflow?${period}` : `?${period}&tab=finance`;
  const money = (value: string | null) => value === null ? "—" : formatMoney(value, data.financial.currency, language);
  const linkClass = "platforma-focus-ring min-h-8 rounded-control underline underline-offset-4";
  const label = t("analyticsWorkspace.serviceEstimate");
  const entities = [
    { kind: "converted_leads" as const, title: t("analyticsWorkspace.convertedLeads"), value: data.leads.converted },
    { kind: "won_deals" as const, title: t("analyticsWorkspace.wonDeals"), value: data.deals.won },
  ];
  return <Card>
    <CardHeader><h2 className="font-semibold">{t("analyticsWorkspace.reportComposition")}</h2></CardHeader>
    <dl className="divide-y divide-platforma-border px-4" data-testid="analytics-composition">
      {entities.filter(metric => metric.value !== null).map(metric => <div key={metric.kind} className="flex items-center justify-between gap-3 py-2 text-sm">
        <dt>{metric.title}</dt>
        <dd><button className={linkClass} type="button" aria-label={`${metric.title}: ${metric.value}`}
          onClick={() => onEntities({ kind: metric.kind, period: data.period, title: metric.title })}><MetricValue value={metric.value} /></button></dd>
      </div>)}
      {estimate && <div className="flex items-start justify-between gap-3 py-2 text-sm">
        <dt>{label}{estimate.unknown_prices > 0 && <p className="mt-1 text-platforma-subtle">{t("analyticsWorkspace.unknownServicePrices", { count: estimate.unknown_prices })}</p>}</dt>
        <dd>{data.appointments.completed ? <button className={linkClass} type="button" aria-label={`${label}: ${money(estimate.known_amount)}`}
          onClick={() => onRecords({ title: label, period: data.period, filters: { metric: "completed", service_estimate: true } })}>
          {money(estimate.known_amount)}</button> : "—"}</dd>
      </div>}
      <div className="flex items-center justify-between gap-3 py-2 text-sm">
        <dt>{t("financeCashflow.receipts")}</dt>
        <dd>{receipts === null ? "—" : <Link className={linkClass} to={financeHref}>{money(receipts)}</Link>}</dd>
      </div>
    </dl>
  </Card>;
}
