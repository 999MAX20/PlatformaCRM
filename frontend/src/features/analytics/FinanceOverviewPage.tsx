import { keepPreviousData, useMutation, useQuery } from "@tanstack/react-query";
import { useEffect, useState } from "react";
import { Link, useSearchParams } from "react-router";

import { analyticsApi } from "../../api/analytics";
import { analyticsExports } from "../../api/analyticsExports";
import { normalizeAppError } from "../../api/appError";
import { usePageHeader } from "../../components/layout/PageHeaderContext";
import { Button } from "../../components/ui/Button";
import { Surface } from "../../components/ui/Card";
import { DateRangePicker, isCalendarDate } from "../../components/ui/DateRangePicker";
import { Select } from "../../components/ui/Select";
import { EmptyState, ErrorState, LoadingState } from "../../components/ui/StateViews";
import { StatusNotice } from "../../components/ui/StatusNotice";
import { useActiveBusiness } from "../../hooks/useBusiness";
import { dateInTimeZone, formatDate } from "../../lib/format";
import { useI18n } from "../../lib/i18n";
import { getPermissionScope } from "../../lib/permissions";
import type { Business, Id } from "../../types";
import type { FinanceOverviewFilters, FinanceOverviewMetricKey, FinanceOverviewReport } from "../../types/analyticsWorkspace";
import { useAuth } from "../auth/AuthProvider";
import { exactFinanceAmounts } from "./financeAmounts";

const linkStyle = "platforma-focus-ring inline-flex min-h-11 items-center text-sm underline underline-offset-4";
const cardLabels: Record<FinanceOverviewMetricKey, string> = {
  receipts: "financeCashflow.receipts", refunds: "financeCashflow.refunds", net: "financeCashflow.net",
  accruals: "financeOverview.accruals", receivables: "financeBalances.receivables", advances: "financeBalances.advances",
  material_costs: "financeMaterialCosts.title", margin: "financeOverview.margin",
};

export default function FinanceOverviewPage() {
  const { user } = useAuth();
  const { business, error, isLoading } = useActiveBusiness();
  if (isLoading) return <LoadingState scope="page" />;
  if (error) return <ErrorState error={error} />;
  if (!business || !user) return null;
  const canCheckHistory = getPermissionScope(user, business.id, "payments", "manage") === "business";
  return <FinanceOverviewWorkspace business={business} userId={user.id} canCheckHistory={canCheckHistory}
    key={`${business.id}:${user.id}`} />;
}

function FinanceOverviewWorkspace({ business, userId, canCheckHistory }: { business: Business; userId: Id; canCheckHistory: boolean }) {
  const { t } = useI18n();
  const { setPageHeader } = usePageHeader();
  const [params] = useSearchParams();
  const today = dateInTimeZone(new Date(), business.timezone);
  const [filters, setFilters] = useState<FinanceOverviewFilters>(() => {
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
  const report = useQuery({
    queryKey: ["finance-overview", business.id, userId, filters],
    queryFn: ({ signal }) => analyticsApi.financeOverview(business.id, filters, signal),
    retry: false, gcTime: 0, refetchOnWindowFocus: false, placeholderData: keepPreviousData,
  });
  const download = useMutation({
    mutationFn: (revision: string) => analyticsExports.financeOverview(business.id, filters, revision),
  });
  useEffect(() => {
    setPageHeader({ title: t("financeOverview.title") });
    return () => setPageHeader(null);
  }, [setPageHeader, t]);
  if (report.error && ["permission", "authentication"].includes(normalizeAppError(report.error).category)) {
    return <ErrorState error={report.error} />;
  }
  const valid = isCalendarDate(draft.start) && isCalendarDate(draft.end) &&
    draft.start >= "0002-01-01" && draft.start <= draft.end && draft.end <= today;
  const data = report.isPlaceholderData || report.error ? undefined : report.data;
  return <section className="min-w-0 space-y-4" data-testid="finance-overview">
    <h1 className="text-xl font-semibold lg:sr-only">{t("financeOverview.title")}</h1>
    <div className="flex flex-wrap items-center gap-4">
      <Link className={linkStyle} to="/app/analytics?tab=finance">{t("analyticsWorkspace.finance")}</Link>
      <Link className={linkStyle} to="/app/finance/accounts">{t("financeAccounts.title")}</Link>
      <Link className={linkStyle} to="/app/finance/budgets">{t("budget.title")}</Link>
      <Link className={linkStyle} to="/app/finance/payables">{t("payablesPreview.title")}</Link>
      <Link className={linkStyle} to={`/app/finance/profit-loss?${new URLSearchParams({
        start: filters.start, end: filters.end, ...(filters.branch ? { branch: filters.branch } : {}),
      })}`}>{t("profitLoss.title")}</Link>
      {canCheckHistory && <Link className={linkStyle} to="/app/finance/migration">{t("financeMigration.title")}</Link>}
    </div>
    <Surface as="section" padding="md" className="space-y-3">
      <p className="text-sm text-platforma-subtle">{t("financeOverview.scope")}</p>
      <form className="grid items-end gap-3 md:grid-cols-[minmax(0,1.2fr)_minmax(0,1fr)_auto]"
        onSubmit={event => {
          event.preventDefault();
          if (!valid) return;
          download.reset();
          if (draft.start === filters.start && draft.end === filters.end && draft.branch === filters.branch) void report.refetch();
          else setFilters(draft);
        }}>
        <DateRangePicker label={t("analyticsWorkspace.period")} today={today} max={today} allowClear={false}
          value={{ from: draft.start, to: draft.end }} onChange={({ from, to }) => setDraft({ ...draft, start: from, end: to })} />
        <Select label={t("financeReconciliation.branch")} value={draft.branch || ""}
          options={[{ value: "", label: t("branches.all") }, ...(report.data?.branches || []).map(branch => ({
            value: branch.id, label: branch.name,
          }))]} onChange={event => setDraft({ ...draft, branch: event.target.value || undefined })} />
        <Button type="submit" isLoading={report.isFetching} disabled={!valid || download.isPending}>{t("financeOverview.show")}</Button>
      </form>
    </Surface>
    {report.isFetching && !data && <LoadingState />}
    {report.error && <ErrorState error={report.error} />}
    {data && <>
      <div className="flex flex-wrap items-center justify-end">
        <Button variant="secondary" isLoading={download.isPending}
          disabled={report.isFetching || normalizeAppError(download.error).status === 409}
          onClick={() => download.mutate(data.revision)}>{t("financeCashflow.export")}</Button>
      </div>
      {download.error && (normalizeAppError(download.error).status === 409
        ? <StatusNotice tone="warning" title={t("financeBalances.changed")} />
        : <ErrorState error={download.error} />)}
      <OverviewFigures data={data} />
    </>}
  </section>;
}

function OverviewFigures({ data }: { data: FinanceOverviewReport }) {
  const { t, language } = useI18n();
  const { money } = exactFinanceAmounts(language);
  const period = new URLSearchParams({ start: data.start, end: data.end });
  const balancePeriod = new URLSearchParams({ as_of: data.end });
  if (data.branch !== null) {
    period.set("branch", String(data.branch));
    balancePeriod.set("branch", String(data.branch));
  }
  const sources: Partial<Record<FinanceOverviewMetricKey, { to: string; label: string }>> = {
    receipts: { to: `/app/finance/cashflow?${period}`, label: "financeCashflow.title" },
    refunds: { to: `/app/finance/cashflow?${period}`, label: "financeCashflow.title" },
    net: { to: `/app/finance/cashflow?${period}`, label: "financeCashflow.title" },
    accruals: { to: "/app/finance/periods", label: "financePeriods.title" },
    receivables: { to: `/app/finance/receivables?${balancePeriod}`, label: "financeOverview.report" },
    advances: { to: `/app/finance/advances?${balancePeriod}`, label: "financeOverview.report" },
    material_costs: { to: `/app/finance/costs?${period}`, label: "financeOverview.report" },
  };
  const scale = Math.max(1, ...data.cash_groups.map(group => Math.abs(Number(group.net))));
  return <>
    <dl className="grid gap-3 sm:grid-cols-2 xl:grid-cols-4">
      {(Object.keys(cardLabels) as FinanceOverviewMetricKey[]).map(key => {
        const metric = data.metrics[key];
        const source = sources[key];
        return <Surface key={key} padding="md" className="min-w-0 space-y-2">
          <dt className="font-semibold">{t(cardLabels[key])}</dt>
          <dd className="break-words text-lg font-semibold tabular-nums">{money(metric.amount)}</dd>
          <dd className="text-sm text-platforma-subtle">{t(`financeOverview.${metric.state}`)}</dd>
          {(key === "receivables" || key === "advances") && <dd className="text-sm text-platforma-subtle">
            {t("financeOverview.asOf", { date: formatDate(data.end, "UTC", language) })}</dd>}
          {!!metric.unknown && <dd className="text-sm">{t("financeOverview.unknown", { count: metric.unknown })}</dd>}
          {metric.state !== "access_limited" && source && <dd><Link className={linkStyle} to={source.to}>{t(source.label)}</Link></dd>}
        </Surface>;
      })}
    </dl>
    <Surface as="section" padding="md" className="space-y-3">
      <h2 className="font-semibold">{t("financeOverview.monthly")}</h2>
      {data.cash_groups.length === 0 ? <EmptyState title={t(data.metrics.net.state === "too_many"
        ? "financeOverview.too_many" : "financeCashflow.empty")} /> :
        <ul className="divide-y divide-platforma-border">
          {data.cash_groups.map(group => <li key={group.date} className="space-y-2 py-3">
            <div className="flex flex-wrap justify-between gap-2">
              <p>{new Intl.DateTimeFormat(language, { month: "short", year: "numeric", timeZone: "UTC" }).format(new Date(group.date))}</p>
              <p className="break-words font-semibold tabular-nums">{money(group.net)}</p>
            </div>
            <div aria-hidden className="h-2 overflow-hidden rounded-full bg-surface-muted">
              <div className={Number(group.net) < 0 ? "h-full rounded-full bg-red-600" : "h-full rounded-full bg-brand-600"}
                style={{ width: `${Math.abs(Number(group.net)) / scale * 100}%` }} />
            </div>
            <p className="text-sm text-platforma-subtle">
              {t("financeCashflow.receipts")} {money(group.receipts)} · {t("financeCashflow.refunds")} {money(group.refunds)}
            </p>
          </li>)}
        </ul>}
    </Surface>
  </>;
}
