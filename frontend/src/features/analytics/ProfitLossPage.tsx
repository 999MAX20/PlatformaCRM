import { keepPreviousData, useMutation, useQuery } from "@tanstack/react-query";
import { useEffect, useState } from "react";
import { Link, useSearchParams } from "react-router";
import { saveCsv } from "../../api/analyticsExports";
import { normalizeAppError } from "../../api/appError";
import { profitLossApi, profitLossLines, type ProfitLossFilters, type ProfitLossPeriod } from "../../api/profitLoss";
import { usePageHeader } from "../../components/layout/PageHeaderContext";
import { Button } from "../../components/ui/Button";
import { Surface } from "../../components/ui/Card";
import { DateRangePicker, isCalendarDate } from "../../components/ui/DateRangePicker";
import { Select } from "../../components/ui/Select";
import { ErrorState, LoadingState } from "../../components/ui/StateViews";
import { StatusNotice } from "../../components/ui/StatusNotice";
import { useActiveBusiness } from "../../hooks/useBusiness";
import { dateInTimeZone, formatDate } from "../../lib/format";
import { useI18n } from "../../lib/i18n";
import type { Business, Id } from "../../types";
import { useAuth } from "../auth/AuthProvider";
import { exactFinanceAmounts } from "./financeAmounts";
import { TaxExampleDialog } from "./TaxExampleDialog";

const linkStyle = "platforma-focus-ring inline-flex min-h-11 items-center text-sm underline underline-offset-4";
const comparisonOptions = ["none", "previous", "custom"] as const;
type ComparisonOption = typeof comparisonOptions[number];
const resultViews = [
  { line: "operating_result", label: "profitLoss.beforeTax" },
  { line: "net_result", label: "profitLoss.afterTax" },
] as const;
type ResultLine = typeof resultViews[number]["line"];

function validRange(start: string, end: string, today: string) {
  return isCalendarDate(start) && isCalendarDate(end) && start >= "0002-01-01" && start <= end && end <= today;
}

export default function ProfitLossPage() {
  const { user } = useAuth();
  const { business, error, isLoading } = useActiveBusiness();
  const [params] = useSearchParams();
  if (isLoading) return <LoadingState scope="page" />;
  if (error) return <ErrorState error={error} />;
  if (!business || !user) return null;
  return <ProfitLossWorkspace key={`${business.id}:${user.id}:${params}`} business={business} user={user.id} />;
}

function ProfitLossWorkspace({ business, user }: { business: Business; user: Id }) {
  const { t } = useI18n();
  const { setPageHeader } = usePageHeader();
  const [params, setParams] = useSearchParams();
  const today = dateInTimeZone(new Date(), business.timezone);
  const [filters] = useState<ProfitLossFilters>(() => {
    const start = params.get("start") || "";
    const end = params.get("end") || "";
    const requestedBranch = params.get("branch") ?? "";
    const branch = /^[1-9]\d{0,18}$/.test(requestedBranch) ? requestedBranch : undefined;
    const compareMode = params.get("compare");
    const compareStart = params.get("compare_start") ?? "";
    const compareEnd = params.get("compare_end") ?? "";
    const custom = compareMode === "custom" && validRange(compareStart, compareEnd, today);
    const scope = {
      branch,
      compare: compareMode === "previous" || custom,
      ...(custom ? { compare_start: compareStart, compare_end: compareEnd } : {}),
    };
    if (validRange(start, end, today)) {
      return { ...scope, start, end };
    }
    const from = new Date(`${today}T12:00:00Z`);
    from.setUTCDate(from.getUTCDate() - 29);
    return { ...scope, start: from.toISOString().slice(0, 10), end: today };
  });
  const [draft, setDraft] = useState(filters);
  const [comparison, setComparison] = useState<ComparisonOption>(
    filters.compare_start ? "custom" : filters.compare ? "previous" : "none",
  );
  const [showTaxExample, setShowTaxExample] = useState(false);
  const resultPreference = `platforma.profit-loss.result:${business.id}:${user}`;
  const [resultLine, setResultLine] = useState<ResultLine>(() => {
    try {
      if (localStorage.getItem(resultPreference) === "net_result") return "net_result";
    } catch {
      // The report remains usable when the browser blocks local preferences.
    }
    return "operating_result";
  });
  const report = useQuery({ queryKey: ["finance-profit-loss", business.id, user, filters],
    queryFn: ({ signal }) => profitLossApi.report(business.id, filters, signal),
    retry: false, gcTime: 0, placeholderData: keepPreviousData });
  const download = useMutation({ mutationFn: async (revision: string) => {
    const file = await profitLossApi.export(business.id, filters, revision);
    saveCsv(file, `accrual-profit-loss-${filters.start}-${filters.end}.csv`);
  }});
  useEffect(() => {
    setPageHeader({ title: t("profitLoss.title") });
    return () => setPageHeader(null);
  }, [setPageHeader, t]);
  if (report.error && ["permission", "authentication"].includes(normalizeAppError(report.error).category)) {
    return <ErrorState error={report.error} />;
  }
  const valid = validRange(draft.start, draft.end, today)
    && (comparison !== "custom" || validRange(draft.compare_start ?? "", draft.compare_end ?? "", today));
  const data = report.isPlaceholderData || report.error ? undefined : report.data;
  return <section className="min-w-0 space-y-4">
    <h1 className="text-xl font-semibold lg:sr-only">{t("profitLoss.title")}</h1>
    <Link className={linkStyle} to="/app/finance">{t("financeOverview.title")}</Link>
    <Surface as="section" padding="md" className="space-y-3">
      <p className="text-sm text-platforma-subtle">{t("profitLoss.scope")}</p>
      <form className="grid items-end gap-3 sm:grid-cols-2 xl:grid-cols-[minmax(0,1.2fr)_minmax(0,1fr)_minmax(0,1fr)_auto]"
        onSubmit={event => {
          event.preventDefault();
          if (!valid) return;
          download.reset();
          const next = new URLSearchParams({ start: draft.start, end: draft.end });
          if (draft.branch) next.set("branch", String(draft.branch));
          if (comparison !== "none") next.set("compare", comparison);
          if (comparison === "custom" && draft.compare_start && draft.compare_end) {
            next.set("compare_start", draft.compare_start);
            next.set("compare_end", draft.compare_end);
          }
          if (next.toString() === params.toString()) void report.refetch();
          else setParams(next);
        }}>
        <DateRangePicker label={t("analyticsWorkspace.period")} today={today} max={today} allowClear={false}
          value={{ from: draft.start, to: draft.end }} onChange={({ from, to }) => setDraft({ ...draft, start: from, end: to })} />
        <Select label={t("branches.branch")} value={draft.branch ?? ""} options={[
          { value: "", label: t("branches.all") }, ...(report.data?.branches ?? []).map(row => ({ value: row.id, label: row.name })),
        ]} onChange={event => setDraft({ ...draft, branch: event.target.value || undefined })} />
        <Select label={t("profitLoss.comparison")} value={comparison}
          options={comparisonOptions.map(value => ({ value,
            label: t(value === "previous" ? "profitLoss.compare" : `profitLoss.comparisonOptions.${value}`),
          }))}
          onChange={event => setComparison(event.target.value as ComparisonOption)} />
        {comparison === "custom" && <DateRangePicker label={t("profitLoss.comparisonPeriod")} today={today} max={today}
          allowClear={false} value={{ from: draft.compare_start ?? "", to: draft.compare_end ?? "" }}
          onChange={({ from, to }) => setDraft({ ...draft, compare_start: from, compare_end: to })} />}
        <Button type="submit" isLoading={report.isFetching} disabled={!valid || download.isPending}>{t("financeOverview.show")}</Button>
      </form>
      <div role="group" aria-label={t("profitLoss.resultView")} className="flex flex-wrap gap-2">
        {resultViews.map(({ line, label }) => <Button key={line} type="button"
          variant={line === resultLine ? "primary" : "secondary"} aria-pressed={line === resultLine}
          onClick={() => {
            setResultLine(line);
            try {
              localStorage.setItem(resultPreference, line);
            } catch {
              // Keep the active view for this visit.
            }
          }}>{t(label)}</Button>)}
      </div>
    </Surface>
    {report.isFetching && !data && <LoadingState />}
    {report.error && <ErrorState error={report.error} onReadRetry={() => report.refetch()} />}
    {data && <>
      <div className="flex flex-wrap justify-end gap-2">
        <Button variant="secondary" onClick={() => setShowTaxExample(true)}>{t("taxExample.title")}</Button>
        <Button variant="secondary" isLoading={download.isPending}
          disabled={report.isFetching || normalizeAppError(download.error).status === 409}
          onClick={() => download.mutate(data.revision)}>{t("financeCashflow.export")}</Button>
      </div>
      {download.error && (normalizeAppError(download.error).status === 409
        ? <StatusNotice tone="warning" title={t("financeBalances.changed")} /> : <ErrorState error={download.error} />)}
      {filters.compare && !data.previous && <StatusNotice tone="info" title={t("profitLoss.noComparison")} />}
      <div className={data.previous ? "grid gap-3 xl:grid-cols-2" : "grid gap-3"}>
        <ProfitLossFigures period={data.current} branch={data.branch} resultLine={resultLine} title={t("profitLoss.current")} />
        {data.previous && <ProfitLossFigures period={data.previous} branch={data.branch} resultLine={resultLine}
          title={t(data.comparison_mode === "custom" ? "profitLoss.comparisonPeriod" : "profitLoss.previous")} />}
      </div>
    </>}
    {showTaxExample && <TaxExampleDialog business={business.id} close={() => setShowTaxExample(false)} />}
  </section>;
}

function ProfitLossFigures({ period, branch, title, resultLine }: {
  period: ProfitLossPeriod; branch: Id | null; title: string; resultLine: ResultLine;
}) {
  const { t, language } = useI18n();
  const { money } = exactFinanceAmounts(language);
  const periodParams = new URLSearchParams({ start: period.start, end: period.end });
  if (branch !== null) periodParams.set("branch", String(branch));
  const lines = [resultLine, ...profitLossLines.filter(key => key !== resultLine)];
  return <Surface as="section" padding="md" className="min-w-0 space-y-3">
    <div>
      <h2 className="font-semibold">{title}</h2>
      <p className="text-sm text-platforma-subtle">{formatDate(period.start, "UTC", language)} – {formatDate(period.end, "UTC", language)}</p>
    </div>
    <dl className="divide-y divide-platforma-border">
      {lines.map(key => {
        const line = period.lines[key];
        const source = key === "material_costs" ? `/app/finance/costs?${periodParams}`
          : key === "reversals" ? `/app/finance/operations?${periodParams}&kind=plan_charge_reversal`
            : key === "charges" || key === "recognized_net" ? `/app/finance/operations?${periodParams}&kind=${key === "charges" ? "charges" : "accruals"}` : null;
        return <div key={key} className={`grid min-w-0 gap-x-4 gap-y-1 py-2.5 sm:grid-cols-[minmax(0,1fr)_auto]${
          key === resultLine ? " rounded-control bg-surface-muted px-3" : ""
        }`}>
          <dt className="break-words font-medium">{t(`profitLoss.${key}`)}</dt>
          <dd className="break-words font-semibold tabular-nums">{money(line.amount)}</dd>
          <dd className="text-sm text-platforma-subtle">{t(line.state === "unknown" ? "profitLoss.unknown" : `financeOverview.${line.state}`)}
            {!!line.unknown && <> · {t("financeOverview.unknown", { count: line.unknown })}</>}
          </dd>
          {source && line.state !== "access_limited" && <dd><Link className={linkStyle} to={source}>{t("financeOverview.report")}</Link></dd>}
        </div>;
      })}
    </dl>
  </Surface>;
}
