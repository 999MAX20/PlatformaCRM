import { useMutation, useQuery } from "@tanstack/react-query";
import { FileSpreadsheet, ReceiptText } from "lucide-react";
import { useState } from "react";
import { useSearchParams } from "react-router";

import { analyticsApi } from "../../api/analytics";
import { analyticsExports } from "../../api/analyticsExports";
import { normalizeAppError } from "../../api/appError";
import { isCalendarDate } from "../../components/ui/DateRangePicker";
import { Dialog } from "../../components/ui/Overlay";
import { useSectionQueryFailure } from "../../components/ui/SectionReadFailure";
import { ErrorState, LoadingState } from "../../components/ui/StateViews";
import { useActiveBusiness } from "../../hooks/useBusiness";
import { dateInTimeZone } from "../../lib/format";
import { useI18n } from "../../lib/i18n";
import type { Business, Id } from "../../types";
import type { CashflowGroup, FinanceOverviewFilters, FinanceOverviewReport } from "../../types/analyticsWorkspace";
import { useAuth } from "../auth/AuthProvider";
import { AccountDirectory, FinanceChecks } from "./finance/FinanceChecks";
import { ExportMenu, Figure, FinanceBranch, FinanceBranchScope, FinancePeriod, FinanceReadError, Jump, Panel, ReportChanged } from "./finance/FinanceControls";
import { comparison, financeDateFormat, financeReadOptions, financeRoutes, orderedRows, overviewOutflow, presetDates, previousPeriod, type Scope } from "./finance/financeModel";
import { FinanceWorkspace, useFinanceAccess, type FinanceAccess } from "./finance/FinanceWorkspace";
import { MovementChart } from "./finance/MovementChart";
import { MovementTable } from "./finance/MovementTable";
import { exactFinanceAmounts } from "./financeAmounts";
import { MarginWaterfall } from "./MarginWaterfall";

export default function FinanceOverviewPage() {
  const { user } = useAuth();
  const { business, error, isLoading } = useActiveBusiness();
  const [params] = useSearchParams();
  if (isLoading) return <LoadingState scope="page" />;
  if (error) return <ErrorState error={error} />;
  if (!business || !user) return null;
  return <FinanceBranchScope key={`${business.id}:${user.id}`}>
    <Overview key={`${business.id}:${user.id}:${params}`} business={business} userId={user.id} />
  </FinanceBranchScope>;
}

function Overview({ business, userId }: { business: Business; userId: Id }) {
  const { t } = useI18n();
  const [params, setParams] = useSearchParams();
  const access = useFinanceAccess(business);
  const today = dateInTimeZone(new Date(), business.timezone);
  const [filters] = useState<FinanceOverviewFilters>(() => {
    const start = params.get("start") || "";
    const end = params.get("end") || "";
    const requestedBranch = params.get("branch") ?? "";
    const branch = /^[1-9]\d{0,18}$/.test(requestedBranch) ? requestedBranch : undefined;
    if (isCalendarDate(start) && isCalendarDate(end) && start >= "0002-01-01" && start <= end && end <= today) {
      return { start, end, branch };
    }
    return { ...presetDates(today, "month"), branch };
  });
  const report = useQuery({
    queryKey: ["finance-overview", business.id, userId, filters],
    queryFn: ({ signal }) => analyticsApi.financeOverview(business.id, filters, signal),
    ...financeReadOptions,
  });
  const download = useMutation({
    mutationFn: (revision: string) => analyticsExports.financeOverview(business.id, filters, revision),
  });
  const failure = useSectionQueryFailure(report);
  if (failure) return failure;
  const data = report.isSuccess ? report.data : undefined;
  const busy = report.isFetching || download.isPending;
  const changed = download.error && normalizeAppError(download.error).status === 409;
  function apply(next: Scope) {
    download.reset();
    const query = new URLSearchParams(params);
    query.set("start", next.start);
    query.set("end", next.end);
    if (next.branch) query.set("branch", next.branch);
    else query.delete("branch");
    if (query.toString() === params.toString()) void report.refetch({ cancelRefetch: false });
    else setParams(query, { replace: true, preventScrollReset: true });
  }
  return <FinanceWorkspace scope={filters} title={t("fin.overview")} tools={<>
    <FinancePeriod today={today} value={filters} disabled={busy} onApply={period => apply({ ...filters, ...period })} />
    <FinanceBranch loading={report.isPending} branches={data?.branches ?? []} value={filters.branch} disabled={busy}
      onApply={branch => apply({ ...filters, branch })} />
    <ExportMenu busy={download.isPending} items={data && !changed && !busy ? [{
      key: "csv", label: t("financeCashflow.export"), icon: FileSpreadsheet, onSelect: () => download.mutate(data.revision),
    }] : []} />
  </>}>
    {report.isPending && <LoadingState />}
    {report.error && <FinanceReadError query={report} />}
    {download.error && (changed ? <ReportChanged busy={busy} refresh={async () => {
      const updated = await report.refetch({ cancelRefetch: false });
      if (updated.isSuccess) download.reset();
    }} />
      : <ErrorState error={download.error} />)}
    {data && <Figures data={data} business={business.id} user={userId} scope={filters} access={access} />}
  </FinanceWorkspace>;
}

function Figures({ data, scope, access, business, user }: {
  data: FinanceOverviewReport; scope: Scope; access: FinanceAccess; business: Id; user: Id;
}) {
  const { t, language } = useI18n();
  const { money } = exactFinanceAmounts(language);
  const [group, setGroup] = useState<CashflowGroup>("day");
  const route = financeRoutes(scope);
  const metrics = data.metrics;
  const prior = previousPeriod(scope);
  const filters = { ...scope, group_by: group === "month" ? "day" as const : group };
  const cash = useQuery({
    queryKey: ["cashflow", business, user, filters],
    queryFn: ({ signal }) => analyticsApi.cashflow(business, filters, signal),
    enabled: metrics.net.state !== "too_many", ...financeReadOptions,
  });
  const previous = useQuery({
    queryKey: ["cashflow", business, user, { ...prior, group_by: "month" }],
    queryFn: ({ signal }) => analyticsApi.cashflow(business, { ...prior!, group_by: "month" }, signal),
    enabled: Boolean(prior && metrics.net.amount !== null), ...financeReadOptions,
  });
  const movements = cash.isSuccess && cash.data.state === "ready" ? cash.data : null;
  const priorTotals = previous.isSuccess && previous.data.state === "ready" ? previous.data.totals : null;
  const recent = movements ? orderedRows(movements.rows).slice(0, 5) : [];
  const change = (key: "receipts" | "net") => {
    const metric = metrics[key];
    const delta = priorTotals && comparison(metric.amount, priorTotals[key], language);
    return delta ? t("fin.change", { value: delta }) : t(`financeOverview.${metric.state}`);
  };
  const combined = overviewOutflow(data.cash_groups);
  const debt = metrics.receivables;
  const showDebt = !debt.unknown && debt.state !== "access_limited" && debt.state !== "too_many";
  const limited = metrics.net.state === "too_many" || cash.data?.state === "too_many";
  const reportScope = { business, user, scope };
  return <>
    <div className="fin-stats">
      <Figure title={t("financeCashflow.receipts")} value={money(metrics.receipts.amount)}
        hint={change("receipts")} to={route.cashflow + "&kind=receipt"} />
      <Figure title={combined ? t("fin.outflow") : t("financeCashflow.refunds")}
        value={money(combined ? combined.total : metrics.refunds.amount)}
        hint={combined ? t("fin.refundHint", { value: money(combined.refunds) }) : t(`financeOverview.${metrics.refunds.state}`)}
        to={route.cashflow + (combined ? "&kind=outflow" : "&kind=refund")} />
      <Figure title={t("financeCashflow.net")} value={money(metrics.net.amount)} hint={change("net")} to={route.cashflow} accent />
      <Figure title={t("fin.debts")} value={money(debt.amount)} to={debt.state !== "access_limited" ? route.debts : undefined}
        hint={showDebt && metrics.advances.amount !== null ? t("fin.advances", { value: money(metrics.advances.amount) }) : debt.unknown
          ? t("financeOverview.unknown", { count: debt.unknown }) : t(`financeOverview.${debt.state}`)} />
    </div>
    <div className="fin-split">
      <Panel title={t("fin.flow")} action={<div className="fin-switch" role="group" aria-label={t("financeCashflow.group")}>
        {(["day", "week", "month"] as const).map(key => <button key={key} type="button"
          aria-pressed={group === key} onClick={() => setGroup(key)}>{t(`fin.${key}`)}</button>)}
      </div>}>
        {limited ? <p className="fin-quiet">{t("financeOverview.too_many")}</p>
          : group === "month" ? <MovementChart key="month" data={data.cash_groups} scope={scope} group={group} />
          : cash.isPending ? <LoadingState />
          : cash.error ? <FinanceReadError query={cash} />
          : <MovementChart data={movements?.groups ?? []} scope={scope} group={group} />}
      </Panel>
      {access.payments && <AccountDirectory {...reportScope} />}
    </div>
    <div className="fin-split">
      <Panel title={t("fin.last")} action={<Jump to={route.cashflow}>{t("fin.allOperations")}</Jump>}>
        {movements && recent.length ? <MovementTable compact data={movements} rows={recent} access={access} />
          : cash.isPending && !limited ? <LoadingState />
          : <p className="fin-quiet"><ReceiptText size={23} aria-hidden />{t(limited ? "financeOverview.too_many"
            : cash.error ? "fin.unavailable" : "financeCashflow.empty")}</p>}
      </Panel>
      <FinanceChecks {...reportScope} data={data} />
    </div>
    <Economics data={data} access={access} scope={scope} />
  </>;
}

function Economics({ data, access, scope }: { data: FinanceOverviewReport; access: FinanceAccess; scope: Scope }) {
  const { t, language } = useI18n();
  const { money } = exactFinanceAmounts(language);
  const [open, setOpen] = useState(false);
  const route = financeRoutes(scope);
  const date = financeDateFormat(language, "date");
  const end = date.format(new Date(scope.end));
  const branch = data.branches.find(item => item.id === data.branch)?.name ?? t("branches.all");
  const { accruals, material_costs: costs, advances, margin } = data.metrics;
  return <>
    <div className="fin-stats fin-economics">
      <Figure title={t("financeOverview.accruals")} to="/app/finance/periods"
        value={money(accruals.amount)} hint={t(`financeOverview.${accruals.state}`)} />
      <Figure title={t("financeMaterialCosts.title")} value={money(costs.amount)}
        to={costs.state !== "access_limited" ? route.costs : undefined}
        hint={costs.unknown ? t("financeOverview.materialsMissing", { count: costs.unknown }) : t(`financeOverview.${costs.state}`)} />
      <Figure title={t("financeBalances.advances")} value={money(advances.amount)} to={route.advances}
        hint={advances.unknown ? t("financeOverview.unknown", { count: advances.unknown }) : t("financeOverview.asOf", { date: end })} />
      <Figure title={t("financeOverview.margin")} value={money(margin.amount)} hint={t("financeOverview.marginCoverage")}
        onClick={() => setOpen(true)} />
    </div>
    <p className="fin-caption">{t("financeOverview.scope")}</p>
    <Dialog open={open} onClose={() => setOpen(false)} title={t("financeOverview.marginCoverage")} backdropBlur={false}>
      <p className="mb-3 text-sm">{date.format(new Date(scope.start))} – {end} · {branch}</p>
      <MarginWaterfall metrics={data.metrics} />
      {!!costs.unknown && <p className="mt-3 text-sm">{t("financeOverview.materialsMissing", { count: costs.unknown })}</p>}
      <div className="mt-3 flex flex-wrap gap-4">
        {costs.state !== "access_limited" && <Jump to={route.costs}>{t("financeMaterialCosts.title")}</Jump>}
        {access.sources && <Jump to={route.sources}>{t("financeOverview.openSources")}</Jump>}
      </div>
    </Dialog>
  </>;
}
