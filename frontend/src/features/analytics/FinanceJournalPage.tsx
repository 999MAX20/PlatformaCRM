import { FinanceScreen, FinanceSearch, FiltersDialog, Records } from "./finance/FinancePanels";
import { FinancePeriod, FinanceBranch } from "./finance/FinanceControls";
import { keepPreviousData, useMutation, useQuery } from "@tanstack/react-query";
import { useState } from "react";
import { Link, useSearchParams } from "react-router";

import { saveCsv } from "../../api/analyticsExports";
import { normalizeAppError } from "../../api/appError";
import { financeJournalApi, journalKinds, type JournalFilters } from "../../api/financeJournal";
import { CrmListAppliedFilters } from "../../components/crm/CrmListWorkspace";
import { CrmPagination } from "../../components/crm/CrmPagination";
import { Button } from "../../components/ui/Button";
import { isCalendarDate } from "../../components/ui/DateRangePicker";
import { Input } from "../../components/ui/Input";
import { Select } from "../../components/ui/Select";
import { EmptyState, ErrorState, LoadingState } from "../../components/ui/StateViews";
import { StatusNotice } from "../../components/ui/StatusNotice";
import { useActiveBusiness } from "../../hooks/useBusiness";
import { dateInTimeZone, formatDate, formatMoney } from "../../lib/format";
import { useI18n } from "../../lib/i18n";
import { hasPermission } from "../../lib/permissions";
import type { Business, Id } from "../../types";
import { useAuth } from "../auth/AuthProvider";

const linkStyle = "fin-ctrl";

export default function FinanceJournalPage() {
  const { user } = useAuth();
  const { business, error, isLoading } = useActiveBusiness();
  if (isLoading) return <LoadingState scope="page" />;
  if (error) return <ErrorState error={error} />;
  if (!business || !user) return null;
  return <JournalWorkspace business={business} user={user.id}
    canViewPayments={hasPermission(user, business.id, "payments") && hasPermission(user, business.id, "clients")}
    key={`${business.id}:${user.id}`} />;
}

function JournalWorkspace({ business, user, canViewPayments }: { business: Business; user: Id; canViewPayments: boolean }) {
  const { t, language } = useI18n();
  const [params] = useSearchParams();
  const today = dateInTimeZone(new Date(), business.timezone);
  const [filters, setFilters] = useState<JournalFilters>(() => {
    const start = params.get("start") || "";
    const end = params.get("end") || "";
    if (isCalendarDate(start) && isCalendarDate(end) && start >= "0002-01-01" && start <= end && end <= today) {
      const selected = params.get("kind");
      const requestedBranch = params.get("branch") ?? "";
      const branch = requestedBranch === "unassigned" || /^[1-9]\d{0,18}$/.test(requestedBranch) ? requestedBranch : undefined;
      return { start, end, branch, kind: journalKinds.find(kind => kind === selected) };
    }
    const from = new Date(`${today}T12:00:00Z`);
    from.setUTCDate(from.getUTCDate() - 29);
    return { start: from.toISOString().slice(0, 10), end: today };
  });
  const [draft, setDraft] = useState(filters);
  const [search, setSearch] = useState("");
  const [page, setPage] = useState(1);
  const [pageSize, setPageSize] = useState(20);
  const report = useQuery({
    queryKey: ["finance-journal", business.id, user, filters],
    queryFn: ({ signal }) => financeJournalApi.report(business.id, filters, signal),
    retry: false, gcTime: 0, refetchOnWindowFocus: false, placeholderData: keepPreviousData,
  });
  const download = useMutation({ mutationFn: async (revision: string) => {
    const blob = await financeJournalApi.export(business.id, filters, revision);
    saveCsv(blob, `finance-operations-${filters.start}-${filters.end}.csv`);
  }});
  if (report.error && ["permission", "authentication"].includes(normalizeAppError(report.error).category)) {
    return <ErrorState error={report.error} />;
  }
  const validAdvanced = !draft.fact || /^[1-9]\d{0,18}$/.test(draft.fact);
  const data = report.isPlaceholderData || report.error ? undefined : report.data;
  const entries = data?.state === "ready" ? data.rows.filter(row => [
    row.id, row.source_id, t(`financeJournal.${row.kind}`), row.author_name, row.posting_date,
    data.branches.find(branch => branch.id === row.branch)?.name,
  ].join(" ").toLocaleLowerCase().includes(search.trim().toLocaleLowerCase())) : [];
  const rows = entries.slice((page - 1) * pageSize, page * pageSize);
  const authorOptions = report.data?.authors?.map(({ id, name }) => ({
    value: String(id), label: name ? `${name} · #${id}` : `#${id}`,
  }));
  if (authorOptions && draft.author_id && !authorOptions.some(option => option.value === draft.author_id)) {
    authorOptions.push({ value: draft.author_id, label: `#${draft.author_id}` });
  }
  function applyFilters(next: JournalFilters) {
    setPage(1);
    download.reset();
    if (next.start === filters.start && next.end === filters.end && next.branch === filters.branch &&
      next.kind === filters.kind && next.fact === filters.fact && next.author_id === filters.author_id) void report.refetch();
    else setFilters(next);
  }
  const applied = [
    { key: "branch", value: filters.branch, label: filters.branch === "unassigned" ? t("financeReconciliation.noBranch")
      : report.data?.branches.find(branch => String(branch.id) === filters.branch)?.name ?? (filters.branch ? `#${filters.branch}` : "") },
    { key: "kind", value: filters.kind, label: filters.kind ? t(`financeJournal.${filters.kind}`) : "" },
    { key: "fact", value: filters.fact, label: `${t("financeJournal.number")} №${filters.fact}` },
    { key: "author_id", value: authorOptions ? filters.author_id : undefined, label: authorOptions?.find(option => option.value === filters.author_id)?.label ?? `#${filters.author_id}` },
  ].filter(filter => filter.value).map(({ key, label }) => ({
    key, label, clear: () => {
      setDraft(previous => ({ ...previous, [key]: undefined }));
      applyFilters({ ...filters, [key]: undefined });
    },
  }));
  const filterBusy = report.isFetching || download.isPending;
  const change = (next: JournalFilters) => { setDraft(next); applyFilters(next); };
  return <FinanceScreen title={t("fin.journal")} scope={filters} testId="finance-journal" busy={report.isFetching} actions={<>
    <FinancePeriod value={filters} today={today} disabled={filterBusy} onApply={period => change({ ...filters, ...period })} />
    <FinanceBranch branches={report.data?.branches ?? []} value={filters.branch} unassigned disabled={filterBusy}
      onApply={branch => change({ ...filters, branch })} />
    {data?.state === "ready" && data.rows.length > 0 &&
          <Button variant="secondary" isLoading={download.isPending}
            disabled={report.isFetching || normalizeAppError(download.error).status === 409}
            onClick={() => download.mutate(data.revision)}>{t("financeCashflow.export")}</Button>}
  </>}>
    <div className="fin-info"><p>{t("financeJournal.scope")}</p>
      <Link className={linkStyle} to="/app/analytics?tab=finance">{t("analyticsWorkspace.finance")}</Link></div>
    <section className="fin-group">
      <div className="fin-bar" data-testid="finance-journal-toolbar">
        <h2>{t("financeJournal.entries")} {data?.state === "ready" && <span className="fin-tag">{entries.length}</span>}</h2>
        <div className="fin-tools">
          <FinanceSearch label={t("fin.search")} value={search} onChange={value => { setSearch(value); setPage(1); }} />
          <FiltersDialog busy={filterBusy} disabled={!validAdvanced} applied={!!applied.length} onOpen={() => setDraft(filters)}
            onApply={() => change({ ...draft, author_id: authorOptions ? draft.author_id : undefined })}
            onReset={() => change({ start: filters.start, end: filters.end })}>
        <Select label={t("financeJournal.kind")} value={draft.kind || ""}
          options={[{ value: "", label: t("common.all") }, ...journalKinds.map(value => ({
            value, label: t(`financeJournal.${value}`),
          }))]} onChange={event => setDraft({ ...draft, kind: (event.target.value || undefined) as JournalFilters["kind"] })} />
          <Input label={t("financeJournal.number")} type="text" inputMode="numeric" pattern="[1-9][0-9]{0,18}"
            maxLength={19} value={draft.fact || ""}
            onChange={event => setDraft({ ...draft, fact: event.target.value.trim() || undefined })} />
          {authorOptions && <Select label={t("financeJournal.author")} value={draft.author_id || ""}
            options={[{ value: "", label: t("common.all") }, ...authorOptions]}
            onChange={event => setDraft({ ...draft, author_id: event.target.value || undefined })} />}
          </FiltersDialog>
        </div>
      </div>
    <CrmListAppliedFilters filters={applied} disabled={filterBusy} />
    {report.isFetching && !data && <LoadingState />}
    {report.error && <ErrorState error={report.error} onReadRetry={() => report.refetch()} />}
    {data?.state === "too_many" && <StatusNotice tone="info" title={t("financeCashflow.tooMany", { limit: data.limit })} />}
    {data?.state === "ready" && <div data-testid="finance-journal-results">
        {download.error && (normalizeAppError(download.error).status === 409
          ? <StatusNotice tone="warning" title={t("financeBalances.changed")} />
          : <ErrorState error={download.error} />)}
        {!entries.length ? <EmptyState title={t(search.trim() ? "common.noResults" : "financeJournal.empty")} /> :
        <Records label={t("financeJournal.entries")} rows={rows} rowKey={row => row.id} columns={[
          { title: t("financeJournal.kind"), cell: row => <div><strong>{t(`financeJournal.${row.kind}`)} №{row.id}</strong>
            <p className="fin-caption-line">{data.branches.find(branch => branch.id === row.branch)?.name || t("financeReconciliation.noBranch")}</p></div> },
          { title: t("financePeriods.postingDate"), cell: row => <div>
                <p>{formatDate(row.posting_date, "UTC", language)}</p>
                {row.source_date !== row.posting_date && <p className="text-sm">{t("financePeriods.sourceDate")} {formatDate(row.source_date, "UTC", language)}</p>}
          </div> },
          ...(authorOptions ? [{ title: t("financeJournal.author"), cell: (row: typeof rows[number]) =>
            row.author_id == null ? t("financeJournal.authorUnknown") : [row.author_name, "#" + row.author_id].filter(Boolean).join(" · ") }] : []),
          { title: t("fin.basis"), cell: row => {
            const to = row.source === "expense" ? `/app/finance/expenses/drafts?expense=${row.source_id}`
              : row.client ? canViewPayments && `/app/payments?client=${row.client}&payment=${row.source_id}` : row.visit && `/app/appointments/${row.visit}`;
            return <div>
                  <p className="text-sm">{row.source === "visit_price_correction"
                    ? t("financeJournal.source.visit_price_correction", { id: row.source_id })
                    : t(`financeJournal.source.${row.source}`, { id: row.source_id })}</p>
                  {to && <Link className={`${linkStyle} lg:min-h-8`} to={to}>
                    {t(row.source === "expense" ? "financeExpenses.open" : row.client ? "financeCashflow.paymentJournal" : "financeMaterialCosts.openVisit")}
                  </Link>}
            </div>;
          } },
          { title: t("financeExpenses.amount"), numeric: true, cell: row => formatMoney(row.amount, data.currency, language) },
        ]} />}
        {entries.length > 10 && <CrmPagination compact shown={rows.length} total={entries.length} page={page}
          pageSize={pageSize} onPageChange={setPage} onPageSizeChange={setPageSize}
          previousLabel={t("pagination.previous")} nextLabel={t("pagination.next")} />}
    </div>}
    </section>
  </FinanceScreen>;
}
