import { keepPreviousData, useMutation, useQuery } from "@tanstack/react-query";
import { useEffect, useState } from "react";
import { Link, useSearchParams } from "react-router";

import { analyticsApi } from "../../api/analytics";
import { analyticsExports } from "../../api/analyticsExports";
import { normalizeAppError } from "../../api/appError";
import { cashShiftsApi } from "../../api/cashShifts";
import { CrmPagination } from "../../components/crm/CrmPagination";
import { usePageHeader } from "../../components/layout/PageHeaderContext";
import { Button } from "../../components/ui/Button";
import { Surface } from "../../components/ui/Card";
import { Input } from "../../components/ui/Input";
import { DateRangePicker, isCalendarDate } from "../../components/ui/DateRangePicker";
import { Dialog } from "../../components/ui/Overlay";
import { Select } from "../../components/ui/Select";
import { EmptyState, ErrorState, LoadingState } from "../../components/ui/StateViews";
import { StatusNotice } from "../../components/ui/StatusNotice";
import { useActiveBusiness } from "../../hooks/useBusiness";
import { dateInTimeZone, formatDate, formatMoney } from "../../lib/format";
import { financePilotAccess } from "../../lib/financePilot";
import { useI18n } from "../../lib/i18n";
import { canPracticePayment, hasPermission } from "../../lib/permissions";
import type { Business, Id } from "../../types";
import type { CashflowExportFormat, CashflowFilters, CashflowGroup, CashflowMethod, CashflowReport, CashflowTotals } from "../../types/analyticsWorkspace";
import { useAuth } from "../auth/AuthProvider";
import { CashflowShiftDialog } from "./CashflowShiftDialog";
import { ExportHistory } from "./ExportHistory";
import { FinancePilotTabs } from "./FinancePilotTabs";
import { exactFinanceAmounts } from "./financeAmounts";
import { PaymentForm } from "../payments/PaymentForm";

const methods: CashflowMethod[] = ["cash", "card", "transfer", "other"];
const groups: CashflowGroup[] = ["day", "week", "month"];
const formats: CashflowExportFormat[] = ["csv", "xlsx", "pdf"];

function filterId(value: unknown) {
  return typeof value === "string" && /^[1-9]\d{0,18}$/.test(value) ? value : undefined;
}

function readSavedFilters(key: string): CashflowFilters | null {
  try {
    const value: unknown = JSON.parse(localStorage.getItem(key) || "null");
    if (!value || typeof value !== "object") return null;
    const { start, end, branch, method, group_by, doctor_id, registrar_id } = value as Record<string, unknown>;
    const group = groups.find(item => item === group_by);
    if (typeof start !== "string" || typeof end !== "string" || !isCalendarDate(start) ||
      !isCalendarDate(end) || start < "0002-01-01" || start > end || !group) return null;
    const filters = {
      start, end, group_by: group,
      branch: branch === "unassigned" ? branch : filterId(branch),
      method: methods.find(item => item === method),
      doctor_id: filterId(doctor_id), registrar_id: filterId(registrar_id),
    };
    if (filters.branch !== branch || filters.method !== method || filters.doctor_id !== doctor_id ||
      filters.registrar_id !== registrar_id) return null;
    return filters;
  } catch {
    return null;
  }
}

export default function CashflowPage() {
  const { user } = useAuth();
  const { business, error, isLoading } = useActiveBusiness();
  const [params] = useSearchParams();
  if (isLoading) return <LoadingState scope="page" />;
  if (error) return <ErrorState error={error} />;
  if (!business || !user) return null;
  return <CashflowWorkspace business={business} userId={user.id} key={`${business.id}:${user.id}:${params}`} />;
}

function CashflowWorkspace({ business, userId }: { business: Business; userId: Id }) {
  const { t, language } = useI18n();
  const { setPageHeader } = usePageHeader();
  const [params, setParams] = useSearchParams();
  const { user } = useAuth();
  const pilot = financePilotAccess(user, business);
  const daily = pilot.reports && params.get("period") === "today";
  const title = t(pilot.reports ? "financePilot.title" : "financeCashflow.title");
  const [paymentOpen, setPaymentOpen] = useState(false);
  const today = dateInTimeZone(new Date(), business.timezone);
  const savedKey = `platforma.cashflow-filters.${business.id}.${userId}`;
  const [savedFilters, setSavedFilters] = useState(() => readSavedFilters(savedKey));
  const [saveStatus, setSaveStatus] = useState<"saved" | "saveFailed" | null>(null);
  const [filters, setFilters] = useState<CashflowFilters>(() => {
    const start = params.get("start") || "";
    const end = params.get("end") || "";
    const branch = params.get("branch") === "unassigned" ? "unassigned" : filterId(params.get("branch"));
    if (params.get("period") === "today") return { start: today, end: today, branch, group_by: "day" };
    if (isCalendarDate(start) && isCalendarDate(end) && start >= "0002-01-01" && start <= end && end <= today) {
      return { start, end, branch, group_by: "day" };
    }
    const from = new Date(`${today}T12:00:00Z`);
    from.setUTCDate(from.getUTCDate() - 29);
    return { start: from.toISOString().slice(0, 10), end: today, branch, group_by: "day" };
  });
  const [draft, setDraft] = useState(filters);
  const [group, setGroup] = useState("");
  const [page, setPage] = useState(1);
  const [pageSize, setPageSize] = useState(20);
  const [historyOpen, setHistoryOpen] = useState(false);
  const report = useQuery({
    queryKey: ["cashflow", business.id, userId, filters],
    queryFn: ({ signal }) => analyticsApi.cashflow(business.id, filters, signal),
    retry: false, gcTime: 0, refetchOnWindowFocus: false, placeholderData: keepPreviousData,
  });
  const download = useMutation({
    mutationFn: (options: { revision: string; group?: string; format: CashflowExportFormat }) =>
      analyticsExports.cashflow(business.id, filters, { ...options, language }),
  });
  const backgroundExport = useMutation({
    mutationFn: () => analyticsExports.requestCashflow(business.id, filters),
    onSuccess: () => setHistoryOpen(true),
  });
  useEffect(() => {
    setPageHeader({ title });
    return () => setPageHeader(null);
  }, [setPageHeader, title]);
  const reportError = report.error && normalizeAppError(report.error);
  if (reportError?.category === "permission" || reportError?.category === "authentication") {
    return <ErrorState error={report.error} />;
  }
  const valid = isCalendarDate(draft.start) && isCalendarDate(draft.end) &&
    draft.start >= "0002-01-01" && draft.start <= draft.end && draft.end <= today;
  const data = report.isPlaceholderData || report.error ? undefined : report.data;
  const busy = report.isFetching || download.isPending || backgroundExport.isPending;
  const hasSelection = Boolean(filters.branch || filters.method || filters.doctor_id || filters.registrar_id);
  const branchOptions = (report.data?.branches ?? []).map(branch => ({ value: String(branch.id), label: branch.name }));
  if (draft.branch && draft.branch !== "unassigned" && !branchOptions.some(branch => branch.value === draft.branch)) {
    branchOptions.push({ value: draft.branch, label: `#${draft.branch}` });
  }
  const saveFilters = () => {
    try {
      localStorage.setItem(savedKey, JSON.stringify(filters));
      setSavedFilters(filters);
      setSaveStatus("saved");
    } catch {
      setSaveStatus("saveFailed");
    }
  };
  const show = (next: CashflowFilters) => {
    setDraft(next);
    setGroup("");
    setPage(1);
    setSaveStatus(null);
    download.reset();
    backgroundExport.reset();
    if (next.start === filters.start && next.end === filters.end && next.branch === filters.branch
      && next.method === filters.method && next.group_by === filters.group_by
      && next.doctor_id === filters.doctor_id && next.registrar_id === filters.registrar_id) void report.refetch();
    else setFilters(next);
  };
  const resetSelection = () => {
    if (daily) {
      const next = new URLSearchParams(params);
      next.delete("branch");
      setParams(next, { replace: true });
      return;
    }
    show({ start: filters.start, end: filters.end, group_by: filters.group_by });
  };
  const selectedGroup = data?.state === "ready" && data.groups.find(item => item.date === group);
  const filtered = data?.state === "ready" ? data.rows.filter(item => !selectedGroup || item.group === selectedGroup.date) : [];
  const rows = filtered.slice((page - 1) * pageSize, page * pageSize);
  const date = (value: string) => formatDate(value, "UTC", language);
  const method = (value: CashflowMethod) => t(pilot.reports && value === "transfer" ? "financePilot.transfer" : `payments.method.${value}`);
  const exactMoney = exactFinanceAmounts(language).money;
  const money = (amount: string | null) => daily ? exactMoney(amount) : amount === null ? "—" : formatMoney(amount, data?.currency, language);
  const methodsToday = new Map<CashflowMethod, { receipt: bigint; refund: bigint }>();
  if (daily && data?.state === "ready") for (const row of data.rows) {
    if (row.kind === "expense") continue;
    const subtotal = methodsToday.get(row.method) ?? { receipt: 0n, refund: 0n };
    subtotal[row.kind] += BigInt(row.amount.replace(".", ""));
    methodsToday.set(row.method, subtotal);
  }
  const dailyMoney = (cents: bigint) => exactMoney(`${cents / 100n}.${String(cents % 100n).padStart(2, "0")}`);
  const showPreset = (preset: "day" | "week" | "month") => {
    const start = new Date(`${today}T12:00:00Z`);
    if (preset === "week") start.setUTCDate(start.getUTCDate() - (start.getUTCDay() + 6) % 7);
    if (preset === "month") start.setUTCDate(1);
    show({ ...filters, start: start.toISOString().slice(0, 10), end: today, group_by: preset });
  };
  const peopleOptions = (people: CashflowReport["registrars"], selected?: string) => {
    const options = (people ?? []).map(({ id, name }) => ({
      value: String(id), label: name ? `${name} · #${id}` : `#${id}`,
    }));
    if (selected && !options.some(option => option.value === selected)) {
      options.push({ value: selected, label: `#${selected}` });
    }
    return [{ value: "", label: t("common.all") }, ...options];
  };
  const totals = (values: CashflowTotals, fields: (keyof CashflowTotals)[]) => <dl className="grid grid-cols-2 gap-3 sm:grid-cols-3 xl:grid-cols-5">
    {fields.filter(key => values[key] !== undefined).map(key => <div key={key} className="min-w-0">
      <dt className="text-sm text-platforma-subtle">{t(`financeCashflow.${key}`)}</dt>
      <dd className="font-semibold tabular-nums break-words">{money(values[key] ?? null)}</dd>
    </div>)}
  </dl>;
  const exportButtons = (revision: string, selected?: string) => <div className="flex flex-wrap gap-2">
    {formats.map(format => <Button key={format} variant="secondary"
      isLoading={download.isPending && download.variables?.group === selected && download.variables?.format === format}
      disabled={download.isPending || report.isFetching || Boolean(download.error)}
      onClick={() => download.mutate({ revision, group: selected, format })}>
      {format === "csv" ? t(selected ? "financeCashflow.exportGroup" : "financeCashflow.export")
        : t(selected ? "financeCashflow.exportGroupFormat" : "financeCashflow.exportFormat", { format: format.toUpperCase() })}
    </Button>)}
  </div>;
  return <section className="min-w-0 space-y-4" data-testid="finance-cashflow">
    <h1 className="sr-only">{title}</h1>
    <FinancePilotTabs business={business} active={daily ? "today" : "cashflow"} branch={filters.branch}
      start={daily ? params.get("start") ?? undefined : filters.start}
      end={daily ? params.get("end") ?? undefined : filters.end} />
    <div className="flex flex-wrap items-center justify-between gap-2">
      {!pilot.reports && <Link className="platforma-focus-ring inline-flex min-h-11 items-center text-sm underline underline-offset-4" to="/app/analytics?tab=finance">
        {t("analyticsWorkspace.finance")}
      </Link>}
      {!daily && <Button variant="secondary" onClick={() => setHistoryOpen(true)}>{t("exportHistory.title")}</Button>}
      {daily && canPracticePayment(user, business.id) && <Button onClick={() => setPaymentOpen(true)}>{t("financePilot.accept")}</Button>}
    </div>
    {paymentOpen && canPracticePayment(user, business.id) && <PaymentForm businessId={business.id} currency={business.currency}
      canLinkDeal={false} canLinkAppointment={hasPermission(user, business.id, "appointments")}
      onClose={() => setPaymentOpen(false)} onSaved={() => setPaymentOpen(false)} />}
    <Dialog title={t("exportHistory.title")} open={historyOpen} onClose={() => setHistoryOpen(false)} size="lg">
      {historyOpen && <ExportHistory business={business} userId={userId} />}
    </Dialog>
    <Surface as="section" padding="md" className="space-y-3">
      {!daily && <p className="text-sm text-platforma-subtle">{t("financeCashflow.scope")}</p>}
      {pilot.reports && !daily && <div className="flex flex-wrap gap-2">
        <Button variant="secondary" disabled={busy} onClick={() => showPreset("day")}>{t("calendar.today")}</Button>
        <Button variant="secondary" disabled={busy} onClick={() => showPreset("week")}>{t("financePilot.week")}</Button>
        <Button variant="secondary" disabled={busy} onClick={() => showPreset("month")}>{t("financePilot.month")}</Button>
        <a href="#finance-range" className="platforma-focus-ring inline-flex min-h-11 items-center px-2 text-sm underline">{t("financePilot.customRange")}</a>
      </div>}
      <form className="grid items-end gap-3 md:grid-cols-2 xl:grid-cols-3"
        onSubmit={event => {
          event.preventDefault();
          if (valid) show(draft);
        }}>
        {daily ? <Input label={t("analyticsWorkspace.period")} readOnly value={date(today)} />
          : <div id="finance-range" tabIndex={-1}><DateRangePicker label={t("analyticsWorkspace.period")} today={today} max={today} allowClear={false}
            value={{ from: draft.start, to: draft.end }} onChange={({ from, to }) => setDraft({ ...draft, start: from, end: to })} /></div>}
        <Select label={t("financeReconciliation.branch")} value={draft.branch || ""}
          options={[{ value: "", label: t("branches.all") }, ...branchOptions,
            { value: "unassigned", label: t("financeReconciliation.noBranch") }]}
          onChange={event => {
            const branch = event.target.value;
            if (!daily) { setDraft({ ...draft, branch: branch || undefined }); return; }
            const next = new URLSearchParams(params);
            if (branch) next.set("branch", branch);
            else next.delete("branch");
            setParams(next, { replace: true });
          }} />
        {!daily && <>
        <Select label={t("financeCashflow.method")} value={draft.method || ""}
          options={[{ value: "", label: t("common.all") }, ...methods.map(value => ({ value, label: method(value) }))]}
          onChange={event => setDraft({ ...draft, method: (event.target.value || undefined) as CashflowMethod | undefined })} />
        <Select label={t("financeCashflow.group")} value={draft.group_by}
          options={groups.map(value => ({ value, label: t(`financeCashflow.${value}`) }))}
          onChange={event => setDraft({ ...draft, group_by: event.target.value as CashflowGroup })} />
        <Select label={t("financeCashflow.doctor")} value={draft.doctor_id || ""}
          options={peopleOptions(report.data?.doctors, draft.doctor_id)}
          onChange={event => setDraft({ ...draft, doctor_id: event.target.value || undefined })} />
        {report.data?.registrars && <Select label={t("financeCashflow.registrar")} value={draft.registrar_id || ""}
          options={peopleOptions(report.data.registrars, draft.registrar_id)}
          onChange={event => setDraft({ ...draft, registrar_id: event.target.value || undefined })} />}
        <div className="flex flex-wrap gap-2">
          <Button type="submit" isLoading={report.isFetching} disabled={!valid || download.isPending || backgroundExport.isPending}>{t("financeCashflow.show")}</Button>
          {!pilot.reports && <Button type="button" variant="secondary" disabled={report.isFetching || download.isPending || backgroundExport.isPending}
            onClick={() => {
              const currentDay = dateInTimeZone(new Date(), business.timezone);
              show({ ...draft, start: currentDay, end: currentDay, group_by: "day" });
            }}>{t("calendar.today")}</Button>}
        </div>
        </>}
      </form>
      {!daily && <div className="flex flex-wrap gap-2">
        <Button variant="secondary" disabled={busy || data?.state !== "ready"} onClick={saveFilters}>
          {t("financeCashflow.saveFilters")}
        </Button>
        {savedFilters && savedFilters.end <= today && <Button variant="secondary" disabled={busy}
          onClick={() => show(savedFilters)}>{t("financeCashflow.useSavedFilters")}</Button>}
      </div>}
      {saveStatus && <p className="text-sm text-platforma-subtle" role="status">{t(`financeCashflow.${saveStatus}`)}</p>}
    </Surface>
    {report.isFetching && !data && <LoadingState />}
    {report.error && <ErrorState error={report.error} onReadRetry={report.refetch} retrying={report.isFetching}
      action={reportError?.category === "temporary" && !reportError.retryable
        ? <Button variant="secondary" isLoading={report.isFetching} onClick={() => void report.refetch()}>
          {t("common.retry")}
        </Button> : undefined} />}
    {backgroundExport.error && <ErrorState error={backgroundExport.error} />}
    {data?.state === "too_many" && <StatusNotice tone="info" title={t("financeCashflow.tooMany", { limit: data.limit })}
      action={<Button variant="secondary" isLoading={backgroundExport.isPending} disabled={report.isFetching}
        onClick={() => backgroundExport.mutate()}>{t("financeCashflow.exportBackground")}</Button>} />}
    {data?.state === "ready" && <>
      <div className={daily && pilot.cash && filters.branch !== "unassigned" ? "grid min-w-0 gap-3 lg:grid-cols-[minmax(0,2fr)_minmax(0,1fr)]" : undefined}>
      <Surface as="section" padding="md" className="space-y-3">
        {totals(data.totals, daily ? ["receipts", "refunds", "expenses", "net"] : ["opening", "receipts", "refunds", "expenses", "net", "closing"])}
        {daily && methodsToday.size > 0 ? <details>
          <summary className="platforma-focus-ring flex min-h-11 cursor-pointer list-none items-center text-sm font-medium underline">
            {t("financePilot.methods")}
          </summary>
          <table className="w-full text-left text-sm tabular-nums">
            <thead className="border-b border-platforma-border"><tr>
              <th scope="col" className="py-2">{t("payments.method")}</th>
              <th scope="col" className="px-1 text-end">{t("financeCashflow.receipts")}</th>
              <th scope="col" className="px-1 text-end">{t("financeCashflow.refunds")}</th>
            </tr></thead>
            <tbody>{methods.map(value => {
              const subtotal = methodsToday.get(value);
              return subtotal && <tr key={value} className="border-b border-platforma-border">
                <th scope="row" className="py-2 font-medium">{method(value)}</th>
                <td className="px-1 text-end">{dailyMoney(subtotal.receipt)}</td>
                <td className="px-1 text-end">{dailyMoney(subtotal.refund)}</td>
              </tr>;
            })}</tbody>
          </table>
        </details> : <p className="text-sm text-platforma-subtle">{t("payments.count", { count: data.rows.length })}</p>}
        {!daily && <p className="text-sm text-platforma-subtle">{t("financeCashflow.unknown")}</p>}
        {!daily && filters.branch !== "unassigned" && (!filters.method || filters.method === "cash") &&
          !filters.doctor_id && !filters.registrar_id && <CashflowShiftDialog
            key={`${filters.start}:${filters.end}:${filters.branch ?? ""}`} business={business} userId={userId}
            filters={{ start: filters.start, end: filters.end, branch: filters.branch }} />}
      </Surface>
      {daily && pilot.cash && filters.branch !== "unassigned" &&
        <TodayCashStatus business={business} userId={userId} branch={filters.branch} />}
      </div>
      <Surface as="section" padding="md" className="space-y-3">
        <div className="flex flex-wrap items-center justify-between gap-2">
          <h2 className="font-semibold">{t("financeCashflow.movements")}</h2>
          {exportButtons(data.revision)}
        </div>
        {download.error && (normalizeAppError(download.error).status === 409
          ? <StatusNotice tone="warning" title={t("financeBalances.changed")}
            action={<Button variant="secondary" disabled={busy} onClick={() => {
              download.reset();
              void report.refetch();
            }}>{t("common.refresh")}</Button>} />
          : <ErrorState error={download.error} />)}
        {data.rows.length === 0 ? <EmptyState
          title={t(hasSelection ? "financeCashflow.emptySelection" : "financeCashflow.empty")}
          action={hasSelection ? <Button variant="secondary" disabled={busy} onClick={resetSelection}>
            {t("financeCashflow.resetFilters")}
          </Button> : undefined} /> : <>
          {!daily && <Select label={t("financeCashflow.detailsGroup")} value={group} disabled={download.isPending}
            options={[{ value: "", label: t("common.all") }, ...data.groups.map(item => ({ value: item.date, label: date(item.date) }))]}
            onChange={event => { setGroup(event.target.value); setPage(1); download.reset(); }} />}
          {selectedGroup && <div className="space-y-3">
            {totals(selectedGroup, ["receipts", "refunds", "expenses", "net"])}
            {exportButtons(selectedGroup.revision, selectedGroup.date)}
          </div>}
          <ul className="divide-y divide-platforma-border border-t border-platforma-border">
            {rows.map(row => <li key={row.id} className="grid gap-2 py-3 sm:grid-cols-[minmax(0,1fr)_auto]">
              <div className="min-w-0 break-words">
                {daily && row.client !== null && <p className="text-sm">{t("financePilot.patient", { id: row.client })}</p>}
                <p className="font-semibold">{t(`financeCashflow.${row.kind}`)} #{row.expense ?? row.payment}</p>
                <p className="text-sm text-platforma-subtle">{date(row.posting_date)} · {method(row.method)} · {
                  data.branches.find(item => item.id === row.branch)?.name ?? t("financeReconciliation.noBranch")}</p>
                {row.source_date !== row.posting_date && <p className="text-sm text-platforma-subtle">
                  {t("financePeriods.sourceDate")} {date(row.source_date)}
                </p>}
                {row.doctor_name && <p className="text-sm text-platforma-subtle">
                  {t("financeCashflow.doctor")} · {row.doctor_name}
                </p>}
                {row.registrar_name && <p className="text-sm text-platforma-subtle">
                  {t("financeCashflow.registrar")} · {row.registrar_name}
                </p>}
                {!daily && row.kind !== "expense" && row.fiscal_status === "unknown" &&
                  <p className="text-sm text-platforma-subtle">{t("financeCashflow.unknownFiscalStatus")}</p>}
                {row.expense ? <Link className="platforma-focus-ring inline-flex min-h-11 items-center text-sm underline underline-offset-4"
                  to={`/app/finance/expenses/drafts?expense=${row.expense}`}>{t("financeExpenses.open")}</Link> : row.payment &&
                <Link className="platforma-focus-ring inline-flex min-h-11 items-center text-sm underline underline-offset-4"
                  to={`/app/payments?client=${row.client}&payment=${row.payment}`}>
                  {t("financeReconciliation.openPayment", { id: row.payment })}
                </Link>}
              </div>
              <p className="font-semibold tabular-nums">{money(row.kind === "receipt" ? row.amount : `-${row.amount}`)}</p>
            </li>)}
          </ul>
          {filtered.length > 10 && <CrmPagination compact shown={rows.length} total={filtered.length} page={page}
            pageSize={pageSize} onPageChange={setPage} onPageSizeChange={setPageSize} previousLabel={t("pagination.previous")}
            nextLabel={t("pagination.next")} />}
        </>}
      </Surface>
    </>}
  </section>;
}

function TodayCashStatus({ business, userId, branch }: { business: Business; userId: Id; branch?: string }) {
  const { t } = useI18n();
  const filter = branch ? { branch_id: Number(branch) } : {};
  const shifts = useQuery({
    queryKey: ["finance-cash-status", business.id, userId, branch],
    queryFn: ({ signal }) => cashShiftsApi.list(business.id, { ...filter, state: "open" }, signal, false),
    retry: false, gcTime: 0,
  });
  return <Surface as="section" padding="md" className="min-w-0 space-y-2">
    <h2 className="font-semibold">{t("financePilot.shift")}</h2>
    {shifts.isPending ? <LoadingState /> : shifts.error ? <ErrorState error={shifts.error} />
      : shifts.data.shifts.length ? <ul className="space-y-1 text-sm">{shifts.data.shifts.map(shift =>
        <li key={shift.id}>{shift.register.name} · {t(`cashShifts.state.${shift.state}`)}</li>)}</ul>
      : <p className="text-sm text-platforma-subtle">{t("financePilot.noOpenShift")}</p>}
    <Link className="platforma-focus-ring inline-flex min-h-11 items-center text-sm font-medium text-brand-700 underline"
      to={branch ? `/app/finance/shifts?branch_id=${branch}` : "/app/finance/shifts"}>{t("financePilot.openCash")}</Link>
  </Surface>;
}
