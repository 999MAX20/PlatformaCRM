import { keepPreviousData, useMutation, useQuery } from "@tanstack/react-query";
import { useEffect, useState } from "react";
import { Link, useSearchParams } from "react-router";

import { analyticsApi } from "../../api/analytics";
import { analyticsExports } from "../../api/analyticsExports";
import { normalizeAppError } from "../../api/appError";
import { CrmPagination } from "../../components/crm/CrmPagination";
import { usePageHeader } from "../../components/layout/PageHeaderContext";
import { Button } from "../../components/ui/Button";
import { Surface } from "../../components/ui/Card";
import { DateRangePicker, isCalendarDate } from "../../components/ui/DateRangePicker";
import { Dialog } from "../../components/ui/Overlay";
import { Select } from "../../components/ui/Select";
import { EmptyState, ErrorState, LoadingState } from "../../components/ui/StateViews";
import { StatusNotice } from "../../components/ui/StatusNotice";
import { useActiveBusiness } from "../../hooks/useBusiness";
import { dateInTimeZone, formatDate, formatMoney } from "../../lib/format";
import { useI18n } from "../../lib/i18n";
import type { Business, Id } from "../../types";
import type { CashflowExportFormat, CashflowFilters, CashflowGroup, CashflowMethod, CashflowReport, CashflowTotals } from "../../types/analyticsWorkspace";
import { useAuth } from "../auth/AuthProvider";
import { CashflowShiftDialog } from "./CashflowShiftDialog";
import { ExportHistory } from "./ExportHistory";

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
  if (isLoading) return <LoadingState scope="page" />;
  if (error) return <ErrorState error={error} />;
  if (!business || !user) return null;
  return <CashflowWorkspace business={business} userId={user.id} key={`${business.id}:${user.id}`} />;
}

function CashflowWorkspace({ business, userId }: { business: Business; userId: Id }) {
  const { t, language } = useI18n();
  const { setPageHeader } = usePageHeader();
  const [params] = useSearchParams();
  const today = dateInTimeZone(new Date(), business.timezone);
  const savedKey = `platforma.cashflow-filters.${business.id}.${userId}`;
  const [savedFilters, setSavedFilters] = useState(() => readSavedFilters(savedKey));
  const [saveStatus, setSaveStatus] = useState<"saved" | "saveFailed" | null>(null);
  const [filters, setFilters] = useState<CashflowFilters>(() => {
    const start = params.get("start") || "";
    const end = params.get("end") || "";
    const branch = filterId(params.get("branch"));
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
    setPageHeader({ title: t("financeCashflow.title") });
    return () => setPageHeader(null);
  }, [setPageHeader, t]);
  if (report.error && ["permission", "authentication"].includes(normalizeAppError(report.error).category)) {
    return <ErrorState error={report.error} />;
  }
  const valid = isCalendarDate(draft.start) && isCalendarDate(draft.end) &&
    draft.start >= "0002-01-01" && draft.start <= draft.end && draft.end <= today;
  const data = report.isPlaceholderData || report.error ? undefined : report.data;
  const busy = report.isFetching || download.isPending || backgroundExport.isPending;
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
  const selectedGroup = data?.state === "ready" && data.groups.find(item => item.date === group);
  const filtered = data?.state === "ready" ? data.rows.filter(item => !selectedGroup || item.group === selectedGroup.date) : [];
  const rows = filtered.slice((page - 1) * pageSize, page * pageSize);
  const date = (value: string) => formatDate(value, "UTC", language);
  const method = (value: CashflowMethod) => t(`payments.method.${value}`);
  const money = (amount: string | null) => amount === null ? "—" : formatMoney(amount, data?.currency, language);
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
    {fields.map(key => <div key={key} className="min-w-0">
      <dt className="text-sm text-platforma-subtle">{t(`financeCashflow.${key}`)}</dt>
      <dd className="font-semibold tabular-nums break-words">{money(values[key])}</dd>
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
    <h1 className="sr-only">{t("financeCashflow.title")}</h1>
    <div className="flex flex-wrap items-center justify-between gap-2">
      <Link className="platforma-focus-ring inline-flex min-h-11 items-center text-sm underline underline-offset-4" to="/app/analytics?tab=finance">
        {t("analyticsWorkspace.finance")}
      </Link>
      <Button variant="secondary" onClick={() => setHistoryOpen(true)}>{t("exportHistory.title")}</Button>
    </div>
    <Dialog title={t("exportHistory.title")} open={historyOpen} onClose={() => setHistoryOpen(false)} size="lg">
      {historyOpen && <ExportHistory business={business} userId={userId} />}
    </Dialog>
    <Surface as="section" padding="md" className="space-y-3">
      <p className="text-sm text-platforma-subtle">{t("financeCashflow.scope")}</p>
      <form className="grid items-end gap-3 md:grid-cols-2 xl:grid-cols-3"
        onSubmit={event => {
          event.preventDefault();
          if (valid) show(draft);
        }}>
        <DateRangePicker label={t("analyticsWorkspace.period")} today={today} max={today} allowClear={false}
          value={{ from: draft.start, to: draft.end }} onChange={({ from, to }) => setDraft({ ...draft, start: from, end: to })} />
        <Select label={t("financeReconciliation.branch")} value={draft.branch || ""}
          options={[{ value: "", label: t("branches.all") }, ...(report.data?.branches || []).map(branch => ({
            value: branch.id, label: branch.name,
          })), { value: "unassigned", label: t("financeReconciliation.noBranch") }]}
          onChange={event => setDraft({ ...draft, branch: event.target.value || undefined })} />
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
          <Button type="button" variant="secondary" disabled={report.isFetching || download.isPending || backgroundExport.isPending}
            onClick={() => {
              const currentDay = dateInTimeZone(new Date(), business.timezone);
              show({ ...draft, start: currentDay, end: currentDay, group_by: "day" });
            }}>{t("calendar.today")}</Button>
        </div>
      </form>
      <div className="flex flex-wrap gap-2">
        <Button variant="secondary" disabled={busy || data?.state !== "ready"} onClick={saveFilters}>
          {t("financeCashflow.saveFilters")}
        </Button>
        {savedFilters && savedFilters.end <= today && <Button variant="secondary" disabled={busy}
          onClick={() => show(savedFilters)}>{t("financeCashflow.useSavedFilters")}</Button>}
      </div>
      {saveStatus && <p className="text-sm text-platforma-subtle" role="status">{t(`financeCashflow.${saveStatus}`)}</p>}
    </Surface>
    {report.isFetching && !data && <LoadingState />}
    {report.error && <ErrorState error={report.error} />}
    {backgroundExport.error && <ErrorState error={backgroundExport.error} />}
    {data?.state === "too_many" && <StatusNotice tone="info" title={t("financeCashflow.tooMany", { limit: data.limit })}
      action={<Button variant="secondary" isLoading={backgroundExport.isPending} disabled={report.isFetching}
        onClick={() => backgroundExport.mutate()}>{t("financeCashflow.exportBackground")}</Button>} />}
    {data?.state === "ready" && <>
      <Surface as="section" padding="md" className="space-y-3">
        {totals(data.totals, ["opening", "receipts", "refunds", "net", "closing"])}
        <p className="text-sm text-platforma-subtle">{t("payments.count", { count: data.rows.length })}</p>
        <p className="text-sm text-platforma-subtle">{t("financeCashflow.unknown")}</p>
        {filters.branch !== "unassigned" && (!filters.method || filters.method === "cash") &&
          !filters.doctor_id && !filters.registrar_id && <CashflowShiftDialog
            key={`${filters.start}:${filters.end}:${filters.branch ?? ""}`} business={business} userId={userId}
            filters={{ start: filters.start, end: filters.end, branch: filters.branch }} />}
      </Surface>
      <Surface as="section" padding="md" className="space-y-3">
        <div className="flex flex-wrap items-center justify-between gap-2">
          <h2 className="font-semibold">{t("financeCashflow.movements")}</h2>
          {exportButtons(data.revision)}
        </div>
        {download.error && (normalizeAppError(download.error).status === 409
          ? <StatusNotice tone="warning" title={t("financeBalances.changed")} />
          : <ErrorState error={download.error} />)}
        {data.rows.length === 0 ? <EmptyState title={t("financeCashflow.empty")} /> : <>
          <Select label={t("financeCashflow.detailsGroup")} value={group} disabled={download.isPending}
            options={[{ value: "", label: t("common.all") }, ...data.groups.map(item => ({ value: item.date, label: date(item.date) }))]}
            onChange={event => { setGroup(event.target.value); setPage(1); download.reset(); }} />
          {selectedGroup && <div className="space-y-3">
            {totals(selectedGroup, ["receipts", "refunds", "net"])}
            {exportButtons(selectedGroup.revision, selectedGroup.date)}
          </div>}
          <ul className="divide-y divide-platforma-border border-t border-platforma-border">
            {rows.map(row => <li key={row.id} className="grid gap-2 py-3 sm:grid-cols-[minmax(0,1fr)_auto]">
              <div className="min-w-0 break-words">
                <p className="font-semibold">{t(`financeCashflow.${row.kind}`)} #{row.payment}</p>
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
                {row.fiscal_status === "unknown" &&
                  <p className="text-sm text-platforma-subtle">{t("financeCashflow.unknownFiscalStatus")}</p>}
                <Link className="platforma-focus-ring inline-flex min-h-11 items-center text-sm underline underline-offset-4"
                  to={`/app/payments?client=${row.client}&payment=${row.payment}`}>
                  {t("financeReconciliation.openPayment", { id: row.payment })}
                </Link>
              </div>
              <p className="font-semibold tabular-nums">{money(row.kind === "refund" ? `-${row.amount}` : row.amount)}</p>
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
