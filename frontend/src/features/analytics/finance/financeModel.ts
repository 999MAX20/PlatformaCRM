import type { CashflowFilters, CashflowGroup, CashflowMovement, CashflowReport, CashflowTotals } from "../../../types/analyticsWorkspace";

export type MovementReport = Extract<CashflowReport, { state: "ready" }>;
export type Scope = { start: string; end: string; branch?: string };
export type FinancePage = "overview" | "today" | "cashflow";

// Reapplying the same scope can remount an observer before the previous query is
// collected. Revalidate on that mount, including a renewed authorization check.
export const financeReadOptions = {
  retry: false, staleTime: 0, gcTime: 0, refetchOnWindowFocus: false,
} as const;

// Compact Chromium builds sometimes render Kazakh months as "M12" and weekdays as "Mon".
// Use numeric dates for the finance report in that locale, just like the shared calendar.
export function financeDateFormat(language: string, variant: "range" | "date" | "day" | "month" = "range") {
  const numeric = language.startsWith("kk");
  const axis = variant === "day" || variant === "month";
  return new Intl.DateTimeFormat(numeric ? "kk-KZ" : language, {
    day: variant === "month" ? undefined : numeric || variant === "date" ? "2-digit" : "numeric",
    month: numeric ? "2-digit" : "short",
    year: !axis || (numeric && variant === "month") ? "numeric" : undefined,
    timeZone: "UTC",
  });
}

export function periodLabel(format: Intl.DateTimeFormat, { start, end }: Scope) {
  const from = new Date(start + "T12:00:00Z");
  const to = new Date(end + "T12:00:00Z");
  if (start === end) return format.format(from);
  return "formatRange" in format && typeof format.formatRange === "function"
    ? String(format.formatRange(from, to)) : `${format.format(from)} – ${format.format(to)}`;
}

export function financeRoutes({ start, end, branch }: Scope) {
  const range = new URLSearchParams({ start, end });
  const branchRange = new URLSearchParams(range);
  const balances = new URLSearchParams({ as_of: end });
  const shift = new URLSearchParams();
  if (branch) {
    balances.set("branch", branch);
    branchRange.set("branch", branch);
    if (branch !== "unassigned") {
      range.set("branch", branch);
      shift.set("branch_id", branch);
    }
  }
  return {
    overview: `/app/finance?${range}`,
    today: `/app/finance/cashflow?period=today&${branchRange}`,
    cashflow: `/app/finance/cashflow?${branchRange}`,
    shifts: `/app/finance/shifts${shift.size ? "?" + shift : ""}`,
    debts: `/app/finance/receivables?${balances}`,
    advances: `/app/finance/advances?${balances}&start=${start}`,
    journal: `/app/finance/operations?${range}`,
    reconcile: `/app/finance/reconciliation?${range}`,
    costs: `/app/finance/costs?${range}`,
    profit: `/app/finance/profit-loss?${range}`,
    sources: `/app/finance/settings/integrations?${new URLSearchParams({ start, end })}`,
  };
}

// Cashflow amounts are unsigned decimal strings. Keep all arithmetic in tiyn.
export function tiyn(amount: string) {
  const [whole, fraction = ""] = amount.replace(/^-/, "").split(".");
  return (amount.startsWith("-") ? -1n : 1n) * (BigInt(whole) * 100n + BigInt(fraction.padEnd(2, "0")));
}

export function decimal(value: bigint) {
  const magnitude = value < 0n ? -value : value;
  return `${value < 0n ? "-" : ""}${magnitude / 100n}.${String(magnitude % 100n).padStart(2, "0")}`;
}

export function outflow(values: CashflowTotals) {
  return decimal(tiyn(values.refunds) + tiyn(values.expenses ?? "0"));
}

// The overview figures and its monthly groups share one revision. Independent reads of
// details must never change a single headline amount while the other figures stay put.
export function overviewOutflow(groups: CashflowTotals[]) {
  if (!groups.some(group => group.expenses !== undefined)) return null;
  const refunds = groups.reduce((sum, group) => sum + tiyn(group.refunds), 0n);
  const expenses = groups.reduce((sum, group) => sum + tiyn(group.expenses ?? "0"), 0n);
  return { total: decimal(refunds + expenses), refunds: decimal(refunds) };
}

export function signedAmount(row: CashflowMovement) {
  return (row.kind === "receipt" ? "" : "-") + row.amount;
}

export function movementSource(row: CashflowMovement) {
  if (row.kind === "expense") return row.expense ? `/app/finance/expenses/drafts?expense=${row.expense}` : null;
  return row.payment && row.client ? `/app/payments?client=${row.client}&payment=${row.payment}` : null;
}

export function orderedRows(rows: CashflowMovement[], oldest = false) {
  return [...rows].sort((a, b) => (a.posting_date.localeCompare(b.posting_date) || a.id - b.id) * (oldest ? 1 : -1));
}

export function periodForGroup(date: string, group: CashflowGroup, scope: Scope): Scope {
  const stop = new Date(date + "T12:00:00Z");
  if (group === "week") stop.setUTCDate(stop.getUTCDate() + 6);
  if (group === "month") stop.setUTCMonth(stop.getUTCMonth() + 1, 0);
  const end = stop.toISOString().slice(0, 10);
  return { ...scope, start: date < scope.start ? scope.start : date, end: end > scope.end ? scope.end : end };
}

export function presetDates(today: string, preset: CashflowGroup) {
  const start = new Date(today + "T12:00:00Z");
  if (preset === "week") start.setUTCDate(start.getUTCDate() - (start.getUTCDay() + 6) % 7);
  if (preset === "month") start.setUTCDate(1);
  return { start: start.toISOString().slice(0, 10), end: today };
}

export function previousPeriod(scope: Scope) {
  const day = 86400000;
  const start = Date.parse(scope.start + "T00:00:00Z");
  const end = Date.parse(scope.end + "T00:00:00Z");
  const priorStart = start - (end - start) - day;
  if (priorStart < Date.parse("0002-01-01T00:00:00Z")) return null;
  return { start: new Date(priorStart).toISOString().slice(0, 10),
    end: new Date(start - day).toISOString().slice(0, 10), branch: scope.branch };
}

export function comparison(amount: string | null, previous: string | null, locale: string) {
  if (amount === null || previous === null || tiyn(previous) <= 0n) return null;
  const base = tiyn(previous);
  const difference = tiyn(amount) - base;
  const hundredths = ((difference < 0n ? -difference : difference) * 10000n + base / 2n) / base;
  return new Intl.NumberFormat(locale, { style: "percent", maximumFractionDigits: 2, signDisplay: "exceptZero" })
    .format(Number(hundredths) * (difference < 0n ? -1 : 1) / 10000);
}

export function reportForCash(filters: CashflowFilters) {
  return filters.branch !== "unassigned" && (!filters.method || filters.method === "cash")
    && !filters.doctor_id && !filters.registrar_id;
}
