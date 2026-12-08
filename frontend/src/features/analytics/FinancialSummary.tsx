import { Link } from "react-router";
import { useState } from "react";
import { useAuth } from "../auth/AuthProvider";
import { useActiveBusiness } from "../../hooks/useBusiness";
import { hasPermission } from "../../lib/permissions";
import { StatusNotice } from "../../components/ui/StatusNotice";
import { Button } from "../../components/ui/Button";
import { Surface } from "../../components/ui/Card";
import { Dialog } from "../../components/ui/Overlay";
import { formatDateTime, formatMoney } from "../../lib/format";
import { useI18n } from "../../lib/i18n";
import type { WorkspaceComparison } from "../../types/analyticsWorkspace";
import type { FinancialReport } from "../../types";
import { AccrualRegisterDetails } from "./AccrualRegisterDetails";

const reasons = new Set([
  "no_source", "unsupported_source", "multiple_sources", "permission_denied",
  "source_unavailable", "initial_sync", "no_verified_snapshot", "sync_failed",
  "sync_stopped", "updating", "snapshot_not_refreshed", "sync_overdue", "currency_mismatch",
]);

export function FinancialStatus({ report, compact = false, inNotice = false }: { report?: FinancialReport; compact?: boolean; inNotice?: boolean }) {
  const { t, language } = useI18n();
  const reason = report?.reason && reasons.has(report.reason) ? report.reason : "source_unavailable";
  return (
    <span className={`block ${compact ? "space-y-0.5 text-[11px] leading-4" : "space-y-1 text-xs leading-5"}`} data-testid="financial-status">
      {report?.state !== "available" ? (
        <span className={`block ${inNotice ? "text-inherit" : report?.state === "stale" ? "font-semibold text-platforma-warning" : "text-platforma-subtle"}`}>
          {report?.state === "stale" ? `${t("finance.stale")} ` : ""}{t(`finance.reason.${reason}`)}
        </span>
      ) : null}
      {report?.source ? <span className="block break-words">{t("finance.source", { name: report.source.provider === "manual" ? t("aiHistory.manual") : report.source.name })}</span> : null}
      {report ? <span className="block">{t("finance.period", { start: report.period.start, end: report.period.end })}</span> : null}
      {report?.last_successful_sync_at ? (
        <span className="block">{t("finance.asOf", { at: formatDateTime(report.last_successful_sync_at, undefined, true, language) })}</span>
      ) : null}
      {report?.last_recorded_at ? <span className="block">{t("aiHistory.lastRecorded", { at: formatDateTime(report.last_recorded_at, undefined, true, language) })}</span> : null}
    </span>
  );
}

export function FinancialSummary({ report, comparison }: { report: FinancialReport; comparison?: WorkspaceComparison }) {
  const { t, language } = useI18n();
  const { user } = useAuth();
  const { business } = useActiveBusiness();
  const [openedContext, setOpenedContext] = useState<string | null>(null);
  const context = `${user?.id}:${business?.id}:${report.period.start}:${report.period.end}`;
  const canViewConnections = hasPermission(user, business?.id, "integrations");
  const connectionReason = Boolean(report.reason && reasons.has(report.reason) && report.reason !== "permission_denied" && report.source?.provider !== "manual");
  return (
    <Surface as="section" padding="md" data-testid="financial-summary">
      <h2 className="text-base font-bold text-platforma-ink">{t(report.source?.provider === "manual" ? "aiHistory.manual" : "finance.title")}</h2>
      {report.state !== "available" ? <div className="mt-3" data-testid="financial-prerequisite">
        <StatusNotice tone={report.state === "stale" ? "warning" : "info"}
          title={t(report.state === "stale" ? "finance.stale" : "finance.unavailable")}
          details={<FinancialStatus report={report} inNotice />}
          action={connectionReason ? canViewConnections
            ? <Link className="platforma-focus-ring underline underline-offset-4" to="/app/integrations">{t("serviceStatus.openConnections")}</Link>
            : <span>{t("serviceStatus.askAdmin")}</span> : undefined}
        />
      </div> : <div className="mt-3 text-platforma-subtle"><FinancialStatus report={report} /></div>}
      {report.state !== "unavailable" ? (
        <dl className="mt-4 grid gap-4 sm:grid-cols-3">
          {(["receipts", "refunds", "net_receipts"] as const).map((key) => (
            <div key={key}>
              <dt className="text-sm text-platforma-subtle">{t(`finance.${key}`)}</dt>
              <dd className="mt-1 text-2xl font-semibold tabular-nums text-platforma-ink">{formatMoney(report[key], report.currency, language)}</dd>
              {comparison?.available ? <dd className="mt-1 text-xs leading-5 text-platforma-subtle">{t("analyticsWorkspace.previous")}: {comparison.financial_changes[key] === null ? "—" : formatMoney(comparison.financial[key], report.currency, language)}<span className="block">{t("analyticsWorkspace.change")}: {comparison.financial_changes[key] === null ? "—" : formatMoney(comparison.financial_changes[key], report.currency, language)}</span></dd> : null}
            </div>
          ))}
        </dl>
      ) : null}
      {report.source?.provider === "manual" && business?.cash_shifts_enabled && <Link to="/app/finance/shifts"
        className="platforma-focus-ring mt-3 inline-flex min-h-11 items-center text-sm font-medium underline underline-offset-4">
        {t("cashShifts.title")}
      </Link>}
      {canViewConnections && hasPermission(user, business?.id, "payments") && hasPermission(user, business?.id, "clients") &&
        <div><Link className="platforma-focus-ring mt-3 inline-flex min-h-11 items-center text-sm underline underline-offset-4"
          to={`/app/finance/settings/integrations?${new URLSearchParams({ start: report.period.start, end: report.period.end })}`}>
          {t("financeSources.title")}
        </Link></div>}
      {report.accrual_coverage && <dl className="mt-4 border-t border-platforma-border pt-4" data-testid="accrual-coverage">
        <dt className="font-semibold text-platforma-ink">{t("finance.accrualCoverage.title")}</dt>
        {report.accrual_coverage.posted_amount !== null && <dd className="mt-1 tabular-nums">
          {formatMoney(report.accrual_coverage.posted_amount, report.currency, language)}
        </dd>}
        <dd className="mt-1 text-sm text-platforma-subtle">{t(`finance.accrualCoverage.${report.accrual_coverage.state}`)}</dd>
        <dd><Link className="platforma-focus-ring inline-flex min-h-11 items-center text-sm underline underline-offset-4"
          to={`/app/finance?${new URLSearchParams({ start: report.period.start, end: report.period.end })}`}>
          {t("financeOverview.title")}
        </Link></dd>
        <dd><Link className="platforma-focus-ring inline-flex min-h-11 items-center text-sm underline underline-offset-4"
          to={`/app/finance/operations?${new URLSearchParams({ start: report.period.start, end: report.period.end })}`}>
          {t("financeJournal.title")}
        </Link></dd>
        <dd><Link className="platforma-focus-ring inline-flex min-h-11 items-center text-sm underline underline-offset-4"
          to="/app/settings#finance-capabilities">{t("settings.section.finance-capabilities")}</Link></dd>
        {business && user && report.accrual_coverage.state === "partial" && <dd className="mt-3">
          <Button variant="secondary" onClick={() => setOpenedContext(context)}>{t("finance.accrualRegister.open")}</Button>
          <Dialog title={t("finance.accrualRegister.open")} open={openedContext === context} onClose={() => setOpenedContext(null)} size="lg">
            {openedContext === context && <AccrualRegisterDetails key={context} business={business.id} userId={user.id}
              period={report.period} currency={report.currency} />}
          </Dialog>
        </dd>}
        <dd><Link className="platforma-focus-ring inline-flex min-h-11 items-center text-sm underline underline-offset-4"
          to="/app/finance/periods">{t("financePeriods.title")}</Link></dd>
        {(["receivables", "advances"] as const).map(register => <dd key={register}>
          <Link className="platforma-focus-ring inline-flex min-h-11 items-center text-sm underline underline-offset-4"
            to={`/app/finance/${register}?${new URLSearchParams({ as_of: report.period.end })}`}>
            {t(`financeBalances.${register}`)}
          </Link>
        </dd>)}
        <dd><Link className="platforma-focus-ring inline-flex min-h-11 items-center text-sm underline underline-offset-4"
          to={`/app/finance/reconciliation?${new URLSearchParams({ start: report.period.start, end: report.period.end })}`}>
          {t("financeReconciliation.title")}
        </Link></dd>
        <dd><Link className="platforma-focus-ring inline-flex min-h-11 items-center text-sm underline underline-offset-4"
          to={`/app/finance/cashflow?${new URLSearchParams({ start: report.period.start, end: report.period.end })}`}>
          {t("financeCashflow.title")}
        </Link></dd>
        {hasPermission(user, business?.id, "clinic_services") &&
          <dd><Link className="platforma-focus-ring inline-flex min-h-11 items-center text-sm underline underline-offset-4"
            to={`/app/finance/costs?${new URLSearchParams({ start: report.period.start, end: report.period.end })}`}>
            {t("financeMaterialCosts.title")}
          </Link></dd>}
        {hasPermission(user, business?.id, "payments", "manage") && hasPermission(user, business?.id, "team") &&
          <dd><Link className="platforma-focus-ring inline-flex min-h-11 items-center text-sm underline underline-offset-4"
            to="/app/finance/kpi-preview">{t("kpiPreview.title")}</Link></dd>}
      </dl>}
    </Surface>
  );
}
