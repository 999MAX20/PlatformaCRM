import { keepPreviousData, useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { useEffect, useRef, useState } from "react";
import { Link, useSearchParams } from "react-router";

import { normalizeAppError } from "../../api/appError";
import {
  cashAccountingApi, cashShiftsApi, shiftReportAmountFields, type CashAccountingFilters, type CashAccountingReport,
  type CashShift, type CashShiftCommand, type CashShiftDetails, type CashShiftFilters,
} from "../../api/cashShifts";
import { CrmListAppliedFilters, CrmListToolbar, CrmListWorkspace } from "../../components/crm/CrmListWorkspace";
import { FileSpreadsheet, FileText } from "lucide-react";
import { Button } from "../../components/ui/Button";
import { Surface } from "../../components/ui/Card";
import { isCalendarDate } from "../../components/ui/DateRangePicker";
import { Input } from "../../components/ui/Input";
import { Dialog } from "../../components/ui/Overlay";
import { Select } from "../../components/ui/Select";
import { SectionForbidden } from "../../app/routeGuards";
import { EmptyState, ErrorState, ForbiddenState, LoadingState } from "../../components/ui/StateViews";
import { StatusNotice } from "../../components/ui/StatusNotice";
import { useActiveBusiness } from "../../hooks/useBusiness";
import { formatDate, formatDateTime, formatMoney } from "../../lib/format";
import { canViewAccountingReport, isManualDentalFinance } from "../../lib/financePilot";
import { useI18n } from "../../lib/i18n";
import { hasPermission } from "../../lib/permissions";
import type { Business, Id } from "../../types";
import type { CashflowExportFormat } from "../../types/analyticsWorkspace";
import { exactFinanceAmounts } from "../analytics/financeAmounts";
import { ExportMenu, FinanceBranch } from "../analytics/finance/FinanceControls";
import { FiltersDialog, FinanceScreen, Records, Segments } from "../analytics/finance/FinancePanels";
import { useAuth } from "../auth/AuthProvider";
import { CashExpenseDialog } from "./CashExpenseDialog";
import { AccountingActions, reportFormats, useAccountingFile } from "./AccountingFiles";
import { AccountingLedgerView, AccountingNavigation, accountingRegister } from "./AccountingReports";

export default function CashShiftsPage() {
  const { business, error, isLoading } = useActiveBusiness();
  const { user } = useAuth();
  const [params] = useSearchParams();
  if (isLoading) return <LoadingState scope="page" />;
  if (error) return <ErrorState error={error} />;
  if (!business || !user) return null;
  const director = String(business.owner) === String(user.id);
  const directorReport = director && isManualDentalFinance(business) && Boolean(business.cash_shifts_enabled);
  const accountant = !director && canViewAccountingReport(user, business);
  if (accountant || params.get("report") === "accounting") {
    if (!accountant && !directorReport) return <SectionForbidden />;
    return <CashAccountingWorkspace key={String(business.id) + ":" + user.id} businessId={business.id} userId={user.id}
      showShifts={directorReport} timezone={business.timezone} />;
  }
  if (!hasPermission(user, business.id, "payments")) return <ForbiddenState />;
  return <CashShiftsWorkspace key={`${business.id}:${user.id}`} business={business} userId={user.id}
    directorReport={directorReport} canViewPayments={hasPermission(user, business.id, "payments") && hasPermission(user, business.id, "clients")} />;
}

// Operational shift controls stay outside the read-only reports.
type AccountingAccess = { businessId: Id; userId: Id; showShifts: boolean };
function CashAccountingWorkspace({ businessId, userId, showShifts, timezone }: AccountingAccess & { timezone: string }) {
  const [params] = useSearchParams();
  const register = accountingRegister(params.get("register"));
  const { t } = useI18n();
  const [denied, setDenied] = useState(false);
  // Unmount the report, including its filters, file controls and zero-retention query.
  if (denied) return <ForbiddenState />;
  return <FinanceScreen title={t("fin.accounting")}>
    <AccountingNavigation register={register} />
    {register
      ? <AccountingLedgerView key={register} businessId={businessId} userId={userId} timezone={timezone}
          register={register} onDenied={() => setDenied(true)} />
      : <AccountingReport businessId={businessId} userId={userId} showShifts={showShifts} onDenied={() => setDenied(true)} />}
  </FinanceScreen>;
}

const accountingAmounts = ["receipts", "refunds", "expenses", "net"] as const;
const accountingFilterKeys = ["branch_id", "register_id", "shift_id", "opened_from", "opened_to"] as const;

function AccountingReport({ businessId, userId, showShifts, onDenied }: AccountingAccess & { onDenied: () => void }) {
  const { t, language } = useI18n();
  const [filters, setFilters] = useState<CashAccountingFilters>({});
  const [draft, setDraft] = useState<CashAccountingFilters>({});
  const preview = useQuery({
    queryKey: ["cash-accounting-report", businessId, userId, filters],
    queryFn: ({ signal }) => cashAccountingApi.preview(businessId, filters, signal),
    retry: false, gcTime: 0, refetchOnWindowFocus: false,
  });
  const { file, request } = useAccountingFile();
  const failure = preview.error ?? file.error;
  const status = failure && normalizeAppError(failure).status;
  const denied = status === 403 || status === 401;
  useEffect(() => { if (denied) onDenied(); }, [denied, onDenied]);
  if (denied) return <ForbiddenState />;

  const result = preview.data;
  const report = result?.state === "ready" ? result : undefined;
  const busy = preview.isFetching || file.isPending;
  const changed = accountingFilterKeys.some(key => draft[key] !== filters[key]);
  const valid = [draft.branch_id, draft.register_id, draft.shift_id].every(id => id === undefined || (Number.isSafeInteger(id) && id > 0))
    && (!draft.opened_from || !draft.opened_to || draft.opened_from <= draft.opened_to)
    && [draft.opened_from, draft.opened_to].every(day => !day || (isCalendarDate(day) && day >= "0002-01-01" && day <= "9998-12-31"));
  function apply(next: CashAccountingFilters) {
    if (busy) return;
    request.current?.abort();
    file.reset();
    setDraft(next);
    if (accountingFilterKeys.every(key => next[key] === filters[key])) void preview.refetch();
    else setFilters(next);
  }
  const all = { value: "", label: t("common.all") };
  const registers = report?.registers.filter(row => !draft.branch_id || row.branch === draft.branch_id) ?? [];
  const shifts = report?.shifts.filter(row => (!draft.branch_id || row.register.branch === draft.branch_id)
    && (!draft.register_id || row.register.id === draft.register_id)) ?? [];
  const selectors = [
    { key: "branch_id", label: t("branches.branch"),
      options: report?.branches.map(row => ({ value: row.id, label: row.name })) ?? [] },
    { key: "register_id", label: t("cashShifts.register"),
      options: registers.map(row => ({ value: row.id, label: `${row.name} · ${row.branch_name}` })) },
    { key: "shift_id", label: t("cashShifts.selectShift"),
      options: shifts.map(row => ({ value: row.id,
        label: `#${row.id} · ${row.register.name} · ${formatDateTime(row.opened_at, report?.timezone, true, language)}` })) },
  ] as const;
  function selectFilter(key: typeof selectors[number]["key"], value: string) {
    const next = { ...draft, [key]: value ? Number(value) : undefined };
    if (key === "branch_id") next.register_id = undefined;
    if (key !== "shift_id") next.shift_id = undefined;
    setDraft(next);
  }
  const money = exactFinanceAmounts(language).money;
  return <CrmListWorkspace title={t("financeCashflow.movements")} testId="cash-accounting-report" busy={busy}
    backLink={showShifts && <Link className="entity-text-link platforma-focus-ring inline-flex min-h-11 items-center"
      to="/app/finance/shifts">{t("cashShifts.title")}</Link>}>
    <CrmListToolbar compactFilters onSubmit={event => {
      event.preventDefault();
      if (valid) apply(draft);
    }}>
      <div className="min-w-0 sm:w-40">
        <Input type="date" label={t("cashShifts.openedFrom")} min="0002-01-01" max={draft.opened_to || "9998-12-31"}
          value={draft.opened_from ?? ""} disabled={busy}
          onChange={event => setDraft({ ...draft, opened_from: event.target.value || undefined, shift_id: undefined })} />
      </div>
      <div className="min-w-0 sm:w-40">
        <Input type="date" label={t("cashShifts.openedTo")} min={draft.opened_from || "0002-01-01"} max="9998-12-31"
          value={draft.opened_to ?? ""} disabled={busy}
          onChange={event => setDraft({ ...draft, opened_to: event.target.value || undefined, shift_id: undefined })} />
      </div>
      {selectors.map(({ key, label, options }) => (
        <div key={key} className={key === "shift_id" ? "col-span-2 min-w-0 sm:w-56" : "min-w-0 sm:w-44"}>
          {!report && (result?.state === "too_many" || preview.error)
            ? <Input label={`${label} №`} type="number" min="1" step="1" value={draft[key] ?? ""} disabled={busy}
                onChange={event => selectFilter(key, event.target.value)} />
            : <Select label={label} value={draft[key] ?? ""} disabled={busy || !report}
                options={[all, ...options]} onChange={event => selectFilter(key, event.target.value)} />}
        </div>
      ))}
      <Button type="submit" disabled={busy || !valid}>{t("financeCashflow.show")}</Button>
      <Button type="button" variant="secondary" disabled={busy} onClick={() => apply({})}>{t("common.reset")}</Button>
    </CrmListToolbar>
    {status === 409 ? <StatusNotice tone="warning" title={t("cashShifts.exportChanged")}
      action={<Button variant="secondary" disabled={busy} onClick={() => apply(filters)}>{t("common.refresh")}</Button>} />
      : failure ? <ErrorState error={failure} action={<Button variant="secondary" disabled={busy}
        onClick={() => apply(filters)}>{t("common.refresh")}</Button>} /> : null}
    {preview.isFetching ? <LoadingState /> : result?.state === "too_many" ?
      <StatusNotice tone="info" title={t("financeCashflow.tooMany", { limit: result.limit })} /> :
      report && !preview.error && status !== 409 && <>
        <Surface padding="md" as="section" className="space-y-3">
          <div className="flex flex-wrap items-center justify-between gap-2">
            <h2 className="font-semibold">{t("cashShifts.reportSummary")}</h2>
            <span className="text-sm text-platforma-subtle">{t("payments.count", { count: report.count })}</span>
          </div>
          <dl className="grid grid-cols-2 gap-3 md:grid-cols-4">
            {accountingAmounts.map(key => <div key={key} className="min-w-0">
              <dt className="text-sm text-platforma-subtle">{t(`financeCashflow.${key}`)}</dt>
              <dd className="break-words font-semibold tabular-nums">{money(report.totals[key])}</dd>
            </div>)}
          </dl>
          <AccountingActions report={report} file={file} disabled={busy || changed} />
        </Surface>
        <AccountingRows key={report.revision} report={report} />
      </>}
  </CrmListWorkspace>;
}

function AccountingRows({ report }: { report: CashAccountingReport }) {
  const { t, language } = useI18n();
  const [limit, setLimit] = useState(50);
  if (!report.rows.length) return <EmptyState title={t("common.noResults")} />;
  const registers = new Map(report.registers.map(item => [item.id, item]));
  const money = exactFinanceAmounts(language).money;
  return <>
    <div className="min-w-0 overflow-x-auto rounded-card border border-platforma-border">
      <table className="w-full text-left text-sm" aria-label={t("financeCashflow.movements")}>
        <thead className="bg-surface-muted"><tr>
          {["financeJournal.kind", "financePeriods.postingDate", "cashShifts.selectShift",
            "analyticsWorkspace.source", "payments.amount"].map(key =>
            <th key={key} scope="col" className="px-3 py-2 font-medium last:text-right">{t(key)}</th>)}
        </tr></thead>
        <tbody className="divide-y divide-platforma-border">
          {report.rows.slice(0, limit).map(row => {
            const register = registers.get(row.register_id);
            return <tr key={row.id}>
              <th scope="row" className="px-3 py-2 font-medium">{t(`financeJournal.${row.kind}`)} #{row.id}</th>
              <td className="whitespace-nowrap px-3 py-2">{formatDate(row.posting_date, "UTC", language)}
                {row.source_date !== row.posting_date && <div className="text-xs text-platforma-subtle">
                  {t("financePeriods.sourceDate")} · {formatDate(row.source_date, "UTC", language)}</div>}</td>
              <td className="px-3 py-2">#{row.shift_id} · {register?.name ?? `#${row.register_id}`}
                <div className="text-xs text-platforma-subtle">{register?.branch_name ?? `#${row.branch_id}`}</div></td>
              <td className="px-3 py-2">{row.expense_id !== null
                ? t("financeJournal.source.expense", { id: row.expense_id })
                : t("financeJournal.source.payment", { id: row.payment_id! })}
                {row.original_payment_id !== null && <div className="text-xs text-platforma-subtle">
                  {t("financeJournal.source.payment", { id: row.original_payment_id })}</div>}</td>
              <td className="whitespace-nowrap px-3 py-2 text-right font-medium tabular-nums">{money(row.amount)}</td>
            </tr>;
          })}
        </tbody>
      </table>
    </div>
    {limit < report.rows.length && <Button variant="secondary" onClick={() => setLimit(n => n + 50)}>{t("common.showMore")}</Button>}
  </>;
}

function CashShiftsWorkspace({ business, userId, canViewPayments, directorReport }: {
  business: Business; userId: Id; canViewPayments: boolean; directorReport: boolean;
}) {
  const { t, language } = useI18n();
  const cache = useQueryClient();
  const [params] = useSearchParams();
  const pilot = isManualDentalFinance(business);
  const requestedBranch = params.get("branch_id") ?? "";
  const openedFrom = params.get("opened_from") ?? "";
  const openedTo = params.get("opened_to") ?? "";
  const [selection, setSelection] = useState<Id | null>(null);
  const [setup, setSetup] = useState<"register" | "open" | null>(null);
  const [registerName, setRegisterName] = useState("");
  const [branch, setBranch] = useState("");
  const [register, setRegister] = useState("");
  const [opening, setOpening] = useState("");
  const [filters, setFilters] = useState<CashShiftFilters>(() => ({
    ...(isCalendarDate(openedFrom) && isCalendarDate(openedTo)
      && openedFrom >= "0002-01-01" && openedTo <= "9998-12-31" && openedFrom <= openedTo
      ? { opened_from: openedFrom, opened_to: openedTo } : {}),
    ...(/^[1-9]\d{0,14}$/.test(requestedBranch) ? { branch_id: Number(requestedBranch) } : {}),
  }));
  const [filterDraft, setFilterDraft] = useState<CashShiftFilters>(filters);
  const lastSubmission = useRef<{ payload: string; key: string } | null>(null);
  const queryKey = ["cash-shifts", userId, business.id];
  const list = useQuery({
    queryKey: [...queryKey, "history", filters], queryFn: ({ signal }) => cashShiftsApi.list(business.id, filters, signal),
    retry: false, placeholderData: keepPreviousData, gcTime: 0,
  });
  const displayedShifts = list.isPlaceholderData ? undefined : list.data?.shifts;
  const selected = displayedShifts?.find(shift => shift.id === selection)?.id;
  const detail = useQuery({
    queryKey: [...queryKey, "detail", selected],
    queryFn: ({ signal }) => cashShiftsApi.detail(business.id, selected!, signal),
    enabled: selected !== undefined && !list.error, retry: false, gcTime: 0,
  });
  const download = useMutation({
    mutationFn: (options: { revision: string; format: CashflowExportFormat }) =>
      cashShiftsApi.download(business.id, filters, { ...options, language }),
  });
  const submit = useMutation({
    mutationFn: (command: CashShiftCommand) => {
      const payload = JSON.stringify(command);
      if (lastSubmission.current?.payload !== payload) lastSubmission.current = { payload, key: crypto.randomUUID() };
      return cashShiftsApi.command(business.id, command, lastSubmission.current.key);
    },
    onSuccess: (result, command) => {
      download.reset();
      if (command.action === "open") {
        const branchOnly = pilot && filters.branch_id ? { branch_id: filters.branch_id } : {};
        setFilters(branchOnly);
        setFilterDraft(branchOnly);
      }
      if ("state" in result) setSelection(result.id);
      setSetup(null);
      return Promise.all([cache.invalidateQueries({ queryKey }), cache.invalidateQueries({ queryKey: ["finance-cash-status", business.id] })]);
    },
  });
  function openSetup(mode: "register" | "open") {
    submit.reset();
    setRegisterName("");
    setOpening("");
    setSetup(mode);
  }
  function resetFilters() {
    submit.reset();
    download.reset();
    setSelection(null);
    setFilters({});
    setFilterDraft({});
  }
  function applyFilters(next: CashShiftFilters) {
    submit.reset();
    download.reset();
    setSelection(null);
    if (JSON.stringify(next) === JSON.stringify(filters)) void list.refetch();
    else setFilters(next);
  }

  if (list.isPending) return <LoadingState scope="page" />;
  if (list.error) return <div className="space-y-3">
    <ErrorState error={list.error} onReadRetry={() => list.refetch()} />
    {Object.values(filters).some(Boolean) && <Button variant="secondary" onClick={resetFilters}>{t("common.reset")}</Button>}
  </div>;
  const data = list.data;
  const exportStatus = list.isPlaceholderData ? undefined : data.export;
  const exportChanged = download.error && normalizeAppError(download.error).status === 409;
  const available = new Set(data.available_register_ids);
  const availableRegisters = data.registers.filter(item => available.has(item.id)
    && (!pilot || !filters.branch_id || item.branch === filters.branch_id));
  const filterRegisters = data.registers.filter(item => !filterDraft.branch_id || item.branch === filterDraft.branch_id);
  const { opened_from: from, opened_to: to } = filterDraft;
  const validDate = (value?: string) => !value || (isCalendarDate(value) && value >= "0002-01-01" && value <= "9998-12-31");
  const validFilters = validDate(from) && validDate(to) && (!from || !to || from <= to);
  const emptyOption = { value: "", label: t("common.all") };
  const branchValue = branch || String((pilot && filters.branch_id) || data.branches[0]?.id || "");
  const registerValue = register && availableRegisters.some(item => String(item.id) === register)
    ? register : String(availableRegisters[0]?.id ?? "");
  const money = (amount: string | null) => amount === null ? "—" : formatMoney(amount, "KZT", language);
  const reportMoney = exactFinanceAmounts(language).money;
  const applied = [
    { key: "opened_from", value: filters.opened_from, label: filters.opened_from ? `${t("cashShifts.openedFrom")} ${formatDate(filters.opened_from, "UTC", language)}` : "" },
    { key: "opened_to", value: filters.opened_to, label: filters.opened_to ? `${t("cashShifts.openedTo")} ${formatDate(filters.opened_to, "UTC", language)}` : "" },
    { key: "branch_id", value: filters.branch_id, label: data.history_branches.find(item => item.id === filters.branch_id)?.name ?? `#${filters.branch_id}` },
    { key: "register_id", value: filters.register_id, label: data.registers.find(item => item.id === filters.register_id)?.name ?? `#${filters.register_id}` },
    { key: "state", value: filters.state, label: filters.state ? t(`cashShifts.state.${filters.state}`) : "" },
    { key: "opened_by_id", value: data.history_openers ? filters.opened_by_id : undefined, label: data.history_openers?.find(item => item.id === filters.opened_by_id)?.name || `#${filters.opened_by_id}` },
  ].filter(filter => filter.value).map(({ key, label }) => ({
    key, label, clear: () => {
      const cleared = key === "branch_id" ? { branch_id: undefined, register_id: undefined } : { [key]: undefined };
      setFilterDraft(previous => ({ ...previous, ...cleared }));
      applyFilters({ ...filters, ...cleared });
    },
  }));
  const filterBusy = list.isFetching || download.isPending;
  const openDetail = (shift: CashShift) => { submit.reset(); setSelection(shift.id); };
  const current = displayedShifts?.filter(row => row.state !== "closed") ?? [];
  const badge = (row: CashShift) => <span className={"fin-tag " + (row.state === "open" ? "ok" : row.state === "review" ? "warn" : "")}>
    {t(`cashShifts.state.${row.state}`)}
  </span>;
  const change = (next: CashShiftFilters) => { setFilterDraft(next); applyFilters(next); };
  return <FinanceScreen title={t("cashShifts.title")} testId="cash-shifts" busy={list.isFetching}
    scope={filters.opened_from && filters.opened_to ? { start: filters.opened_from, end: filters.opened_to,
      branch: filters.branch_id?.toString() } : undefined} actions={<>
      <FinanceBranch branches={data.history_branches} value={filters.branch_id?.toString()} disabled={filterBusy}
        onApply={value => change({ ...filters, branch_id: Number(value) || undefined, register_id: undefined })} />
        {directorReport && <Link className="fin-ctrl"
          to="?report=accounting">{t("fin.accounting")}</Link>}
        {data.can_manage && data.branches.length > 0 && <Button className="min-h-11" variant="secondary" onClick={() => openSetup("register")}>{t("cashShifts.addRegister")}</Button>}
        {data.can_operate && <Button className="min-h-11" disabled={!availableRegisters.length || list.isPlaceholderData}
          onClick={() => openSetup("open")}>{t("cashShifts.open")}</Button>}
    </>}>
    {current.length > 0 && <div className="fin-pair">{current.map(row =>
      <article key={row.id} className="fin-group fin-pad fin-stack">
        <div className="fin-bar"><h2>{row.register.name}</h2>{badge(row)}</div>
        <p className="fin-note">{row.register.branch_name} · {formatDateTime(row.opened_at, business.timezone, true, language)}</p>
        <div className="fin-bar"><div><p className="fin-note">{t("cashShifts.expected_amount")}</p>
          <strong className="fin-amount">{money(row.expected_amount)}</strong></div>
          <Button variant="secondary" onClick={() => openDetail(row)}>{t("fin.details")} #{row.id}</Button>
        </div>
      </article>)}</div>}
    <section className="fin-group">
      <div className="fin-bar"><h2>{t("fin.history")}</h2><div className="fin-tools" data-testid="cash-shifts-toolbar">
        <Segments label={t("cashShifts.statusFilter")} disabled={filterBusy} value={filters.state ?? ""}
          options={[{ value: "", label: t("common.all") }, { value: "open", label: t("fin.openShifts") },
            { value: "review", label: t("cashShifts.state.review") }, { value: "closed", label: t("fin.closedShifts") }]}
          onChange={state => change({ ...filters, state: state || undefined })} />
        <FiltersDialog busy={filterBusy} disabled={!validFilters} applied={!!applied.length}
          onOpen={() => setFilterDraft(filters)} onReset={resetFilters}
          onApply={() => change({ ...filterDraft, opened_by_id: data.history_openers ? filterDraft.opened_by_id : undefined })}>
        <div className="min-w-0">
          <Input type="date" label={t("cashShifts.openedFrom")} min="0002-01-01" max={to || "9998-12-31"} value={from ?? ""}
            onChange={event => setFilterDraft({ ...filterDraft, opened_from: event.target.value || undefined })} />
        </div>
        <div className="min-w-0">
          <Input type="date" label={t("cashShifts.openedTo")} min={from || "0002-01-01"} max="9998-12-31" value={to ?? ""}
            onChange={event => setFilterDraft({ ...filterDraft, opened_to: event.target.value || undefined })} />
        </div>
        <div className="min-w-0">
          <Select label={t("cashShifts.register")} value={filterDraft.register_id ?? ""}
            options={[emptyOption, ...filterRegisters.map(item => ({ value: item.id, label: `${item.name} · ${item.branch_name}` }))]}
            onChange={event => setFilterDraft({ ...filterDraft, register_id: Number(event.target.value) || undefined })} />
        </div>
            <Select label={t("branches.branch")} value={filterDraft.branch_id ?? ""}
              options={[emptyOption, ...data.history_branches.map(item => ({ value: item.id, label: item.name }))]}
              onChange={event => setFilterDraft({ ...filterDraft, branch_id: Number(event.target.value) || undefined, register_id: undefined })} />
            <Select label={t("cashShifts.statusFilter")} value={filterDraft.state ?? ""}
              options={[emptyOption, ...(["open", "review", "closed"] as const).map(value => ({ value, label: t(`cashShifts.state.${value}`) }))]}
              onChange={event => setFilterDraft({ ...filterDraft, state: (event.target.value || undefined) as CashShiftFilters["state"] })} />
            {data.history_openers && <Select label={t("cashShifts.openedByFilter")} value={filterDraft.opened_by_id ?? ""}
              options={[emptyOption, ...data.history_openers.map(item => ({
                value: item.id, label: item.name ? `№ ${item.id} · ${item.name}` : `№ ${item.id}`,
              }))]} onChange={event => setFilterDraft({ ...filterDraft, opened_by_id: Number(event.target.value) || undefined })} />}
        </FiltersDialog>
        {exportStatus?.state === "ready" && <ExportMenu busy={filterBusy} items={reportFormats.map(format => ({
          key: format, icon: format === "pdf" ? FileText : FileSpreadsheet,
          label: t("financeCashflow.exportFormat", { format: format.toUpperCase() }),
          disabled: Boolean(exportChanged), onSelect: () => download.mutate({ revision: exportStatus.revision, format }),
        }))} />}
      </div></div>
    <CrmListAppliedFilters filters={applied} disabled={filterBusy} />
    {exportStatus?.state === "too_many" && <StatusNotice tone="info" title={t("cashShifts.exportLimit", { limit: exportStatus.limit })} />}
    {download.error && (exportChanged ? <StatusNotice tone="warning" title={t("cashShifts.exportChanged")}
      action={<Button variant="secondary" isLoading={list.isFetching} onClick={() => {
        void list.refetch().then(result => { if (!result.error) download.reset(); });
      }}>{t("common.retry")}</Button>} /> : <ErrorState error={download.error} />)}
      {!displayedShifts ? <LoadingState /> : !displayedShifts.length
        ? <EmptyState title={t(applied.length ? "common.noResults" : "cashShifts.empty")} description={t("cashShifts.scope")} />
        : <Records label={t("fin.history")} rows={displayedShifts} rowKey={row => row.id} columns={[
          { title: t("cashShifts.register"), cell: row => <div><strong>{row.register.name}</strong><p className="fin-note">{row.register.branch_name}</p></div> },
          { title: t("fin.shift"), cell: row => <div>{formatDateTime(row.opened_at, business.timezone, true, language)}
            {row.closed_at && <p className="fin-note">{formatDateTime(row.closed_at, business.timezone, true, language)}</p>}</div> },
          { title: t("fin.status"), cell: badge },
          ...shiftReportAmountFields.map(field => ({ title: t(`cashShifts.${field}`), numeric: true, cell: (row: CashShift) => money(row[field] ?? null) })),
          { title: t("fin.details"), cell: row => <button className="fin-ctrl" onClick={() => openDetail(row)}>#{row.id}</button> },
        ]} />}
      {exportStatus?.state === "ready" && <details className="fin-fold" data-testid="cash-shifts-results">
        <summary>{t("cashShifts.reportSummary")} · {t("cashShifts.reportCount", { count: exportStatus.count })}</summary>
      <dl className="grid min-w-0 grid-cols-2 gap-3 text-sm sm:grid-cols-4">
        {shiftReportAmountFields.map(field => <div key={field} className="min-w-0">
          <dt className="break-words text-platforma-subtle">{t(field === "expenses" ? "financeCashflow.expenses" : `cashShifts.${field}`)}</dt>
          <dd className="break-words font-semibold tabular-nums">{reportMoney(exportStatus.totals[field])}</dd>
        </div>)}
      </dl>
      {exportStatus.uncounted > 0 && <p className="text-sm text-platforma-subtle">
        {t("cashShifts.reportUncounted", { count: exportStatus.uncounted })}
      </p>}
      </details>}
      <div className="fin-bar"><p className="fin-note">{t("cashShifts.scope")}</p>
        {canViewPayments && <Link className="fin-ctrl" to="/app/payments">{t("payments.title")}</Link>}</div>
    </section>
    <Dialog size="lg" open={selected !== undefined && !setup} title={t("fin.shift") + " #" + selected}
      fitVisualViewport backdropBlur={false} onClose={() => { if (!submit.isPending) setSelection(null); }}>
      {detail.isPending ? <LoadingState /> : detail.error ? <ErrorState error={detail.error} onReadRetry={() => detail.refetch()} /> :
        detail.data && <CashShiftDetail key={detail.data.id} shift={detail.data} business={business} canOperate={data.can_operate}
          canManage={data.can_manage} busy={submit.isPending} error={setup ? null : submit.error} money={money}
          onRefresh={() => { submit.reset(); void detail.refetch(); void cache.invalidateQueries({ queryKey }); }} submit={command => submit.mutate(command)} />}
    </Dialog>
    <Dialog title={t(setup === "register" ? "cashShifts.addRegister" : "cashShifts.open")}
      open={setup !== null} onClose={() => { if (!submit.isPending) { submit.reset(); setSetup(null); } }} size="sm">
      {setup && <form className="space-y-4" onSubmit={event => {
        event.preventDefault();
        if (setup === "register") submit.mutate({ action: setup, branch_id: Number(branchValue), name: registerName.trim() });
        else submit.mutate({ action: setup, register_id: Number(registerValue), opening_amount: opening });
      }}>
        {setup === "register" ? <>
          <Select required label={t("branches.branch")} value={branchValue} onChange={event => setBranch(event.target.value)}
            options={data.branches.map(item => ({ value: String(item.id), label: item.name }))} />
          <Input required label={t("cashShifts.registerName")} maxLength={100} value={registerName} onChange={event => setRegisterName(event.target.value)} />
        </> : <>
          <Select required label={t("cashShifts.register")} value={registerValue} onChange={event => setRegister(event.target.value)}
            options={availableRegisters.map(item => ({ value: String(item.id), label: `${item.name} · ${item.branch_name}` }))} />
          <Input label={t("cashShifts.opening_amount")} type="number" min="0" step="0.01" required value={opening}
            onChange={event => setOpening(event.target.value)} />
        </>}
        {submit.error && <ErrorState error={submit.error} />}
        <Button type="submit" isLoading={submit.isPending} disabled={setup === "register" ? !registerName.trim() || !branchValue : !registerValue || !opening}>
          {t(setup === "register" ? "common.save" : "cashShifts.open")}
        </Button>
      </form>}
    </Dialog>
  </FinanceScreen>;
}

function CashShiftDetail({ shift, business, canOperate, canManage, busy, error, money, onRefresh, submit }: {
  shift: CashShiftDetails;
  business: Business; canOperate: boolean; canManage: boolean; busy: boolean; error: unknown;
  money: (amount: string | null) => string; onRefresh: () => void; submit: (command: CashShiftCommand) => void;
}) {
  const { t, language } = useI18n();
  const [counted, setCounted] = useState("");
  const [reason, setReason] = useState("");
  const [payment, setPayment] = useState("");
  const [expenseOpen, setExpenseOpen] = useState(false);
  const scope = { shiftId: shift.id, revision: shift.revision };
  const hasCandidates = shift.candidate_payments.length > 0;
  const differs = counted !== "" && Number(counted) !== Number(shift.expected_amount);
  return <Surface padding="md" as="section" className="min-w-0 space-y-4">
    <div className="flex flex-wrap items-start justify-between gap-2">
      <div className="min-w-0">
        <h2 className="break-words text-lg font-semibold">{shift.register.name}</h2>
        <p className="text-sm text-platforma-subtle">{shift.register.branch_name} · #{shift.id}</p>
      </div>
      <p role="status" className="text-sm font-semibold">{t(`cashShifts.state.${shift.state}`)}</p>
    </div>
    <p className="text-sm text-platforma-subtle">{formatDateTime(shift.opened_at, business.timezone, true, language)}
      {shift.closed_at && ` – ${formatDateTime(shift.closed_at, business.timezone, true, language)}`}</p>
    <dl className="grid gap-3 sm:grid-cols-3">
      {(["opening_amount", "receipts", "refunds", "expected_amount", "counted_amount", "difference"] as const).map(metric => (
        <div key={metric}><dt className="text-sm text-platforma-subtle">{t(`cashShifts.${metric}`)}</dt>
          <dd className="break-words font-semibold tabular-nums">{money(shift[metric])}</dd></div>
      ))}
      {shift.expenses && Number(shift.expenses) !== 0 && <div><dt>{t("financeCashflow.expenses")}</dt><dd className="font-semibold tabular-nums">{money(shift.expenses)}</dd></div>}
    </dl>
    {!!shift.posted_expenses?.length && <CashShiftExpenseList key={`${business.id}-${shift.id}-${shift.revision}`}
      shift={shift} businessId={business.id} money={money} onRefresh={onRefresh} />}
    {shift.state === "open" && shift.can_post_expense && <Button variant="secondary" disabled={busy}
      onClick={() => setExpenseOpen(true)}>{t("financeExpenses.postCash")}</Button>}
    {expenseOpen && <CashExpenseDialog business={business.id} shift={shift}
      onClose={() => { setExpenseOpen(false); onRefresh(); }} onSaved={() => { setExpenseOpen(false); onRefresh(); }} />}
    {shift.reason && <p className="break-words text-sm text-platforma-subtle">{shift.reason}</p>}
    {error != null && <ErrorState error={error} action={<Button variant="secondary" onClick={onRefresh}>{t("analyticsWorkspace.refresh")}</Button>} />}
    {shift.state === "open" && canOperate && (
      hasCandidates ? <form className="space-y-3 border-t border-platforma-border pt-3" onSubmit={event => {
        event.preventDefault();
        submit({ action: "link", ...scope, payment_id: Number(payment) });
        setPayment("");
      }}>
        <p className="text-sm text-platforma-subtle">{t("cashShifts.linkHelp")}</p>
        <Select label={t("cashShifts.payment")} required value={payment} onChange={event => setPayment(event.target.value)}
          options={[{ value: "", label: t("cashShifts.selectPayment") }, ...shift.candidate_payments.map(item => ({
            value: String(item.id), label: `#${item.id} · ${t(item.kind === "receipt" ? "payments.receipt" : "payments.refundKind")} · ${money(item.amount)} · ${formatDateTime(item.occurred_at, business.timezone, true, language)}`,
          }))]} />
        <Button type="submit" variant="secondary" disabled={!payment} isLoading={busy}>{t("cashShifts.link")}</Button>
      </form> : <form className="space-y-3 border-t border-platforma-border pt-3" onSubmit={event => {
        event.preventDefault();
        submit({ action: "count", ...scope, counted_amount: counted, reason });
      }}>
        <Input label={t("cashShifts.counted_amount")} type="number" min="0" step="0.01" required
          value={counted} onChange={event => setCounted(event.target.value)} />
        {differs && <Input label={t("cashShifts.reason")} maxLength={300} required value={reason} onChange={event => setReason(event.target.value)} />}
        <Button type="submit" disabled={!counted || (differs && !reason.trim())} isLoading={busy}>{t("cashShifts.count")}</Button>
      </form>
    )}
    {shift.state === "review" && canManage && <Button isLoading={busy}
      onClick={() => submit({ action: "confirm", ...scope })}>{t("cashShifts.confirm")}</Button>}
  </Surface>;
}

function CashShiftExpenseList({ shift, businessId, money, onRefresh }: {
  shift: CashShiftDetails; businessId: Id; money: (amount: string | null) => string; onRefresh: () => void;
}) {
  const { t } = useI18n();
  const [rows, setRows] = useState(shift.posted_expenses);
  const [before, setBefore] = useState(shift.expenses_before);
  const next = useMutation({
    mutationFn: (cursor: Id) => cashShiftsApi.expenses(businessId, shift.id, shift.revision, cursor),
    onSuccess: page => {
      setRows(current => [...current, ...page.posted_expenses]);
      setBefore(page.expenses_before);
    },
  });
  return <>
    <ul className="space-y-1" aria-label={t("financeCashflow.expenses")}>
      {rows.map(row => <li key={row.id} className="flex flex-wrap justify-between gap-2">
        <span className="min-w-0 break-words">#{row.id} · {row.title}</span><span className="tabular-nums">{money(row.amount)}</span>
      </li>)}
    </ul>
    {next.error && <ErrorState error={next.error} action={<Button variant="secondary" onClick={onRefresh}>{t("analyticsWorkspace.refresh")}</Button>} />}
    {before != null && <Button variant="secondary" isLoading={next.isPending} onClick={() => next.mutate(before)}>
      {t("common.showMore")}
    </Button>}
  </>;
}
