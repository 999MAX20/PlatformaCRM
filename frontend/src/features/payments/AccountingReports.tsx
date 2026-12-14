import { useQuery } from "@tanstack/react-query";
import { useEffect, useState } from "react";
import { Link } from "react-router";

import { normalizeAppError } from "../../api/appError";
import { cashAccountingApi, type AccountingFilters, type AccountingLedger, type AccountingRegister } from "../../api/cashShifts";
import { journalKinds } from "../../api/financeJournal";
import { CrmListToolbar, CrmListWorkspace } from "../../components/crm/CrmListWorkspace";
import { Button } from "../../components/ui/Button";
import { Surface } from "../../components/ui/Card";
import { DateRangePicker, isCalendarDate } from "../../components/ui/DateRangePicker";
import { Input } from "../../components/ui/Input";
import { Select } from "../../components/ui/Select";
import { EmptyState, ErrorState, ForbiddenState, LoadingState } from "../../components/ui/StateViews";
import { StatusNotice } from "../../components/ui/StatusNotice";
import { cn } from "../../lib/cn";
import { dateInTimeZone, formatDate } from "../../lib/format";
import { useI18n } from "../../lib/i18n";
import type { Id } from "../../types";
import { methods } from "../analytics/cashflowSearch";
import { exactFinanceAmounts } from "../analytics/financeAmounts";
import { AccountingActions, useAccountingFile } from "./AccountingFiles";

const names = {
  cashflow: "financeCashflow.title", journal: "accounting.journal",
  receivables: "financePilot.debts", advances: "financePilot.advances",
} as const;
const controls = ["start", "end", "branch_id", "method", "kind", "client"] as const;
const kinds = journalKinds.filter(kind => kind !== "charges" && kind !== "accruals");

export function accountingRegister(value: string | null): AccountingRegister | null {
  return value && Object.prototype.hasOwnProperty.call(names, value) ? value as AccountingRegister : null;
}

export function AccountingNavigation({ register }: { register: AccountingRegister | null }) {
  const { t } = useI18n();
  const balances = register === "receivables" || register === "advances";
  const url = "?report=accounting";
  return <nav aria-label={t("settings.table.group.cash_accounting_reports")} className="min-w-0">
    <div className="flex flex-wrap gap-x-4 border-b border-platforma-border">
      {([null, "cashflow", "journal", "receivables"] as const).map(tab => {
        const active = tab === register || (tab === "receivables" && balances);
        return <Link key={tab ?? "cash"} to={tab ? url + "&register=" + tab : url} aria-current={active ? "page" : undefined}
          className={cn("platforma-focus-ring inline-flex min-h-11 items-center border-b-2 px-1 text-sm font-medium",
            active ? "border-brand-700 text-brand-700" : "border-transparent text-platforma-subtle hover:text-platforma-text")}>
          {t(tab === null ? "financePilot.cash" : tab === "receivables" ? "financePilot.balances" : names[tab])}
        </Link>;
      })}
    </div>
    {balances && <div className="mt-3 flex gap-1">
      {(["receivables", "advances"] as const).map(tab => <Link key={tab} to={url + "&register=" + tab}
        aria-current={register === tab ? "page" : undefined}
        className={cn("platforma-focus-ring inline-flex min-h-10 items-center rounded-lg px-3 text-sm font-medium",
          tab === register ? "bg-surface-muted text-brand-700" : "text-platforma-subtle hover:text-platforma-text")}>
        {t(names[tab])}
      </Link>)}
    </div>}
  </nav>;
}

function initialFilters(report: AccountingRegister, end: string): AccountingFilters {
  if (report === "receivables" || report === "advances") return { report, end };
  const start = new Date(end + "T12:00:00Z");
  start.setUTCDate(start.getUTCDate() - 29);
  return { report, start: start.toISOString().slice(0, 10), end };
}

export function AccountingLedgerView({ businessId, userId, timezone, register, onDenied }: {
  businessId: Id; userId: Id; timezone: string; register: AccountingRegister; onDenied: () => void;
}) {
  const { t, language } = useI18n();
  const today = dateInTimeZone(new Date(), timezone);
  const [filters, setFilters] = useState(() => initialFilters(register, today));
  const [draft, setDraft] = useState(filters);
  const query = useQuery({
    queryKey: ["cash-accounting-report", businessId, userId, filters],
    queryFn: ({ signal }) => cashAccountingApi.ledger(businessId, filters, signal),
    retry: false, gcTime: 0, refetchOnWindowFocus: false,
  });
  const { file, request } = useAccountingFile();
  const failure = query.error ?? file.error;
  const status = failure && normalizeAppError(failure).status;
  const denied = status === 401 || status === 403;
  useEffect(() => { if (denied) onDenied(); }, [denied, onDenied]);
  if (denied) return <ForbiddenState />;
  const busy = query.isFetching || file.isPending;
  const changed = controls.some(key => filters[key] !== draft[key]);
  const valid = isCalendarDate(draft.end) && draft.end >= "0002-01-01" && draft.end <= today
    && (draft.start === undefined || (isCalendarDate(draft.start) && draft.start >= "0002-01-01" && draft.start <= draft.end))
    && (draft.client === undefined || (Number.isSafeInteger(draft.client) && draft.client > 0));
  function apply(next: AccountingFilters) {
    if (busy) return;
    request.current?.abort();
    file.reset();
    setDraft(next);
    if (controls.every(key => next[key] === filters[key])) void query.refetch();
    else setFilters(next);
  }
  const result = query.data;
  const report = result?.state === "ready" ? result : undefined;
  const all = { value: "", label: t("common.all") };
  const money = exactFinanceAmounts(language).money;
  const refresh = <Button variant="secondary" disabled={busy} onClick={() => apply(filters)}>{t("common.refresh")}</Button>;
  return <CrmListWorkspace title={t(names[register])} headingClassName="sr-only"
    testId={"accounting-" + register} busy={busy}>
    <CrmListToolbar compactFilters onSubmit={event => { event.preventDefault(); if (valid) apply(draft); }}>
      {draft.start !== undefined ? <div className="col-span-2 min-w-0 sm:w-56">
        <DateRangePicker label={t("analyticsWorkspace.period")} max={today} today={today} allowClear={false}
          value={{ from: draft.start, to: draft.end }} onChange={({ from, to }) => setDraft({ ...draft, start: from, end: to })} />
      </div> : <div className="min-w-0 sm:w-44">
        <Input type="date" label={t("financeBalances.asOf")} min="0002-01-01" max={today} value={draft.end}
          disabled={busy} onChange={event => setDraft({ ...draft, end: event.target.value })} />
      </div>}
      <div className="min-w-0 sm:w-48">
        <Select label={t("branches.branch")} value={draft.branch_id ?? ""} disabled={busy}
          options={[{ value: "", label: t("branches.all") }, ...(result?.branches ?? []).map(row => ({ value: row.id, label: row.name }))]}
          onChange={event => setDraft({ ...draft, branch_id: Number(event.target.value) || undefined })} />
      </div>
      <div className="col-span-2 min-w-0 sm:w-52">
        {register === "cashflow" ? <Select label={t("payments.method")} value={draft.method ?? ""} disabled={busy}
          options={[all, ...methods.map(value => ({ value, label: t(value === "transfer" ? "financePilot.transfer" : `payments.method.${value}`) }))]}
          onChange={event => setDraft({ ...draft, method: methods.find(item => item === event.target.value) })} />
        : register === "journal" ? <Select label={t("financeJournal.kind")} value={draft.kind ?? ""} disabled={busy}
          options={[all, ...kinds.map(value => ({ value, label: t(`financeJournal.${value}`) }))]}
          onChange={event => setDraft({ ...draft, kind: kinds.find(item => item === event.target.value) })} />
        : <Input label={t("accounting.client")} type="number" min={1} step={1} disabled={busy} value={draft.client ?? ""}
            onChange={event => setDraft({ ...draft, client: event.target.value ? Number(event.target.value) : undefined })} />}
      </div>
      <Button type="submit" disabled={!valid || busy}>{t("accounting.show")}</Button>
      <Button type="button" variant="secondary" disabled={busy} onClick={() => apply(initialFilters(register, today))}>{t("common.reset")}</Button>
    </CrmListToolbar>
    {status === 409 ? <StatusNotice tone="warning" title={t("accounting.refresh")} action={refresh} />
      : failure ? <ErrorState error={failure} action={refresh} /> : null}
    {query.isFetching ? <LoadingState /> : result?.state === "too_many"
      ? <StatusNotice tone="info" title={t(filters.start ? "financeCashflow.tooMany" : "financeBalances.tooMany", { limit: result.limit })} />
      : report && !failure && <>
        <Surface as="section" padding="md" className="space-y-3">
          <div className="flex flex-wrap items-center justify-between gap-3">
            <div>
              <h2 className="font-semibold">{t(register === "journal" ? "financeJournal.entries"
                : register === "cashflow" ? "financeCashflow.movements" : `financeBalances.${register}.balance`)}</h2>
              <span className="text-sm text-platforma-subtle">{t("payments.count", { count: report.count })}</span>
            </div>
            <AccountingActions report={report} file={file} disabled={busy || changed} />
          </div>
          {report.totals && <dl className="grid grid-cols-2 gap-3 md:grid-cols-4">
            {(["receipts", "refunds", "expenses", "net"] as const).map(key => <div key={key} className="min-w-0">
              <dt className="text-sm text-platforma-subtle">{t(`financeCashflow.${key}`)}</dt>
              <dd className="break-words font-semibold tabular-nums">{money(report.totals![key])}</dd>
            </div>)}
          </dl>}
          {report.total !== undefined && <div className="flex flex-wrap items-baseline gap-x-3">
            <span className="text-sm text-platforma-subtle">{t("financeBalances.total")}</span>
            <strong className="tabular-nums">{money(report.total)}</strong>
            {!!report.unknown_count && <span className="text-sm">{t("financeBalances.unknownCount", { count: report.unknown_count })}</span>}
          </div>}
          {changed && <p className="text-sm" role="status">{t("accounting.changed")}</p>}
        </Surface>
        <LedgerRows key={report.revision} data={report} />
        <p className="text-sm text-platforma-subtle">{t(register === "journal" ? "financeJournal.scope"
          : register === "cashflow" ? "financeCashflow.unknown"
          : register === "advances" ? "financeBalances.advanceCoverage" : "financeBalances.debtCoverage")}</p>
      </>}
  </CrmListWorkspace>;
}

function LedgerRows({ data }: { data: AccountingLedger }) {
  const { t, language } = useI18n();
  const [limit, setLimit] = useState(50);
  const { report } = data.filters;
  const { money } = exactFinanceAmounts(language);
  if (!data.count) return <EmptyState title={t("common.noResults")} />;
  const branches = new Map(data.branches.map(branch => [branch.id, branch.name]));
  const balances = report === "advances" || report === "receivables";
  const amounts = ["principal", "applied", "reversed", "balance"] as const;
  return <>
    <ul aria-label={t(names[report])} className="min-w-0 divide-y divide-platforma-border rounded-card border border-platforma-border">
      {data.rows.slice(0, limit).map(row => <li key={row.id} className="grid min-w-0 gap-2 p-3 text-sm md:grid-cols-[minmax(0,1fr)_minmax(0,2fr)] md:items-center">
        <div className="min-w-0 break-words">
          <p className="font-semibold">{"client" in row
            ? t("financePilot.patient", { id: row.client }) : t(`financeJournal.${row.kind}`)}</p>
          <p className="text-platforma-subtle">{formatDate(row.posting_date, "UTC", language)} · {row.branch === null
            ? t("financeReconciliation.noBranch") : branches.get(row.branch)}</p>
          {row.source_date !== row.posting_date && <p className="text-platforma-subtle">
            {t("financePeriods.sourceDate")} {formatDate(row.source_date, "UTC", language)}</p>}
          <p className="text-platforma-subtle">{"client" in row &&
            <>{t(report === "advances" ? "financeBalances.receipt" : "accounting.visit", { id: row.id })} · </>}
            {t("financeJournal.number")} №{"client" in row ? row.source_fact : row.id}</p>
        </div>
        {"client" in row ? balances && <div className="min-w-0">
          <dl className="grid grid-cols-2 gap-2 lg:grid-cols-4">
            {amounts.map(field => <div key={field} className="min-w-0 break-words">
              <dt className="text-platforma-subtle">{t(`financeBalances.${report}.${field}`)}</dt>
              <dd className={cn("tabular-nums", field === "balance" && "font-semibold")}>{money(row[field])}</dd>
            </div>)}
          </dl>
          {row.issue && <p>{t(`financeBalances.${row.issue}`)}</p>}
        </div> : <div className="flex min-w-0 flex-wrap items-center justify-between gap-2">
          <span>{"source" in row ? t(`financeJournal.source.${row.source}`, { id: row.source_id })
            : row.expense != null ? t("financeJournal.source.expense", { id: row.expense })
            : t("financeJournal.source.payment", { id: row.payment! })}</span>
          {"method" in row && <span>{t(row.method === "transfer" ? "financePilot.transfer" : `payments.method.${row.method}`)}</span>}
          <strong className="break-words tabular-nums">{money(row.amount)}</strong>
        </div>}
      </li>)}
    </ul>
    {limit < data.count && <Button variant="secondary" onClick={() => setLimit(n => n + 50)}>{t("common.showMore")}</Button>}
  </>;
}
