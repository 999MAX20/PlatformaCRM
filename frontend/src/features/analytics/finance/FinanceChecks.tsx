import { useQuery } from "@tanstack/react-query";
import { ArrowRight, Boxes, ChevronRight, CircleCheck, Clock3, Landmark, ReceiptText, TriangleAlert, Vault, Wallet } from "lucide-react";
import { Link } from "react-router";

import { analyticsApi } from "../../../api/analytics";
import { financeAccountsApi, financeAccountKinds } from "../../../api/financeAccounts";
import { LoadingState } from "../../../components/ui/StateViews";
import { useI18n } from "../../../lib/i18n";
import type { Id } from "../../../types";
import type { FinanceOverviewReport } from "../../../types/analyticsWorkspace";
import { exactFinanceAmounts } from "../financeAmounts";
import { FinanceReadError, Jump, Panel } from "./FinanceControls";
import { financeReadOptions, financeRoutes, type Scope } from "./financeModel";

type ReportScope = { business: Id; user: Id; scope: Scope };

function useIssues({ business, user, scope }: ReportScope) {
  const selection = { start: scope.start, end: scope.end, branch: scope.branch ? Number(scope.branch) : undefined };
  return useQuery({
    queryKey: ["financial-reconciliation", user, business, selection],
    queryFn: ({ signal }) => analyticsApi.reconciliation(business, selection, signal),
    enabled: scope.branch !== "unassigned", ...financeReadOptions,
  });
}

export function ReconciliationNotice(props: ReportScope) {
  const { t } = useI18n();
  const report = useIssues(props);
  const link = financeRoutes(props.scope).reconcile;
  if (report.isError) return <FinanceReadError query={report} />;
  if (!report.data || (report.data.state === "ready" && !report.data.issue_count)) return null;
  return <div className="fin-notice">
    <TriangleAlert size={17} aria-hidden />
    <span>{report.data.state === "ready" ? <>
      {t("fin.discrepancies", { count: report.data.issue_count })}
      <span className="fin-notice-context"> {t("fin.journalBasis")}</span>
    </> : t("fin.checkLimit")}</span>
    <Jump to={link}>{t("fin.reconcile")}</Jump>
  </div>;
}

export function FinanceChecks({ data, ...props }: ReportScope & { data: FinanceOverviewReport }) {
  const { t, language } = useI18n();
  const { money } = exactFinanceAmounts(language);
  const route = financeRoutes(props.scope);
  const report = useIssues(props);
  const filters = { as_of: props.scope.end, branch: props.scope.branch, aging: "overdue" } as const;
  const hasDebts = Boolean(data.metrics.receivables.count);
  const overdue = useQuery({
    queryKey: ["finance-balance", "receivables", props.user, props.business, filters],
    queryFn: ({ signal }) => analyticsApi.balances(props.business, "receivables", filters, signal),
    enabled: hasDebts, ...financeReadOptions,
  });
  const issues = report.isSuccess && report.data;
  const debts = hasDebts && overdue.isSuccess && overdue.data;
  const materials = data.metrics.material_costs;
  const loading = report.isPending || (hasDebts && overdue.isPending);
  const checks = [
    issues && (issues.state === "too_many" || issues.issue_count > 0) && {
      icon: ReceiptText, label: t("fin.auditPayments"), to: route.reconcile,
      text: issues.state === "ready" ? t("fin.checkHint") : t("fin.checkLimit"),
      count: issues.state === "ready" ? issues.issue_count : null,
    },
    debts && (debts.state === "too_many" || debts.rows.length > 0) && {
      icon: Clock3, label: t("fin.overdue"), to: route.debts + "&aging=overdue",
      text: debts.state === "ready" && !debts.unknown_count ? money(debts.total) : t("fin.review"),
      count: debts.state === "ready" ? debts.rows.length : null,
    },
    (data.metrics.receivables.state === "too_many" || Boolean(data.metrics.receivables.unknown)) && {
      icon: Clock3, label: t("financePilot.debts"), to: route.debts, text: t("fin.review"), count: data.metrics.receivables.unknown,
    },
    (materials.state === "too_many" || Boolean(materials.unknown)) && {
      icon: Boxes, label: t("financeMaterialCosts.title"), to: route.costs,
      text: materials.unknown ? t("fin.noPrice") : t("fin.review"), count: materials.unknown,
    },
  ].filter(item => Boolean(item));
  return <Panel title={t("fin.attention")} className="fin-checks">
    {loading && <LoadingState />}
    {[report, overdue].map((query, i) => query.isError && <FinanceReadError key={i} query={query} />)}
    {!loading && !checks.length && !report.error && !overdue.error &&
      <p className="fin-quiet"><CircleCheck size={22} aria-hidden />{t("fin.checksClear")}</p>}
    {checks.map(item => item && <Link key={item.label} to={item.to} className="fin-check">
      <item.icon size={18} aria-hidden />
      <span><b>{item.label}</b><small>{item.text}</small></span>
      {!!item.count && <span className="fin-badge">{item.count}</span>}
      <ChevronRight size={15} aria-hidden />
    </Link>)}
  </Panel>;
}

export function AccountDirectory({ business, user, scope }: ReportScope) {
  const { t } = useI18n();
  const branch = scope.branch ? Number(scope.branch) : undefined;
  const accounts = useQuery({
    queryKey: ["finance-accounts-summary", business, user, branch],
    queryFn: ({ signal }) => financeAccountsApi.list(business, undefined, branch, undefined, signal, { includeExport: false }),
    ...financeReadOptions,
  });
  const icons = { cash: Vault, bank: Landmark, transit: Wallet };
  const data = accounts.isSuccess && accounts.data;
  return <Panel className="fin-accounts" title={t("financeAccounts.title")}
    action={<Jump to={branch ? `/app/finance/accounts?branch=${branch}` : "/app/finance/accounts"}>{t("fin.allAccounts")}</Jump>}>
    {accounts.isPending && <LoadingState />}
    {accounts.error && <FinanceReadError query={accounts} />}
    {data && !data.items.length && <div className="fin-quiet"><Landmark size={23} />{t("financeAccounts.empty")}</div>}
    {data && data.items.length > 0 && <>
      <p className="fin-caption">{t("financeCashflow.unknown")}</p>
      {financeAccountKinds.map(kind => {
        const rows = data.items.filter(item => item.kind === kind);
        const Icon = icons[kind];
        if (!rows.length) return null;
        return <Link key={kind} className="fin-account" to={`/app/finance/accounts?kind=${kind}${branch ? "&branch=" + branch : ""}`}>
          <Icon size={17} aria-hidden /><span>{t(`financeAccounts.${kind}`)}</span>
          <b>{rows.length === 1 && !data.next ? rows[0].name
            : t(kind === "cash" ? "fin.registerCount" : "fin.accountCount", { count: rows.length + (data.next ? "+" : "") })}</b>
          <ArrowRight size={14} aria-hidden />
        </Link>;
      })}
      {data.next && <small>{t("fin.firstAccounts")}</small>}
    </>}
  </Panel>;
}
