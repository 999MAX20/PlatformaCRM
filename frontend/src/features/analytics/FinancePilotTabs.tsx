import { Link } from "react-router";
import { cn } from "../../lib/cn";
import { useFinancePilotAccess } from "../../hooks/useFinancePilotAccess";
import { useI18n } from "../../lib/i18n";
import type { Business } from "../../types";
import { useAuth } from "../auth/AuthProvider";

type FinanceTab = "today" | "cashflow" | "cash" | "balances";

export function FinancePilotTabs({ business, active, branch, start, end }: {
  business: Business; active: FinanceTab; branch?: string | number; start?: string; end?: string;
}) {
  const { user } = useAuth();
  const { t } = useI18n();
  const { reports, cash } = useFinancePilotAccess(user, business);
  const reportQuery = {
    ...(branch ? { branch: String(branch) } : {}),
    ...(start ? { start } : {}),
    ...(end ? { end } : {}),
  };
  const params = new URLSearchParams(reportQuery);
  const todayParams = new URLSearchParams({ ...reportQuery, period: "today" });
  const cashParams = new URLSearchParams(branch && /^\d+$/.test(String(branch)) ? { branch_id: String(branch) } : {});
  const balanceParams = new URLSearchParams({
    ...(reportQuery.branch ? { branch: reportQuery.branch } : {}),
    ...(end ? { as_of: end } : {}),
  });
  const items = [
    ...(reports ? [
      { id: "today", label: "calendar.today", to: `/app/finance/cashflow?${todayParams}` },
      { id: "cashflow", label: "financeCashflow.title", to: `/app/finance/cashflow?${params}` },
    ] : []),
    ...(cash ? [{ id: "cash", label: "financePilot.cash", to: `/app/finance/shifts?${cashParams}` }] : []),
    ...(reports ? [{ id: "balances", label: "financePilot.balances", to: `/app/finance/receivables?${balanceParams}` }] : []),
  ];
  if (!items.length) return null;
  return <nav aria-label={t("financePilot.title")} data-testid="finance-pilot-tabs"
    className="flex min-w-0 flex-wrap gap-x-4 border-b border-platforma-border">
    {items.map(item => <Link key={item.id} to={item.to}
      aria-current={item.id === active ? "page" : undefined}
      className={cn("platforma-focus-ring inline-flex min-h-11 items-center border-b-2 px-1 text-sm font-medium",
        item.id === active ? "border-brand-700 text-brand-700" : "border-transparent text-platforma-subtle hover:text-platforma-text")}>
      {t(item.label)}
    </Link>)}
  </nav>;
}
