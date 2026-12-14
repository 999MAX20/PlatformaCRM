// Paths shared with other workspaces participate only while their finance view is active.
const views = {
  "/app/finance": "overview",
  "/app/finance/cashflow": "cashflow",
  "/app/finance/shifts": "shifts",
  "/app/finance/receivables": "debts",
  "/app/finance/advances": "advances",
  "/app/payments": "payments",
  "/app/finance/accounts": "accounts",
  "/app/finance/expenses/drafts": "expenses",
  "/app/finance/transfers/drafts": "transfers",
  "/app/finance/operations": "journal",
  "/app/finance/reconciliation": "reconcile",
  "/app/finance/periods": "periods",
  "/app/finance/reports": "reports",
  "/app/finance/profit-loss": "profit",
  "/app/finance/costs": "costs",
  "/app/finance/budgets": "budgets",
  "/app/finance/payables": "supply",
  "/app/analytics": "analytics",
  "/app/kpi/team": "team",
  "/app/kpi/me": "mine",
  "/app/finance/kpi-preview": "kpi",
  "/app/kpi/rules": "rules",
  "/app/kpi/accruals": "accruals",
  "/app/finance/payroll/terms": "payroll",
  "/app/finance/settings/integrations": "sources",
  "/app/finance/settings/tariffs": "tariffs",
  "/app/finance/settings/taxes": "taxes",
  "/app/finance/migration": "migration",
  "/app/settings": "capabilities",
} as const;

export type FinanceView = typeof views[keyof typeof views] | "today";

export function financeView({ pathname, search, hash }: { pathname: string; search: string; hash: string }): FinanceView | undefined {
  const path = pathname.replace(/\/$/, "");
  if (!Object.prototype.hasOwnProperty.call(views, path)) return;
  const view = views[path as keyof typeof views];
  if (view === "capabilities" && hash !== "#finance-capabilities") return;
  if (view === "analytics" && new URLSearchParams(search).get("tab") !== "finance") return;
  if (view === "cashflow" && new URLSearchParams(search).get("period") === "today") return "today";
  return view;
}
