import { keepPreviousData, useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { useEffect, useRef, useState } from "react";
import { Link, useSearchParams } from "react-router";

import { normalizeAppError } from "../../api/appError";
import { cashShiftsApi, shiftReportAmountFields, type CashShift, type CashShiftCommand, type CashShiftDetails, type CashShiftFilters } from "../../api/cashShifts";
import { CrmListAppliedFilters, CrmListFilterDialog, CrmListToolbar, CrmListWorkspace } from "../../components/crm/CrmListWorkspace";
import { usePageHeader } from "../../components/layout/PageHeaderContext";
import { Button } from "../../components/ui/Button";
import { Surface } from "../../components/ui/Card";
import { isCalendarDate } from "../../components/ui/DateRangePicker";
import { Input } from "../../components/ui/Input";
import { Dialog } from "../../components/ui/Overlay";
import { Select } from "../../components/ui/Select";
import { EmptyState, ErrorState, LoadingState } from "../../components/ui/StateViews";
import { StatusNotice } from "../../components/ui/StatusNotice";
import { useActiveBusiness } from "../../hooks/useBusiness";
import { formatDate, formatDateTime, formatMoney } from "../../lib/format";
import { isManualDentalFinance } from "../../lib/financePilot";
import { useI18n } from "../../lib/i18n";
import { hasPermission } from "../../lib/permissions";
import type { Business, Id } from "../../types";
import type { CashflowExportFormat } from "../../types/analyticsWorkspace";
import { exactFinanceAmounts } from "../analytics/financeAmounts";
import { FinancePilotTabs } from "../analytics/FinancePilotTabs";
import { useAuth } from "../auth/AuthProvider";
import { CashExpenseDialog } from "./CashExpenseDialog";

const reportFormats = ["csv", "xlsx", "pdf"] as const;

export default function CashShiftsPage() {
  const { business, error, isLoading } = useActiveBusiness();
  const { user } = useAuth();
  if (isLoading) return <LoadingState scope="page" />;
  if (error) return <ErrorState error={error} />;
  if (!business || !user) return null;
  return <CashShiftsWorkspace key={`${business.id}:${user.id}`} business={business} userId={user.id}
    canViewPayments={hasPermission(user, business.id, "payments") && hasPermission(user, business.id, "clients")} />;
}

function CashShiftsWorkspace({ business, userId, canViewPayments }: { business: Business; userId: Id; canViewPayments: boolean }) {
  const { t, language } = useI18n();
  const { setPageHeader } = usePageHeader();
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
  const [advanced, setAdvanced] = useState<Pick<CashShiftFilters, "branch_id" | "register_id" | "state" | "opened_by_id">>({});
  const lastSubmission = useRef<{ payload: string; key: string } | null>(null);
  const queryKey = ["cash-shifts", userId, business.id];
  const list = useQuery({
    queryKey: [...queryKey, "history", filters], queryFn: ({ signal }) => cashShiftsApi.list(business.id, filters, signal),
    retry: false, placeholderData: keepPreviousData, gcTime: 0,
  });
  const displayedShifts = list.isPlaceholderData ? undefined : list.data?.shifts;
  const selected = displayedShifts?.find(shift => shift.id === selection)?.id
    ?? (pilot ? displayedShifts?.find(shift => shift.state !== "closed")?.id : undefined) ?? displayedShifts?.[0]?.id;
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
  useEffect(() => {
    setPageHeader({ title: t("cashShifts.title") });
    return () => setPageHeader(null);
  }, [setPageHeader, t]);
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
    <FinancePilotTabs business={business} active="cash" branch={filters.branch_id} />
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
  const hasFilters = Object.values(filterDraft).some(Boolean) || Object.values(filters).some(Boolean);
  const shiftWorkspace = !displayedShifts ? <LoadingState /> :
    displayedShifts.length === 0 ? <EmptyState title={t(applied.length ? "common.noResults" : "cashShifts.empty")} description={t("cashShifts.scope")} /> :
    <div className="grid min-w-0 items-start gap-4 lg:grid-cols-[minmax(220px,1fr)_minmax(0,2fr)]">
      <Surface padding="md" as="section">
        <Select label={t("cashShifts.selectShift")} value={String(selected)} onChange={event => {
          submit.reset();
          setSelection(Number(event.target.value));
        }} options={displayedShifts.map(shift => ({ value: String(shift.id),
          label: `${shift.register.name} · #${shift.id} · ${t(`cashShifts.state.${shift.state}`)}` }))} />
        <p className="mt-3 text-sm text-platforma-subtle">{t("cashShifts.scope")}</p>
      </Surface>
      {detail.isPending ? <LoadingState /> : detail.error ? <ErrorState error={detail.error} onReadRetry={() => detail.refetch()} /> :
        detail.data && <CashShiftDetail key={detail.data.id} shift={detail.data} business={business} canOperate={data.can_operate}
          canManage={data.can_manage} busy={submit.isPending} error={setup ? null : submit.error} money={money}
          onRefresh={() => { submit.reset(); void detail.refetch(); void cache.invalidateQueries({ queryKey }); }} submit={command => submit.mutate(command)} />}
    </div>;
  return <CrmListWorkspace title={t("cashShifts.title")} testId="cash-shifts"
    backLink={canViewPayments && <Link className="platforma-focus-ring inline-flex min-h-11 items-center text-sm underline underline-offset-4" to="/app/payments">{t("payments.title")}</Link>}
    actions={(data.can_operate || (data.can_manage && data.branches.length > 0)) && <div className="flex flex-wrap gap-2">
        {data.can_manage && data.branches.length > 0 && <Button className="min-h-11" variant="secondary" onClick={() => openSetup("register")}>{t("cashShifts.addRegister")}</Button>}
        {data.can_operate && <Button className="min-h-11" disabled={!availableRegisters.length || list.isPlaceholderData}
          onClick={() => openSetup("open")}>{t("cashShifts.open")}</Button>}
    </div>}>
      <FinancePilotTabs business={business} active="cash" branch={filters.branch_id} start={filters.opened_from} end={filters.opened_to} />
      {pilot && shiftWorkspace}
      <CrmListToolbar compactFilters testId="cash-shifts-toolbar" onSubmit={event => {
        event.preventDefault();
        if (validFilters && !filterBusy) applyFilters(filterDraft);
      }}>
        <div className="min-w-0 sm:w-40">
          <Input type="date" label={t("cashShifts.openedFrom")} min="0002-01-01" max={to || "9998-12-31"} value={from ?? ""}
            onChange={event => setFilterDraft({ ...filterDraft, opened_from: event.target.value || undefined })} />
        </div>
        <div className="min-w-0 sm:w-40">
          <Input type="date" label={t("cashShifts.openedTo")} min={from || "0002-01-01"} max="9998-12-31" value={to ?? ""}
            onChange={event => setFilterDraft({ ...filterDraft, opened_to: event.target.value || undefined })} />
        </div>
        <div className="col-span-2 min-w-0 sm:w-48">
          <Select label={t("cashShifts.register")} value={filterDraft.register_id ?? ""}
            options={[emptyOption, ...filterRegisters.map(item => ({ value: item.id, label: `${item.name} · ${item.branch_name}` }))]}
            onChange={event => setFilterDraft({ ...filterDraft, register_id: Number(event.target.value) || undefined })} />
        </div>
        <div className="col-span-2 flex min-w-0 flex-wrap items-center gap-2">
          <CrmListFilterDialog disabled={download.isPending} applyDisabled={!validFilters || list.isFetching}
            onOpen={() => setAdvanced({ branch_id: filterDraft.branch_id, register_id: filterDraft.register_id,
              state: filterDraft.state, opened_by_id: filterDraft.opened_by_id })}
            onApply={() => {
              const next = { ...filterDraft, ...advanced, opened_by_id: data.history_openers ? advanced.opened_by_id : undefined };
              setFilterDraft(next);
              applyFilters(next);
            }}>
            <Select label={t("branches.branch")} value={advanced.branch_id ?? ""}
              options={[emptyOption, ...data.history_branches.map(item => ({ value: item.id, label: item.name }))]}
              onChange={event => setAdvanced({ ...advanced, branch_id: Number(event.target.value) || undefined, register_id: undefined })} />
            <Select label={t("cashShifts.statusFilter")} value={advanced.state ?? ""}
              options={[emptyOption, ...(["open", "review", "closed"] as const).map(value => ({ value, label: t(`cashShifts.state.${value}`) }))]}
              onChange={event => setAdvanced({ ...advanced, state: (event.target.value || undefined) as CashShiftFilters["state"] })} />
            {data.history_openers && <Select label={t("cashShifts.openedByFilter")} value={advanced.opened_by_id ?? ""}
              options={[emptyOption, ...data.history_openers.map(item => ({
                value: item.id, label: item.name ? `№ ${item.id} · ${item.name}` : `№ ${item.id}`,
              }))]} onChange={event => setAdvanced({ ...advanced, opened_by_id: Number(event.target.value) || undefined })} />}
          </CrmListFilterDialog>
          <Button type="submit" variant="secondary" className="min-h-11" disabled={!validFilters || download.isPending}
            isLoading={list.isFetching}>{t("cashShifts.show")}</Button>
          {hasFilters && <Button variant="ghost" type="button" className="min-h-11" disabled={filterBusy} onClick={resetFilters}>{t("common.reset")}</Button>}
        </div>
      </CrmListToolbar>
    <CrmListAppliedFilters filters={applied} disabled={filterBusy} />
    {exportStatus?.state === "ready" && <Surface as="section" padding="md" className="space-y-3" data-testid="cash-shifts-results">
      <div>
        <h2 className="font-semibold">{t("cashShifts.reportSummary")}</h2>
        <p className="text-sm text-platforma-subtle">{t("cashShifts.reportCount", { count: exportStatus.count })}</p>
      </div>
      <dl className="grid min-w-0 grid-cols-2 gap-3 text-sm sm:grid-cols-4">
        {shiftReportAmountFields.map(field => <div key={field} className="min-w-0">
          <dt className="break-words text-platforma-subtle">{t(field === "expenses" ? "financeCashflow.expenses" : `cashShifts.${field}`)}</dt>
          <dd className="break-words font-semibold tabular-nums">{reportMoney(exportStatus.totals[field])}</dd>
        </div>)}
      </dl>
      {exportStatus.uncounted > 0 && <p className="text-sm text-platforma-subtle">
        {t("cashShifts.reportUncounted", { count: exportStatus.uncounted })}
      </p>}
      <div className="flex flex-wrap gap-2">
        {reportFormats.map(format => <Button key={format} variant="secondary" className="min-h-11"
          aria-label={t("financeCashflow.exportFormat", { format: format.toUpperCase() })}
          isLoading={download.isPending && download.variables?.format === format}
          disabled={list.isFetching || download.isPending || Boolean(exportChanged)}
          onClick={() => download.mutate({ revision: exportStatus.revision, format })}>
          <span className="sm:hidden">{format.toUpperCase()}</span>
          <span className="hidden sm:inline">{t("financeCashflow.exportFormat", { format: format.toUpperCase() })}</span>
        </Button>)}
      </div>
    </Surface>}
    {exportStatus?.state === "too_many" && <StatusNotice tone="info" title={t("cashShifts.exportLimit", { limit: exportStatus.limit })} />}
    {download.error && (exportChanged ? <StatusNotice tone="warning" title={t("cashShifts.exportChanged")}
      action={<Button variant="secondary" isLoading={list.isFetching} onClick={() => {
        void list.refetch().then(result => { if (!result.error) download.reset(); });
      }}>{t("common.retry")}</Button>} /> : <ErrorState error={download.error} />)}
    {!pilot && shiftWorkspace}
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
  </CrmListWorkspace>;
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
