import { keepPreviousData, useMutation, useQuery } from "@tanstack/react-query";
import { useEffect, useState } from "react";
import { Link, useSearchParams } from "react-router";

import { saveCsv } from "../../api/analyticsExports";
import { normalizeAppError } from "../../api/appError";
import { financeSourceOperations, financeSourcesApi, type FinanceSourceFilters } from "../../api/financeSources";
import { CrmPagination } from "../../components/crm/CrmPagination";
import { usePageHeader } from "../../components/layout/PageHeaderContext";
import { Button } from "../../components/ui/Button";
import { Surface } from "../../components/ui/Card";
import { DateRangePicker, isCalendarDate } from "../../components/ui/DateRangePicker";
import { Select } from "../../components/ui/Select";
import { EmptyState, ErrorState, LoadingState } from "../../components/ui/StateViews";
import { StatusNotice } from "../../components/ui/StatusNotice";
import { useActiveBusiness } from "../../hooks/useBusiness";
import { dateInTimeZone, formatDateTime } from "../../lib/format";
import { useI18n } from "../../lib/i18n";
import type { Business, Id } from "../../types";
import { useAuth } from "../auth/AuthProvider";
import { integrationProviderCatalog } from "../integrations/config/providerCatalog";

const connectorStatuses = [
  "draft", "connected", "pending_request", "setup_required", "provider_configuring", "error", "disconnected",
  "needs_attention", "syncing", "failed", "deferred", "disabled", "expired_credentials",
];
const linkStyle = "platforma-focus-ring inline-flex min-h-11 items-center text-sm underline underline-offset-4";

export default function FinanceSourcesPage() {
  const { user } = useAuth();
  const { business, error, isLoading } = useActiveBusiness();
  if (isLoading) return <LoadingState scope="page" />;
  if (error) return <ErrorState error={error} />;
  if (!business || !user) return null;
  return <SourcesWorkspace business={business} user={user.id} key={`${business.id}:${user.id}`} />;
}

function SourcesWorkspace({ business, user }: { business: Business; user: Id }) {
  const { t, language } = useI18n();
  const { setPageHeader } = usePageHeader();
  const [params] = useSearchParams();
  const today = dateInTimeZone(new Date(), business.timezone);
  const [filters, setFilters] = useState<FinanceSourceFilters>(() => {
    const start = params.get("start") || "";
    const end = params.get("end") || "";
    if (isCalendarDate(start) && isCalendarDate(end) && start >= "0002-01-01" && start <= end && end <= today) {
      return { start, end };
    }
    const from = new Date(`${today}T12:00:00Z`);
    from.setUTCDate(from.getUTCDate() - 29);
    return { start: from.toISOString().slice(0, 10), end: today };
  });
  const [draft, setDraft] = useState(filters);
  const [page, setPage] = useState(1);
  const [pageSize, setPageSize] = useState(20);
  const report = useQuery({ queryKey: ["finance-sources", business.id, user, filters],
    queryFn: ({ signal }) => financeSourcesApi.report(business.id, filters, signal),
    retry: false, gcTime: 0, refetchOnWindowFocus: false, placeholderData: keepPreviousData,
  });
  const download = useMutation({ mutationFn: async (revision: string) => {
    const blob = await financeSourcesApi.export(business.id, filters, revision);
    saveCsv(blob, `finance-sources-${filters.start}-${filters.end}.csv`);
  }});
  useEffect(() => {
    setPageHeader({ title: t("financeSources.title") });
    return () => setPageHeader(null);
  }, [setPageHeader, t]);
  if (report.error && ["permission", "authentication"].includes(normalizeAppError(report.error).category)) {
    return <ErrorState error={report.error} />;
  }
  const valid = isCalendarDate(draft.start) && isCalendarDate(draft.end) && draft.start >= "0002-01-01" &&
    draft.start <= draft.end && draft.end <= today;
  const data = report.isPlaceholderData || report.error ? undefined : report.data;
  const providerLabel = (provider: string) => {
    const item = integrationProviderCatalog.find(item => item.provider === provider);
    return item ? t(item.fallbackLabelKey) : provider;
  };
  const statusLabel = (status: string) => {
    if (status === "running" || status === "succeeded") return t(`integrations.status.${status}`);
    if (status === "deferred") return t("financeSources.deferred");
    return t(`status.${status}`);
  };
  const time = (value: string | null) => value ? formatDateTime(value, business.timezone, true, language) : "—";
  const rows = data?.rows.slice((page - 1) * pageSize, page * pageSize) || [];
  return <section className="min-w-0 space-y-4" data-testid="finance-sources">
    <h1 className="text-xl font-semibold lg:sr-only">{t("financeSources.title")}</h1>
    <div className="flex flex-wrap gap-4">
      <Link className={linkStyle} to="/app/analytics?tab=finance">{t("analyticsWorkspace.finance")}</Link>
      <Link className={linkStyle} to="/app/integrations">{t("nav.integrations")}</Link>
      <Link className={linkStyle} to="/app/finance/settings/tariffs">{t("bankTariff.title")}</Link>
    </div>
    <Surface as="section" padding="md" className="space-y-3">
      <form className="grid items-end gap-3 md:grid-cols-2 xl:grid-cols-[minmax(0,1.2fr)_repeat(3,minmax(0,1fr))_auto]"
        onSubmit={event => {
          event.preventDefault();
          if (!valid) return;
          setPage(1);
          download.reset();
          if (draft.start === filters.start && draft.end === filters.end && draft.provider === filters.provider
            && draft.status === filters.status && draft.operation === filters.operation) void report.refetch();
          else setFilters(draft);
        }}>
        <DateRangePicker label={t("analyticsWorkspace.period")} today={today} max={today} allowClear={false}
          value={{ from: draft.start, to: draft.end }} onChange={({ from, to }) => setDraft({ ...draft, start: from, end: to })} />
        <Select label={t("financeSources.provider")} value={draft.provider || ""}
          options={[{ value: "", label: t("common.all") }, ...(report.data?.providers || []).map(value => ({
            value, label: providerLabel(value),
          }))]} onChange={event => setDraft({ ...draft, provider: event.target.value || undefined })} />
        <Select label={t("financeSources.connection")} value={draft.status || ""}
          options={[{ value: "", label: t("common.all") }, ...connectorStatuses.map(value => ({ value, label: statusLabel(value) }))]}
          onChange={event => setDraft({ ...draft, status: event.target.value || undefined })} />
        <Select label={t("financeSources.operation")} value={draft.operation ?? ""}
          options={[{ value: "", label: t("common.all") }, ...financeSourceOperations.map(value => ({
            value, label: t(`financeSources.operations.${value}`),
          }))]}
          onChange={event => setDraft({ ...draft, operation: (event.target.value || undefined) as FinanceSourceFilters["operation"] })} />
        <Button type="submit" isLoading={report.isFetching} disabled={!valid || download.isPending}>{t("financeSources.show")}</Button>
      </form>
    </Surface>
    {report.isFetching && !data && <LoadingState />}
    {report.error && <ErrorState error={report.error} />}
    {data && <>
      <Surface as="section" padding="md" className="space-y-2">
        <div className="flex flex-wrap items-start justify-between gap-3">
          <div className="space-y-1">
            <h2 className="font-semibold">{t("financeSources.coverage")}</h2>
            <p>{t(`financeSources.accounting.${data.accounting.state}`)}</p>
            {data.accounting.reason && <p className="text-sm text-platforma-subtle">{t(`finance.reason.${data.accounting.reason}`)}</p>}
            {data.accounting.verified_at && <p className="text-sm">{t("financeSources.verifiedAt")} {time(data.accounting.verified_at)}</p>}
          </div>
          <Button variant="secondary" isLoading={download.isPending}
            disabled={report.isFetching || normalizeAppError(download.error).status === 409}
            onClick={() => download.mutate(data.revision)}>{t("financeCashflow.export")}</Button>
        </div>
        {download.error && (normalizeAppError(download.error).status === 409
          ? <StatusNotice tone="warning" title={t("financeBalances.changed")} />
          : <ErrorState error={download.error} />)}
      </Surface>
      {rows.length === 0 ? <EmptyState title={t("financeSources.empty")} /> :
        <ul className="space-y-3">{rows.map(row => <li key={row.id}>
          <Surface padding="md" className="space-y-3">
            <div className="flex flex-wrap items-center justify-between gap-2">
              <h2 className="break-words font-semibold">{row.name}</h2>
              {row.id === data.selected_connector && <p className="text-sm">{t("financeSources.selected")}</p>}
            </div>
            <dl className="grid gap-3 text-sm sm:grid-cols-2 xl:grid-cols-4">
              <div><dt className="text-platforma-subtle">{t("financeSources.provider")}</dt><dd>{providerLabel(row.provider)}</dd></div>
              <div><dt className="text-platforma-subtle">{t("financeSources.connection")}</dt><dd>{statusLabel(row.status)}</dd></div>
              <div><dt className="text-platforma-subtle">{t("financeSources.health")}</dt>
                <dd>{row.health_status ? statusLabel(row.health_status) : "—"}</dd><dd>{time(row.health_at)}</dd></div>
              <div><dt className="text-platforma-subtle">{t("financeSources.sync")}</dt>
                <dd>{row.sync_status ? statusLabel(row.sync_status) : "—"}</dd>
                <dd>{t("financeSources.lastSync")} {time(row.sync_at)}</dd>
                {row.pending && <dd>{t("financeSources.pending")}</dd>}</div>
            </dl>
          </Surface>
        </li>)}</ul>}
      {data.rows.length > 10 && <CrmPagination compact shown={rows.length} total={data.rows.length} page={page}
        pageSize={pageSize} onPageChange={setPage} onPageSizeChange={setPageSize}
        previousLabel={t("pagination.previous")} nextLabel={t("pagination.next")} />}
    </>}
  </section>;
}
