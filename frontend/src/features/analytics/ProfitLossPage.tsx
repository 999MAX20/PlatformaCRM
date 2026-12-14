import { FinanceScreen, Records, Segments } from "./finance/FinancePanels";
import { FinancePeriod, FinanceBranch } from "./finance/FinanceControls";
import { keepPreviousData, useMutation, useQuery } from "@tanstack/react-query";
import { useState } from "react";
import { Link, useSearchParams } from "react-router";
import { saveCsv } from "../../api/analyticsExports";
import { normalizeAppError } from "../../api/appError";
import { profitLossApi, profitLossLines, type ProfitLossFilters, type ProfitLossPeriod } from "../../api/profitLoss";
import { Button } from "../../components/ui/Button";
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

const linkStyle = "fin-ctrl";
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
  if (report.error && ["permission", "authentication"].includes(normalizeAppError(report.error).category)) {
    return <ErrorState error={report.error} />;
  }
  const valid = validRange(draft.start, draft.end, today)
    && (comparison !== "custom" || validRange(draft.compare_start ?? "", draft.compare_end ?? "", today));
  const data = report.isPlaceholderData || report.error ? undefined : report.data;
  const busy = report.isFetching || download.isPending;
  function apply(draft: ProfitLossFilters, comparison: ComparisonOption) {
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
  }
  return <FinanceScreen title={t("fin.profit")} scope={filters} busy={report.isFetching} actions={<>
      <FinancePeriod value={filters} today={today} disabled={busy} onApply={period => apply({ ...filters, ...period }, comparison)} />
      <FinanceBranch value={filters.branch} branches={report.data?.branches ?? []} disabled={busy} onApply={branch => apply({ ...filters, branch }, comparison)} />
        <Select label={t("profitLoss.comparison")} value={comparison}
          options={comparisonOptions.map(value => ({ value,
            label: t(value === "previous" ? "profitLoss.compare" : `profitLoss.comparisonOptions.${value}`),
          }))}
          disabled={busy} onChange={event => {
            const mode = event.target.value as ComparisonOption;
            setComparison(mode);
            if (mode !== "custom") apply(filters, mode);
          }} />
      {data && <Button variant="secondary" isLoading={download.isPending}
          disabled={report.isFetching || normalizeAppError(download.error).status === 409}
          onClick={() => download.mutate(data.revision)}>{t("financeCashflow.export")}</Button>}
    </>}>
    {comparison === "custom" && <form className="fin-form" onSubmit={event => {
      event.preventDefault();
      if (valid && !busy) apply(draft, comparison);
    }}>
        {comparison === "custom" && <DateRangePicker label={t("profitLoss.comparisonPeriod")} today={today} max={today}
          allowClear={false} value={{ from: draft.compare_start ?? "", to: draft.compare_end ?? "" }}
          onChange={({ from, to }) => setDraft({ ...draft, compare_start: from, compare_end: to })} />}
        <Button type="submit" isLoading={report.isFetching} disabled={!valid || download.isPending}>{t("financeOverview.show")}</Button>
      </form>}
    <div className="fin-tools justify-between">
      <Segments label={t("profitLoss.resultView")} value={resultLine}
        options={resultViews.map(({ line, label }) => ({ value: line, label: t(label) }))}
        onChange={line => {
            setResultLine(line);
            try {
              localStorage.setItem(resultPreference, line);
            } catch {
              // Keep the active view for this visit.
            }
        }} />
        {data && <Button variant="secondary" onClick={() => setShowTaxExample(true)}>{t("taxExample.title")}</Button>}
    </div>
    {report.isFetching && !data && <LoadingState />}
    {report.error && <ErrorState error={report.error} onReadRetry={() => report.refetch()} />}
    {data && <>
      {download.error && (normalizeAppError(download.error).status === 409
        ? <StatusNotice tone="warning" title={t("financeBalances.changed")} /> : <ErrorState error={download.error} />)}
      {filters.compare && !data.previous && <StatusNotice tone="info" title={t("profitLoss.noComparison")} />}
      {data.current.lines[resultLine].state === "unknown" && <StatusNotice tone="warning" title={t("profitLoss.unknown")} />}
      <ProfitLossFigures current={data.current} previous={data.previous} branch={data.branch} resultLine={resultLine}
        comparison={t(data.comparison_mode === "custom" ? "profitLoss.comparisonPeriod" : "profitLoss.previous")} />
    </>}
    {showTaxExample && <TaxExampleDialog business={business.id} close={() => setShowTaxExample(false)} />}
    <div className="fin-info"><p>{t("profitLoss.scope")}</p>
      <Link className={linkStyle} to="/app/finance">{t("financeOverview.title")}</Link></div>
  </FinanceScreen>;
}

function ProfitLossFigures({ current, previous, branch, comparison, resultLine }: {
  current: ProfitLossPeriod; previous?: ProfitLossPeriod | null; branch: Id | null; comparison: string; resultLine: ResultLine;
}) {
  const { t, language } = useI18n();
  const { money } = exactFinanceAmounts(language);
  const periods = previous ? [current, previous] : [current];
  return <section className="fin-group">
    <div className="fin-bar"><h2>{t("fin.resultLines")}</h2></div>
    <Records rows={profitLossLines} rowKey={key => key} label={t("fin.resultLines")} columns={[
      { title: t("fin.item"), cell: key => <strong className={key === resultLine ? "fin-gain" : ""}>{t(`profitLoss.${key}`)}</strong> },
      ...periods.map((period, i) => {
        const periodParams = new URLSearchParams({ start: period.start, end: period.end });
        if (branch !== null) periodParams.set("branch", String(branch));
        const dates = formatDate(period.start, "UTC", language) + " – " + formatDate(period.end, "UTC", language);
        return { title: (i ? comparison : t("profitLoss.current")) + " · " + dates, numeric: true, cell: (key: typeof profitLossLines[number]) => {
        const line = period.lines[key];
        const source = key === "material_costs" ? `/app/finance/costs?${periodParams}`
          : key === "reversals" ? `/app/finance/operations?${periodParams}&kind=plan_charge_reversal`
            : key === "charges" || key === "recognized_net" ? `/app/finance/operations?${periodParams}&kind=${key === "charges" ? "charges" : "accruals"}` : null;
          return <div className={key === resultLine ? "fin-gain" : ""}>{money(line.amount)}
            <p className="fin-caption-line">{t(line.state === "unknown" ? "profitLoss.unknown" : `financeOverview.${line.state}`)}
              {!!line.unknown && <> · {t("financeOverview.unknown", { count: line.unknown })}</>}
            </p>
            {source && line.state !== "access_limited" && <Link className={linkStyle} to={source}>{t("financeOverview.report")}</Link>}
          </div>;
        } };
      }),
    ]} />
  </section>;
}
