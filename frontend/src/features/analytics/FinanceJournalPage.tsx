import { keepPreviousData, useMutation, useQuery } from "@tanstack/react-query";
import { useEffect, useState } from "react";
import { Link, useSearchParams } from "react-router";

import { saveCsv } from "../../api/analyticsExports";
import { normalizeAppError } from "../../api/appError";
import { financeJournalApi, journalKinds, type JournalFilters } from "../../api/financeJournal";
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
import type { Business, Id } from "../../types";
import { useAuth } from "../auth/AuthProvider";

const linkStyle = "platforma-focus-ring inline-flex min-h-11 items-center text-sm underline underline-offset-4";

export default function FinanceJournalPage() {
  const { user } = useAuth();
  const { business, error, isLoading } = useActiveBusiness();
  if (isLoading) return <LoadingState scope="page" />;
  if (error) return <ErrorState error={error} />;
  if (!business || !user) return null;
  return <JournalWorkspace business={business} user={user.id} key={`${business.id}:${user.id}`} />;
}

function JournalWorkspace({ business, user }: { business: Business; user: Id }) {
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
  const valid = isCalendarDate(draft.start) && isCalendarDate(draft.end) && draft.start >= "0002-01-01" &&
    draft.start <= draft.end && draft.end <= today && (!draft.fact || /^[1-9]\d{0,18}$/.test(draft.fact));
  const data = report.isPlaceholderData || report.error ? undefined : report.data;
  const rows = data?.state === "ready" ? data.rows.slice((page - 1) * pageSize, page * pageSize) : [];
  const authorOptions = report.data?.authors?.map(({ id, name }) => ({
    value: String(id), label: name ? `${name} · #${id}` : `#${id}`,
  }));
  if (authorOptions && draft.author_id && !authorOptions.some(option => option.value === draft.author_id)) {
    authorOptions.push({ value: draft.author_id, label: `#${draft.author_id}` });
  }
  return <section className="min-w-0 space-y-4" data-testid="finance-journal">
    <h1 className="text-xl font-semibold lg:sr-only">{t("financeJournal.title")}</h1>
    <Link className={linkStyle} to="/app/analytics?tab=finance">{t("analyticsWorkspace.finance")}</Link>
    <Surface as="section" padding="md" className="space-y-3">
      <p className="text-sm text-platforma-subtle">{t("financeJournal.scope")}</p>
      <form className={`grid items-end gap-3 md:grid-cols-2 ${authorOptions ? "xl:grid-cols-3" : "xl:grid-cols-[minmax(0,1.2fr)_repeat(3,minmax(0,1fr))_auto]"}`}
        onSubmit={event => {
          event.preventDefault();
          if (!valid) return;
          setPage(1);
          download.reset();
          if (draft.start === filters.start && draft.end === filters.end && draft.branch === filters.branch
            && draft.kind === filters.kind && draft.fact === filters.fact && draft.author_id === filters.author_id) void report.refetch();
          else setFilters(draft);
        }}>
        <DateRangePicker label={t("analyticsWorkspace.period")} today={today} max={today} allowClear={false}
          value={{ from: draft.start, to: draft.end }} onChange={({ from, to }) => setDraft({ ...draft, start: from, end: to })} />
        <Select label={t("financeReconciliation.branch")} value={draft.branch || ""}
          options={[{ value: "", label: t("branches.all") }, ...(report.data?.branches || []).map(branch => ({
            value: branch.id, label: branch.name,
          })), { value: "unassigned", label: t("financeReconciliation.noBranch") }]}
          onChange={event => setDraft({ ...draft, branch: event.target.value || undefined })} />
        <Select label={t("financeJournal.kind")} value={draft.kind || ""}
          options={[{ value: "", label: t("common.all") }, ...journalKinds.map(value => ({
            value, label: t(`financeJournal.${value}`),
          }))]} onChange={event => setDraft({ ...draft, kind: (event.target.value || undefined) as JournalFilters["kind"] })} />
        <Input label={t("financeJournal.number")} type="text" inputMode="numeric" maxLength={19} value={draft.fact || ""}
          onChange={event => setDraft({ ...draft, fact: event.target.value.trim() || undefined })} />
        {authorOptions && <Select label={t("financeJournal.author")} value={draft.author_id || ""}
          options={[{ value: "", label: t("common.all") }, ...authorOptions]}
          onChange={event => setDraft({ ...draft, author_id: event.target.value || undefined })} />}
        <Button type="submit" isLoading={report.isFetching} disabled={!valid || download.isPending}>{t("financeCashflow.show")}</Button>
      </form>
    </Surface>
    {report.isFetching && !data && <LoadingState />}
    {report.error && <ErrorState error={report.error} />}
    {data?.state === "too_many" && <StatusNotice tone="info" title={t("financeCashflow.tooMany", { limit: data.limit })} />}
    {data?.state === "ready" && (data.rows.length === 0 ? <EmptyState title={t("financeJournal.empty")} /> :
      <Surface as="section" padding="md" className="space-y-3">
        <div className="flex flex-wrap items-center justify-between gap-2">
          <h2 className="font-semibold">{t("financeJournal.entries")}</h2>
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
            const to = row.client ? `/app/payments?client=${row.client}&payment=${row.source_id}` : row.visit ? `/app/appointments/${row.visit}` : null;
            return <li key={row.id} className="grid min-w-0 gap-2 py-3 sm:grid-cols-[minmax(0,1fr)_auto]">
              <div className="min-w-0 break-words">
                <h3 className="font-semibold">{t(`financeJournal.${row.kind}`)} №{row.id}</h3>
                <p className="text-sm text-platforma-subtle">{formatDate(row.posting_date, "UTC", language)} · {branch || t("financeReconciliation.noBranch")}</p>
                {row.source_date !== row.posting_date && <p className="text-sm">{t("financePeriods.sourceDate")} {formatDate(row.source_date, "UTC", language)}</p>}
                <p className="text-sm">{t(`financeJournal.source.${row.source}`, { id: row.source_id })}</p>
                {row.author_id !== undefined && <p className="text-sm text-platforma-subtle">
                  {row.author_id === null ? t("financeJournal.authorUnknown") : `${row.author_name ? `${row.author_name} · ` : ""}#${row.author_id}`}
                </p>}
                {to && <Link className={linkStyle} to={to}>
                  {t(row.client ? "financeCashflow.paymentJournal" : "financeMaterialCosts.openVisit")}
                </Link>}
              </div>
              <p className="font-semibold tabular-nums">{formatMoney(row.amount, data.currency, language)}</p>
            </li>;
          })}
        </ul>
        {data.rows.length > 10 && <CrmPagination compact shown={rows.length} total={data.rows.length} page={page}
          pageSize={pageSize} onPageChange={setPage} onPageSizeChange={setPageSize}
          previousLabel={t("pagination.previous")} nextLabel={t("pagination.next")} />}
      </Surface>)}
  </section>;
}
