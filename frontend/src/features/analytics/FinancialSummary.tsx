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
import { FinanceReportLinks } from "./FinanceReportLinks";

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
  const connectionReason = Boolean(report.reason && reasons.has(report.reason)
    && report.reason !== "permission_denied" && report.source?.provider !== "manual");
  const coverage = report.accrual_coverage;
  const sourceName = report.source?.provider === "manual" ? t("aiHistory.manual") : report.source?.name;

  return <div className="space-y-3">
    <Surface as="section" padding="md" data-testid="financial-summary">
      <h2 className="text-base font-semibold text-platforma-ink">{t("analyticsWorkspace.cashMovement")}</h2>
      {report.state !== "available" ? <div className="mt-3" data-testid="financial-prerequisite">
        <StatusNotice tone={report.state === "stale" ? "warning" : "info"}
          title={t(report.state === "stale" ? "finance.stale" : "finance.unavailable")}
          details={<FinancialStatus report={report} inNotice />}
          action={connectionReason ? canViewConnections
            ? <Link className="platforma-focus-ring underline underline-offset-4" to="/app/integrations">{t("serviceStatus.openConnections")}</Link>
            : <span>{t("serviceStatus.askAdmin")}</span> : undefined}
        />
      </div> : <div className="mt-1 flex flex-wrap items-baseline gap-x-4 gap-y-1 text-xs text-platforma-subtle" data-testid="financial-status">
        {sourceName && <span>{t("finance.source", { name: sourceName })}</span>}
        {report.last_successful_sync_at && <span>{t("finance.asOf", { at: formatDateTime(report.last_successful_sync_at, business?.timezone, true, language) })}</span>}
        {report.last_recorded_at && <span>{t("aiHistory.lastRecorded", { at: formatDateTime(report.last_recorded_at, business?.timezone, true, language) })}</span>}
      </div>}
      {report.state !== "unavailable" && <dl className="mt-3 grid grid-cols-2 gap-2 sm:grid-cols-[minmax(0,1.3fr)_repeat(2,minmax(0,1fr))]">
        {(["net_receipts", "receipts", "refunds"] as const).map(key => {
          const change = comparison?.available ? comparison.financial_changes[key] : null;
          const previous = comparison?.available ? comparison.financial[key] : null;
          const isNet = key === "net_receipts";
          return <div key={key} className={`min-w-0 rounded-control border border-platforma-border p-2.5 sm:p-3 ${isNet ? "col-span-2 bg-surface-muted sm:col-span-1" : ""}`}>
            <dt className="text-sm font-medium text-platforma-subtle">{t(`finance.${key}`)}</dt>
            <dd className={`mt-1 break-words font-semibold tabular-nums text-platforma-ink ${isNet ? "text-2xl" : "text-lg sm:text-xl"}`}>
              {report[key] == null ? "—" : formatMoney(report[key], report.currency, language)}
            </dd>
            {change != null && previous != null && <dd className="mt-1 flex flex-wrap gap-x-3 gap-y-0.5 text-xs text-platforma-subtle">
              <span>{t("analyticsWorkspace.previous")}: {formatMoney(previous, report.currency, language)}</span>
              <span>{t("analyticsWorkspace.change")}: {Number(change) > 0 ? "+" : ""}{formatMoney(change, report.currency, language)}</span>
            </dd>}
          </div>;
        })}
      </dl>}
    </Surface>
    {business && user && <FinanceReportLinks business={business} user={user} report={report} />}
    {coverage && <Surface as="section" padding="md" data-testid="accrual-coverage">
      <div className="flex flex-wrap items-center justify-between gap-3">
        <div className="min-w-0">
          <h2 className="text-base font-semibold text-platforma-ink">{t("finance.accrualCoverage.title")}</h2>
          {coverage.posted_amount !== null && <p className="mt-1 break-words text-lg font-semibold tabular-nums text-platforma-ink">
            {formatMoney(coverage.posted_amount, report.currency, language)}
          </p>}
          <p className="mt-1 text-sm text-platforma-subtle">{t(`finance.accrualCoverage.${coverage.state}`)}</p>
        </div>
        {business && user && coverage.state === "partial" && <>
          <Button variant="secondary" className="min-h-11" onClick={() => setOpenedContext(context)}>{t("finance.accrualRegister.open")}</Button>
          <Dialog title={t("finance.accrualRegister.open")} open={openedContext === context} onClose={() => setOpenedContext(null)} size="lg">
            {openedContext === context && <AccrualRegisterDetails key={context} business={business.id} userId={user.id}
              period={report.period} currency={report.currency} />}
          </Dialog>
        </>}
      </div>
    </Surface>}
  </div>;
}
