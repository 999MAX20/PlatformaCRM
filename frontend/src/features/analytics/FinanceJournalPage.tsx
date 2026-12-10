import { keepPreviousData, useMutation, useQuery } from "@tanstack/react-query";
import { useEffect, useState } from "react";
import { Link, useSearchParams } from "react-router";

import { saveCsv } from "../../api/analyticsExports";
import { normalizeAppError } from "../../api/appError";
import { financeJournalApi, journalKinds, type JournalFilters } from "../../api/financeJournal";
import { CrmListAppliedFilters, CrmListFilterDialog, CrmListToolbar, CrmListWorkspace } from "../../components/crm/CrmListWorkspace";
import { CrmPagination } from "../../components/crm/CrmPagination";
import { usePageHeader } from "../../components/layout/PageHeaderContext";
import { Button } from "../../components/ui/Button";
import { Surface } from "../../components/ui/Card";
import { DateRangePicker, isCalendarDate } from "../../components/ui/DateRangePicker";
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

const linkStyle = "platforma-focus-ring inline-flex min-h-11 items-center text-sm underline underline-offset-4";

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
  const { setPageHeader } = usePageHeader();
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
  const [advanced, setAdvanced] = useState<Pick<JournalFilters, "fact" | "author_id">>({});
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
  useEffect(() => {
    setPageHeader({ title: t("financeJournal.title") });
    return () => setPageHeader(null);
  }, [setPageHeader, t]);
  if (report.error && ["permission", "authentication"].includes(normalizeAppError(report.error).category)) {
    return <ErrorState error={report.error} />;
  }
  const validPeriod = isCalendarDate(draft.start) && isCalendarDate(draft.end) && draft.start >= "0002-01-01" &&
    draft.start <= draft.end && draft.end <= today;
  const validAdvanced = !advanced.fact || /^[1-9]\d{0,18}$/.test(advanced.fact);
  const data = report.isPlaceholderData || report.error ? undefined : report.data;
  const rows = data?.state === "ready" ? data.rows.slice((page - 1) * pageSize, page * pageSize) : [];
  const authorOptions = report.data?.authors?.map(({ id, name }) => ({
    value: String(id), label: name ? `${name} · #${id}` : `#${id}`,
  }));
  if (authorOptions && advanced.author_id && !authorOptions.some(option => option.value === advanced.author_id)) {
    authorOptions.push({ value: advanced.author_id, label: `#${advanced.author_id}` });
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
  return <CrmListWorkspace title={t("financeJournal.title")} testId="finance-journal"
    backLink={<Link className={linkStyle} to="/app/analytics?tab=finance">{t("analyticsWorkspace.finance")}</Link>}>
    <CrmListToolbar compactFilters testId="finance-journal-toolbar" onSubmit={event => {
      event.preventDefault();
      if (validPeriod && !filterBusy) applyFilters(draft);
    }}>
      <div className="col-span-2 min-w-0 sm:w-56">
        <DateRangePicker label={t("analyticsWorkspace.period")} today={today} max={today} allowClear={false}
          value={{ from: draft.start, to: draft.end }} onChange={({ from, to }) => setDraft({ ...draft, start: from, end: to })} />
      </div>
      <div className="min-w-0 sm:w-44">
        <Select label={t("financeReconciliation.branch")} value={draft.branch || ""}
          options={[{ value: "", label: t("branches.all") }, ...(report.data?.branches || []).map(branch => ({
            value: branch.id, label: branch.name,
          })), { value: "unassigned", label: t("financeReconciliation.noBranch") }]}
          onChange={event => setDraft({ ...draft, branch: event.target.value || undefined })} />
      </div>
      <div className="min-w-0 sm:w-48">
        <Select label={t("financeJournal.kind")} value={draft.kind || ""}
          options={[{ value: "", label: t("common.all") }, ...journalKinds.map(value => ({
            value, label: t(`financeJournal.${value}`),
          }))]} onChange={event => setDraft({ ...draft, kind: (event.target.value || undefined) as JournalFilters["kind"] })} />
      </div>
      <div className="col-span-2 flex min-w-0 flex-wrap items-center gap-2">
        <CrmListFilterDialog disabled={download.isPending} applyDisabled={!validPeriod || !validAdvanced || report.isFetching}
          onOpen={() => setAdvanced({ fact: draft.fact, author_id: draft.author_id })}
          onApply={() => {
            const next = { ...draft, ...advanced, author_id: authorOptions ? advanced.author_id : undefined };
            setDraft(next);
            applyFilters(next);
          }}>
          <Input label={t("financeJournal.number")} type="text" inputMode="numeric" pattern="[1-9][0-9]{0,18}"
            maxLength={19} value={advanced.fact || ""}
            onChange={event => setAdvanced({ ...advanced, fact: event.target.value.trim() || undefined })} />
          {authorOptions && <Select label={t("financeJournal.author")} value={advanced.author_id || ""}
            options={[{ value: "", label: t("common.all") }, ...authorOptions]}
            onChange={event => setAdvanced({ ...advanced, author_id: event.target.value || undefined })} />}
        </CrmListFilterDialog>
        <Button type="submit" className="min-h-11" isLoading={report.isFetching} disabled={!validPeriod || download.isPending}>{t("financeCashflow.show")}</Button>
      </div>
    </CrmListToolbar>
    <CrmListAppliedFilters filters={applied} disabled={filterBusy} />
    {report.isFetching && !data && <LoadingState />}
    {report.error && <ErrorState error={report.error} />}
    {data?.state === "too_many" && <StatusNotice tone="info" title={t("financeCashflow.tooMany", { limit: data.limit })} />}
    {data?.state === "ready" && (data.rows.length === 0 ? <EmptyState title={t("financeJournal.empty")} /> :
      <Surface as="section" padding="md" className="space-y-3" data-testid="finance-journal-results">
        <div className="flex flex-wrap items-center justify-between gap-2">
          <div>
            <h2 className="font-semibold">{t("financeJournal.entries")}</h2>
            <p className="text-sm text-platforma-subtle">{formatDate(filters.start, "UTC", language)} – {formatDate(filters.end, "UTC", language)}</p>
          </div>
          <Button variant="secondary" isLoading={download.isPending}
            disabled={report.isFetching || normalizeAppError(download.error).status === 409}
            onClick={() => download.mutate(data.revision)}>{t("financeCashflow.export")}</Button>
        </div>
        {download.error && (normalizeAppError(download.error).status === 409
          ? <StatusNotice tone="warning" title={t("financeBalances.changed")} />
          : <ErrorState error={download.error} />)}
        <ul className="divide-y divide-platforma-border border-t border-platforma-border">
          {rows.map(row => {
            const branch = data.branches.find(branch => branch.id === row.branch)?.name;
            const to = row.source === "expense" ? `/app/finance/expenses/drafts?expense=${row.source_id}`
              : row.client ? canViewPayments && `/app/payments?client=${row.client}&payment=${row.source_id}` : row.visit && `/app/appointments/${row.visit}`;
            return <li key={row.id} className="grid min-w-0 grid-cols-[minmax(0,1fr)_auto] items-start gap-x-3 gap-y-1 py-2.5 lg:grid-cols-[minmax(0,1.1fr)_minmax(0,.8fr)_minmax(0,1.1fr)_minmax(9rem,auto)]">
              <h3 className="min-w-0 break-words font-semibold">{t(`financeJournal.${row.kind}`)} №{row.id}</h3>
              <p className="col-start-2 row-start-1 text-right font-semibold tabular-nums lg:col-start-4">{formatMoney(row.amount, data.currency, language)}</p>
              <div className="col-span-2 min-w-0 break-words text-sm text-platforma-subtle lg:col-span-1 lg:col-start-2 lg:row-start-1">
                <p>{formatDate(row.posting_date, "UTC", language)}</p>
                <p>{branch || t("financeReconciliation.noBranch")}</p>
                {row.source_date !== row.posting_date && <p className="text-sm">{t("financePeriods.sourceDate")} {formatDate(row.source_date, "UTC", language)}</p>}
              </div>
              <div className="col-span-2 min-w-0 break-words lg:col-span-1 lg:col-start-3 lg:row-start-1">
                <div className="lg:flex lg:flex-wrap lg:items-baseline lg:gap-x-3">
                  <p className="text-sm">{t(`financeJournal.source.${row.source}`, { id: row.source_id })}</p>
                  {to && <Link className={`${linkStyle} lg:min-h-8`} to={to}>
                    {t(row.source === "expense" ? "financeExpenses.open" : row.client ? "financeCashflow.paymentJournal" : "financeMaterialCosts.openVisit")}
                  </Link>}
                </div>
                {row.author_id !== undefined && <p className="text-sm text-platforma-subtle">
                  {row.author_id === null ? t("financeJournal.authorUnknown") : `${row.author_name ? `${row.author_name} · ` : ""}#${row.author_id}`}
                </p>}
              </div>
            </li>;
          })}
        </ul>
        {data.rows.length > 10 && <CrmPagination compact shown={rows.length} total={data.rows.length} page={page}
          pageSize={pageSize} onPageChange={setPage} onPageSizeChange={setPageSize}
          previousLabel={t("pagination.previous")} nextLabel={t("pagination.next")} />}
      </Surface>)}
    <p className="text-sm text-platforma-subtle">{t("financeJournal.scope")}</p>
  </CrmListWorkspace>;
}
