import { useSectionQueryFailure } from "../../components/ui/SectionReadFailure";
import { CalendarDays } from "lucide-react";
import { calendarText } from "../../components/ui/calendarText";
import { useQuery } from "@tanstack/react-query";
import { useRef, useState } from "react";
import { Link, useLocation } from "react-router";
import { platformApi } from "../../api/platform";
import { normalizeAppError } from "../../api/appError";
import { Button } from "../../components/ui/Button";
import { Card } from "../../components/ui/Card";
import { Input } from "../../components/ui/Input";
import { Select } from "../../components/ui/Select";
import { DatePickerPanel } from "../../components/ui/DateRangePicker";
import { LoadingState, EmptyState } from "../../components/ui/StateViews";
import { StatusNotice } from "../../components/ui/StatusNotice";
import { CrmPagination } from "../../components/crm/CrmPagination";
import { useDebouncedValue } from "../../hooks/useDebouncedValue";
import { useI18n } from "../../lib/i18n";
import type { OperationFilters, OperationSource } from "../../types/platformOperations";
import { incidentPath } from "../support/SupportIncidents";
import { PlatformLoadError, platformDate, valueOrUnknown } from "./PlatformData";

export function OperationsWorklist({ section, params, update }: {
  section: "incidents" | "connectors" | "history"; params: URLSearchParams;
  update: (values: Record<string, string>) => void;
}) {
  const { t, language } = useI18n();
  const location = useLocation();
  const search = params.get("search") || "";
  const needle = useDebouncedValue(search, 250);
  const history = section === "history", incidents = section === "incidents";
  const source: OperationSource = history ? (["automations", "integrations", "webhooks"].find(value => value === params.get("source")) as OperationSource || "automations") : section;
  const page = Math.max(1, Math.floor(Number(params.get("page")) || 1));
  const pageSize = [10, 20, 30, 50, 100].includes(Number(params.get("page_size"))) ? Number(params.get("page_size")) : 20;
  const today = new Date().toISOString().slice(0, 10);
  const defaultStart = new Date(`${today}T00:00:00Z`); defaultStart.setUTCDate(defaultStart.getUTCDate() - 29);
  const from = params.get("date_from") || defaultStart.toISOString().slice(0, 10), to = params.get("date_to") || today;
  const [periodOpen, setPeriodOpen] = useState(false);
  const periodAnchor = useRef<HTMLButtonElement>(null);
  const closePeriod = (restore = true) => { setPeriodOpen(false); if (restore) periodAnchor.current?.focus(); };
  const filters: OperationFilters = { source, search: needle, page, page_size: pageSize,
    ...(params.get("business") ? { business: Number(params.get("business")) } : {}),
    ...(incidents ? { component: params.get("component") || undefined, freshness: params.get("freshness") || undefined } : {}),
    ...(history ? { date_from: from, date_to: to } : {}) };
  const result = useQuery({ queryKey: ["platform-worklist", filters], queryFn: () => platformApi.operationsWorklist(filters), refetchInterval: 30_000 });
  const sectionFailure = useSectionQueryFailure(result, "/platform");
  if (sectionFailure) return sectionFailure;
  const forbidden = result.isError && !["offline", "temporary", "provider", "rate_limit", "internal"].includes(normalizeAppError(result.error).category);
  const data = forbidden ? undefined : result.data;
  return <div className="space-y-4">
    <div className="flex flex-wrap items-center gap-3 [&>label]:w-full sm:[&>label]:w-auto">
      {params.get("business") && <p className="text-sm">{t("platform.merchants.merchant")} #{params.get("business")}</p>}
      <Input pageSearch aria-label={t("operationsWorkspace.search")} placeholder={t("operationsWorkspace.search")} value={search} onChange={event => update({ search: event.target.value, business: "", page: "" })} />
      {incidents && <>
        <Select aria-label={t("supportIncidents.source")} value={params.get("component") || ""} onChange={event => update({ component: event.target.value, page: "" })} options={[{ value: "", label: t("operationsWorkspace.allComponents") }, ...["automations", "notifications", "exports", "files"].map(value => ({ value, label: t(`serviceStatus.component.${value}`) }))]} />
        <Select aria-label={t("operationsWorkspace.freshness")} value={params.get("freshness") || ""} onChange={event => update({ freshness: event.target.value, page: "" })} options={["", "fresh", "unknown"].map(value => ({ value, label: t(`operationsWorkspace.${value || "allObservations"}`) }))} />
      </>}
      {history && <>
        <Select aria-label={t("operationsWorkspace.source")} value={source} onChange={event => update({ source: event.target.value, page: "" })} options={["automations", "integrations", "webhooks"].map(value => ({ value, label: t(`operationsWorkspace.${value}`) }))} />
        <Button ref={periodAnchor} data-calendar-trigger type="button" variant="secondary" className="min-h-11 w-[272px] max-w-full justify-between gap-2" title="UTC" onClick={() => setPeriodOpen(current => !current)} aria-haspopup="dialog" aria-expanded={periodOpen} aria-label={t("operationsWorkspace.period")}><span>{calendarText(from)} – {calendarText(to)}</span><CalendarDays size={18} className="shrink-0" /></Button>
      </>}
      <Button className="sm:ml-auto" variant="secondary" onClick={() => result.refetch()} isLoading={result.isFetching}>{t("common.refresh")}</Button>
      {(search || params.get("business") || params.get("component") || params.get("freshness") || params.get("date_from") || params.get("date_to")) && <Button variant="ghost" onClick={() => update({ search: "", business: "", component: "", freshness: "", date_from: "", date_to: "", page: "" })}>{t("tasks.resetFilters")}</Button>}
    </div>
    {result.isError && <PlatformLoadError error={result.error} message={t("platform.operations.error")} onRetry={() => result.refetch()} />}
    {result.isError && page > 1 && <Button variant="secondary" onClick={() => update({ page: "" })}>{t("pagination.previous")} · 1</Button>}
    {result.isPending ? <LoadingState scope="page" /> : data && <>
      {!!data.unavailable_sources.length && <StatusNotice compact tone="warning" title={t("platform.workspace.partial")} />}
      <div className="flex flex-wrap items-center justify-between gap-2">
        <h2 className="text-base font-semibold">{t(`operationsWorkspace.${incidents ? "backgroundEpisodes" : history ? "recordedFailures" : "connectors"}`)}</h2>
        <div className="flex flex-wrap items-center gap-3"><p className="text-xs text-platforma-subtle">{t("operationsWorkspace.updated", { time: platformDate(data.generated_at, language) })}</p><p className="text-sm tabular-nums" data-testid="operations-count">{t("operationsWorkspace.count", { count: valueOrUnknown(data.count) })}</p></div>
      </div>
      {data.count == null ? <EmptyState title={t("platform.workspace.unknown")} /> : !data.results.length ? <EmptyState title={t("operationsWorkspace.empty")} /> : <Card variant="outlined">
        <table className="block w-full text-left text-sm md:table" data-testid="operations-table">
          <thead className="sr-only border-b border-platforma-border bg-surface-muted text-xs md:not-sr-only md:table-header-group"><tr>{["platform.merchants.merchant", "operationsWorkspace.source", "operationsWorkspace.observation", "operationsWorkspace.time", "operationsWorkspace.actions"].map(key => <th scope="col" key={key} className="px-4 py-3 font-medium">{t(key)}</th>)}</tr></thead>
          <tbody className="block md:table-row-group">{data.results.map(row => <tr key={row.id} data-testid="operations-row" className="grid grid-cols-2 gap-y-2 border-b border-platforma-border py-3 last:border-0 hover:bg-surface-hover md:table-row">
            <td className="col-span-2 min-w-0 px-4 py-2 align-top md:py-3">{row.business_id ? <Link state={{ returnTo: location.pathname+location.search }} to={`/platform/merchants/${row.business_id}`} className="platforma-focus-ring break-words font-semibold text-brand-700">{row.business_name} · #{row.business_id}</Link> : t("platform.operations.noBusiness")}</td>
            <td className="min-w-0 break-words px-4 py-3 align-top"><p>{row.component ? t(`serviceStatus.component.${row.component}`) : row.provider ? (t(`clinicCrm.value.${row.provider}`) === `clinicCrm.value.${row.provider}` ? row.provider : t(`clinicCrm.value.${row.provider}`)) : row.kind}</p><p className="mt-1 text-xs text-platforma-subtle">#{incidents ? row.episode : row.id}{row.provider && row.kind ? ` · ${row.kind}` : ""}</p></td>
            <td className="min-w-0 px-4 py-3 align-top"><span className={row.status === "unknown" ? "text-platforma-subtle" : ["error", "failed", "expired_credentials"].includes(row.status) ? "text-platforma-danger" : "text-platforma-warning"}>{t(incidents ? `platform.workspace.service.${row.status}` : `operationsWorkspace.status.${row.status}`)}</span>{incidents && <p className="mt-1 text-xs">{t("serviceStatus.platform.overdue", { count: row.affected_count ?? 0 })}</p>}{row.attempts !== undefined && <p className="mt-1 text-xs">{t("operationsWorkspace.attempts", { count: row.attempts })}</p>}</td>
            <td className="min-w-0 px-4 py-2 align-top text-xs md:py-3">{incidents && <p>{t("supportIncidents.started")}: {platformDate(row.started_at, language)}</p>}<p className="mt-1 text-platforma-subtle">{incidents && `${t("supportIncidents.observed")}: `}{platformDate(row.observed_at || row.occurred_at, language)}</p></td>
            <td className="col-span-2 min-w-0 px-4 py-2 align-top md:py-3">{row.business_id && (incidents ? <Link state={{ returnTo: location.pathname+location.search }} className="platforma-focus-ring inline-flex min-h-10 items-center text-brand-700" to={incidentPath(row.business_id, row.component!, row.episode!)}>{t("supportIncidents.open")} · {t("operationsWorkspace.linkedCases", { count: valueOrUnknown(row.linked_cases) })}</Link> : <Link className="platforma-focus-ring inline-flex min-h-10 items-center text-brand-700" to={`/platform/support?business=${row.business_id}`}>{t("supportCases.title")}</Link>)}</td>
          </tr>)}</tbody>
        </table>
        <CrmPagination compact shown={data.results.length} total={data.count} page={page} pageSize={pageSize} onPageChange={value => update({ page: String(value) })} onPageSizeChange={value => update({ page_size: String(value), page: "" })} previousLabel={t("pagination.previous")} nextLabel={t("pagination.next")} />
      </Card>}
    </>}
    {periodOpen && <DatePickerPanel anchor={periodAnchor} label={t("operationsWorkspace.period")} value={{ from, to }} today={today} max={today}
      validate={draft => (Date.parse(draft.to) - Date.parse(draft.from)) / 86400000 <= 365}
      validationMessage={t("analyticsWorkspace.periodLimit", { days: 366 })}
      onApply={draft => { update({ date_from: draft.from, date_to: draft.to, page: "" }); closePeriod(); }} onClose={closePeriod} />}
  </div>;
}
