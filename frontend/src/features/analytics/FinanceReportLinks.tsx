import { useQuery } from "@tanstack/react-query";
import { ChevronDown, ChevronRight } from "lucide-react";
import { Link } from "react-router";
import { financePreferencesApi } from "../../api/financePreferences";
import { Surface } from "../../components/ui/Card";
import { formatDate } from "../../lib/format";
import { financePilotAccess, financeToday } from "../../lib/financePilot";
import { useI18n } from "../../lib/i18n";
import { canOpenFinanceSettings, getPermissionScope, hasPermission } from "../../lib/permissions";
import type { Business, CurrentUser, FinancialReport } from "../../types";

export function FinanceReportLinks({ business, user, report }: {
  business: Business; user: CurrentUser; report: FinancialReport;
}) {
  const { t, language } = useI18n();
  const { start, end } = report.period;
  const isManual = business.financial_source_mode === "manual" || report.source?.provider === "manual";
  const scope = (resource: string, action = "view") => getPermissionScope(user, business.id, resource, action);
  const settingsAllowed = canOpenFinanceSettings(user, business.id);
  const sourcesAllowed = scope("analytics") === "business" && scope("integrations") === "business"
    && hasPermission(user, business.id, "payments") && hasPermission(user, business.id, "clients");
  // The summary includes accrual coverage (even when empty) only for users who can read the internal reports.
  // A summary can omit it when the monetary source is unavailable. Use the server's capability then.
  const hasAccrualAccess = Boolean(report.accrual_coverage);
  const checkReportAccess = isManual && Boolean(business.cash_shifts_enabled) && settingsAllowed && !hasAccrualAccess
    && report.reason !== "permission_denied";
  const capabilities = useQuery({
    queryKey: ["finance-report-links", user.id, business.id],
    queryFn: ({ signal }) => financePreferencesApi.capabilities(business.id, signal),
    enabled: checkReportAccess,
    retry: false,
  });
  const internalReports = hasAccrualAccess
    || (checkReportAccess && capabilities.isSuccess && capabilities.data.capabilities.some(item => item.key === "periods" && item.can_open));
  const period = new URLSearchParams({ start, end });
  const pilot = financePilotAccess(user, business);
  const range = t("analyticsWorkspace.reportRange", {
    start: formatDate(start, "UTC", language), end: formatDate(end, "UTC", language),
  });
  const primary = internalReports ? [
    pilot.reports ? { label: "calendar.today", to: `${financeToday}&${period}`, context: t("financeCashflow.todayPayments") }
      : { label: "financeOverview.title", to: `/app/finance?${period}`, context: range },
    { label: "financeCashflow.title", to: `/app/finance/cashflow?${period}`, context: range },
    { label: "financeBalances.receivables", to: `/app/finance/receivables?${new URLSearchParams({ as_of: end })}`,
      context: t("analyticsWorkspace.reportAsOf", { date: formatDate(end, "UTC", language) }) },
    { label: "financeBalances.advances", to: `/app/finance/advances?${new URLSearchParams({ start, as_of: end })}`, context: range },
  ] : [];

  const more = [
    ...(internalReports && pilot.reports && settingsAllowed ? [
      { label: "financeOverview.title", to: `/app/finance?${period}` },
    ] : []),
    ...(internalReports ? [
      { label: "financeJournal.title", to: `/app/finance/operations?${period}` },
      { label: "financeReconciliation.title", to: `/app/finance/reconciliation?${period}` },
      { label: "financePeriods.title", to: "/app/finance/periods" },
    ] : []),
    ...(isManual && business.cash_shifts_enabled && hasPermission(user, business.id, "payments")
      ? [{ label: "cashShifts.title", to: `/app/finance/shifts?${new URLSearchParams({ opened_from: start, opened_to: end })}` }] : []),
    ...(internalReports && scope("clinic_services") === "business"
      ? [{ label: "financeMaterialCosts.title", to: `/app/finance/costs?${period}` }] : []),
    ...(internalReports && scope("payments", "manage") === "business" && scope("team") === "business"
      ? [{ label: "kpiPreview.title", to: "/app/finance/kpi-preview" }] : []),
    ...(sourcesAllowed ? [{ label: "financeSources.title", to: `/app/finance/settings/integrations?${period}` }] : []),
    ...(settingsAllowed && internalReports ? [{ label: "settings.section.finance-capabilities", to: "/app/settings#finance-capabilities" }] : []),
  ];
  if (!primary.length && !more.length) return null;

  return <Surface as="section" padding="md" data-testid="analytics-finance-reports">
    <h2 className="text-base font-semibold text-platforma-ink">{t("analyticsWorkspace.financialReports")}</h2>
    {primary.length > 0 && <ul className="mt-3 grid grid-cols-2 gap-2 xl:grid-cols-4">
      {primary.map(item => <li key={item.label} className="min-w-0">
        <Link className="platforma-focus-ring flex h-full min-h-11 items-start gap-1.5 rounded-control border border-platforma-border p-2.5 hover:bg-surface-hover sm:gap-2 sm:p-3" to={item.to}>
          <span className="min-w-0 flex-1">
            <span className="block break-words text-sm font-semibold text-platforma-ink">{t(item.label)}</span>
            <span className="mt-0.5 block break-words text-xs text-platforma-subtle">{item.context}</span>
          </span>
          <ChevronRight className="mt-0.5 shrink-0 text-platforma-subtle" size={16} aria-hidden="true" />
        </Link>
      </li>)}
    </ul>}
    {more.length > 0 && <details className="group mt-2" open={primary.length === 0 ? true : undefined}>
      <summary className="platforma-focus-ring flex min-h-11 cursor-pointer list-none items-center gap-2 rounded-control text-sm font-semibold text-platforma-text hover:text-brand-600 [&::-webkit-details-marker]:hidden">
        <ChevronDown size={16} className="shrink-0 group-open:rotate-180" aria-hidden="true" />
        {t("analyticsWorkspace.moreFinancialReports")}
      </summary>
      <ul className="grid gap-x-4 divide-y divide-platforma-border border-t border-platforma-border sm:grid-cols-2 sm:divide-y-0">
        {more.map(item => <li key={item.label} className="min-w-0">
          <Link className="platforma-focus-ring flex min-h-11 items-center gap-1.5 rounded-control px-2 py-1.5 text-sm font-medium text-platforma-text hover:bg-surface-hover" to={item.to}>
            <ChevronRight size={16} className="shrink-0 text-platforma-subtle" aria-hidden="true" />
            {t(item.label)}
          </Link>
        </li>)}
      </ul>
    </details>}
  </Surface>;
}
