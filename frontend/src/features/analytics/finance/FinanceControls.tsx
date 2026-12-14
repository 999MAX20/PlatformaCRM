import { ArrowRight, ArrowUpRight, Building2, CalendarDays, ChevronDown, Download, LoaderCircle, RefreshCw, TriangleAlert } from "lucide-react";
import { createContext, useContext, useEffect, useId, useRef, useState, type ReactNode } from "react";
import { Link } from "react-router";
import { normalizeAppError } from "../../../api/appError";
import { InlineFallback } from "../../../components/ui/FallbackSurfaces";
import { getSectionErrorScene } from "../../../components/ui/SectionReadFailure";
import { ErrorState } from "../../../components/ui/StateViews";
import { ActionMenu, type ActionMenuItem } from "../../../components/ui/ActionMenu";
import { Button } from "../../../components/ui/Button";
import { DatePickerPanel } from "../../../components/ui/DateRangePicker";
import { Select } from "../../../components/ui/Select";
import { useI18n } from "../../../lib/i18n";
import type { AnalyticsPeriod } from "../../../types/analyticsWorkspace";
import { financeDateFormat, periodLabel } from "./financeModel";

export function FinancePeriod({ value, today, disabled, onApply, allowFuture }: {
  value: AnalyticsPeriod; today: string; allowFuture?: boolean; disabled: boolean; onApply: (period: AnalyticsPeriod) => void;
}) {
  const { t, language } = useI18n();
  const [open, setOpen] = useState(false);
  const anchor = useRef<HTMLButtonElement>(null);
  const id = useId();
  const label = t("analyticsWorkspace.period");
  const date = financeDateFormat(language);
  const range = periodLabel(date, value);
  function close(restore = true) {
    setOpen(false);
    if (restore) anchor.current?.focus();
  }
  return <div className="fin-period" id="finance-range">
    <Button ref={anchor} variant="secondary" aria-label={`${label} ${range}`} title={range}
      aria-haspopup="dialog" aria-expanded={open} aria-controls={open ? id : undefined}
      disabled={disabled} onClick={() => setOpen(!open)}>
      <CalendarDays size={17} aria-hidden /><span>{range}</span><ChevronDown size={15} aria-hidden />
    </Button>
    {open && <DatePickerPanel id={id} anchor={anchor} label={label} today={today} min="0002-01-01" max={allowFuture ? "9998-12-31" : today}
      value={{ from: value.start, to: value.end }} onClose={close}
      onApply={({ from, to }) => { close(); onApply({ start: from, end: to }); }} />}
  </div>;
}

type Branch = { id: number; name: string };
const BranchLabel = createContext<{
  last?: Branch;
  remember: (value?: Branch) => void;
}>({ remember: () => {} });

// A new URL remounts the report, but the selector should not flash the numeric branch ID.
// Keep just its caption in memory, scoped to this user and business, never a previous report.
export function FinanceBranchScope({ children }: { children: ReactNode }) {
  const [last, remember] = useState<Branch>();
  return <BranchLabel.Provider value={{ last, remember }}>{children}</BranchLabel.Provider>;
}

export function FinanceBranch({ branches, value, unassigned, disabled, loading, onApply }: {
  branches: Branch[]; value?: string; unassigned?: boolean; loading?: boolean;
  disabled?: boolean; onApply: (branch?: string) => void;
}) {
  const { t } = useI18n();
  const { last, remember } = useContext(BranchLabel);
  const current = branches.find(row => String(row.id) === value);
  useEffect(() => {
    if (!loading) remember(current);
  }, [current, loading, remember]);
  const options = [{ value: "", label: t("branches.all") }, ...branches.map(({ id, name }) => ({ value: String(id), label: name }))];
  if (unassigned) options.push({ value: "unassigned", label: t("financeReconciliation.noBranch") });
  if (value && !options.some(item => item.value === value)) options.push({
    value, label: loading && last && String(last.id) === value ? last.name : t(loading ? "common.loading" : "fin.unknownBranch"),
  });
  const selected = options.find(item => item.value === (value || ""))!.label;
  return <div className="fin-branch" title={selected}>
    <Building2 aria-hidden size={17} />
    <Select aria-label={`${t("financeReconciliation.branch")} ${selected}`} options={options}
      disabled={disabled} value={value || ""} onChange={event => {
        remember(branches.find(row => String(row.id) === event.target.value));
        onApply(event.target.value || undefined);
      }} />
  </div>;
}

type ReportRead = {
  error: unknown;
  isFetching: boolean;
  refetch: (options: { cancelRefetch: boolean }) => Promise<unknown>;
};

// A gateway 503 can have no JSON retry flag. Apply the section's safe GET policy to
// the failed widget only. Commands and export requests keep their own recovery rules.
export function FinanceReadError({ query }: { query: ReportRead }) {
  const { t } = useI18n();
  const retry = () => query.refetch({ cancelRefetch: false });
  if (getSectionErrorScene(query.error) === "503") {
    return <InlineFallback inFlow error={{ ...normalizeAppError(query.error), retryable: true }}
      message={t("fin.failedBlock")} onRetry={retry} retrying={query.isFetching} />;
  }
  return <ErrorState inFlow error={query.error} retrying={query.isFetching} onReadRetry={retry} />;
}

export function ReportChanged({ busy, refresh }: { busy: boolean; refresh: () => Promise<unknown> }) {
  const { t } = useI18n();
  return <div role="alert" className="fin-notice">
    <TriangleAlert size={17} aria-hidden />
    <span>{t("financeBalances.changed")}</span>
    <button type="button" className="fin-jump" disabled={busy} aria-busy={busy} onClick={refresh}>
      <RefreshCw size={15} aria-hidden />{t("common.refresh")}
    </button>
  </div>;
}

export function ExportMenu({ items, busy }: { items: ActionMenuItem[]; busy: boolean }) {
  const { t } = useI18n();
  return <ActionMenu label={t("fin.export")} triggerClassName="fin-export" disabled={busy || !items.length}
    triggerContent={<>{busy ? <LoaderCircle size={17} aria-hidden className="animate-spin" /> : <Download size={17} aria-hidden />}
      <span>{t("fin.export")}</span></>} items={items} />;
}

export function Jump({ to, children }: { to: string; children: ReactNode }) {
  return <Link to={to} className="fin-jump">{children}<ArrowRight size={15} aria-hidden /></Link>;
}

export function Figure({ title, value, hint, to, onClick, accent, active }: {
  title: string; value: string; hint?: ReactNode; to?: string; onClick?: () => void; accent?: boolean; active?: boolean;
}) {
  const contents = <><span className="fin-figure-title">{title}{(to || onClick) && <ArrowUpRight size={14} aria-hidden />}</span>
    <strong>{value}</strong>{hint && <small>{hint}</small>}</>;
  const className = "fin-figure" + (accent ? " fin-accent" : "");
  if (to) return <Link className={className} to={to}>{contents}</Link>;
  if (onClick) return <button className={className} type="button" onClick={onClick} aria-pressed={active}>{contents}</button>;
  return <div className={className}>{contents}</div>;
}

export function Panel({ title, action, children, className = "" }: {
  title: ReactNode; action?: ReactNode; children: ReactNode; className?: string;
}) {
  return <section className={`fin-panel ${className}`}>
    <div className="fin-panel-heading"><h2>{title}</h2>{action}</div>
    {children}
  </section>;
}
