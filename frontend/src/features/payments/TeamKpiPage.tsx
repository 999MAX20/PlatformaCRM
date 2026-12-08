import { keepPreviousData, useMutation, useQuery } from "@tanstack/react-query";
import { useEffect, useState } from "react";
import { Link } from "react-router";
import { saveCsv } from "../../api/analyticsExports";
import { normalizeAppError } from "../../api/appError";
import { teamKpiApi, type TeamKpiFilters } from "../../api/teamKpi";
import { CrmPagination } from "../../components/crm/CrmPagination";
import { usePageHeader } from "../../components/layout/PageHeaderContext";
import { Button } from "../../components/ui/Button";
import { Surface } from "../../components/ui/Card";
import { DateRangePicker, isCalendarDate } from "../../components/ui/DateRangePicker";
import { Select } from "../../components/ui/Select";
import { EmptyState, ErrorState, LoadingState } from "../../components/ui/StateViews";
import { StatusNotice } from "../../components/ui/StatusNotice";
import { useActiveBusiness } from "../../hooks/useBusiness";
import { dateInTimeZone } from "../../lib/format";
import { useI18n } from "../../lib/i18n";
import type { Business, Id } from "../../types";
import { exactFinanceAmounts } from "../analytics/financeAmounts";
import { useAuth } from "../auth/AuthProvider";

const bases = ["rendered", "allocated"] as const;

export default function TeamKpiPage() {
  const { business, isLoading, error } = useActiveBusiness();
  const { user } = useAuth();
  if (isLoading) return <LoadingState scope="page" />;
  if (error) return <ErrorState error={error} />;
  if (!business || !user) return null;
  return <TeamKpiReport key={`${user.id}:${business.id}`} business={business} user={user.id} />;
}

function TeamKpiReport({ business, user }: { business: Business; user: Id }) {
  const { t, language } = useI18n();
  const { setPageHeader } = usePageHeader();
  const today = dateInTimeZone(new Date(), business.timezone);
  const [filters, setFilters] = useState<TeamKpiFilters>({ start: `${today.slice(0, 7)}-01`, end: today, basis: "rendered" });
  const [draft, setDraft] = useState(filters);
  const [page, setPage] = useState(1);
  const [pageSize, setPageSize] = useState(20);
  const [memberName, setMemberName] = useState("");
  const report = useQuery({
    queryKey: ["team-kpi", business.id, user, filters],
    queryFn: ({ signal }) => teamKpiApi.report(business.id, filters, signal),
    retry: false, gcTime: 0, placeholderData: keepPreviousData,
  });
  const download = useMutation({ mutationFn: async (revision: string) => {
    saveCsv(await teamKpiApi.export(business.id, filters, revision), "team-kpi-basis.csv");
  } });
  const title = t("teamKpi.title");
  useEffect(() => {
    setPageHeader({ title });
    return () => setPageHeader(null);
  }, [setPageHeader, title]);
  if (report.error && ["permission", "authentication"].includes(normalizeAppError(report.error).category)) {
    return <ErrorState error={report.error} />;
  }
  const data = report.error || report.isPlaceholderData ? undefined : report.data;
  const valid = isCalendarDate(draft.start) && isCalendarDate(draft.end) &&
    draft.start >= "0002-01-01" && draft.start <= draft.end && draft.end <= today;
  const rows = data?.state === "ready" ? data.rows.slice((page - 1) * pageSize, page * pageSize) : [];
  const { money } = exactFinanceAmounts(language);
  const selectMember = (member?: Id, name = "") => {
    download.reset();
    setPage(1);
    setDraft(current => ({ ...current, member }));
    setFilters(current => ({ ...current, member }));
    setMemberName(name);
  };
  return <section className="min-w-0 space-y-4">
    <h1 className="text-xl font-semibold lg:sr-only">{title}</h1>
    <Link to="/app/finance/kpi-preview" className="platforma-focus-ring inline-flex min-h-11 items-center text-sm underline underline-offset-4">
      {t("kpiPreview.title")}
    </Link>
    <Surface as="section" padding="md" className="space-y-3">
      <p className="text-sm text-platforma-subtle">{t("teamKpi.scope")}</p>
      <form className="grid items-end gap-3 sm:grid-cols-2 xl:grid-cols-[minmax(0,1.4fr)_repeat(3,minmax(0,1fr))_auto]"
        onSubmit={event => {
          event.preventDefault();
          if (!valid) return;
          download.reset();
          setPage(1);
          if (draft.start === filters.start && draft.end === filters.end && draft.basis === filters.basis
            && draft.branch === filters.branch && draft.role === filters.role) {
            void report.refetch();
          } else setFilters(draft);
        }}>
        <DateRangePicker label={t("analyticsWorkspace.period")} today={today} max={today} allowClear={false}
          value={{ from: draft.start, to: draft.end }} onChange={({ from, to }) => setDraft({ ...draft, start: from, end: to })} />
        <Select label={t("branches.branch")} value={draft.branch ?? ""} options={[
          { value: "", label: t("branches.all") }, ...(report.data?.branches ?? []).map(branch => ({ value: branch.id, label: branch.name })),
        ]} onChange={event => setDraft({ ...draft, branch: Number(event.target.value) || undefined })} />
        <Select label={t("kpiPreview.basis")} options={bases.map(value => ({ value, label: t(`kpiPreview.${value}`) }))}
          value={draft.basis} onChange={event => setDraft({ ...draft, basis: event.target.value as TeamKpiFilters["basis"] })} />
        <Select label={t("teamKpi.currentRole")} value={draft.role ?? ""} options={[
          { value: "", label: t("settings.company.allRoles") },
          ...(report.data?.roles ?? []).map(role => ({ value: role.code, label: role.name ?? t(`settings.role.${role.code}`) })),
        ]} onChange={event => setDraft({ ...draft, role: event.target.value || undefined })} />
        <Button type="submit" disabled={!valid || download.isPending} isLoading={report.isFetching}>{t("teamKpi.show")}</Button>
      </form>
      {filters.member != null && <div className="flex flex-wrap items-center gap-2">
        <span className="break-words font-medium">{memberName}</span>
        <Button variant="secondary" disabled={download.isPending} onClick={() => selectMember()}>{t("common.clearSelection")}</Button>
      </div>}
    </Surface>
    {report.isFetching && !data && <LoadingState />}
    {report.error && <ErrorState error={report.error} onReadRetry={() => report.refetch()} retrying={report.isFetching} />}
    {data?.state === "too_many" && <StatusNotice tone="info" title={t("financeCashflow.tooMany", { limit: data.limit })} />}
    {data?.state === "setup_required" && <StatusNotice tone="info" title={t("teamKpi.setup")} />}
    {data?.state === "ready" && <Surface as="section" padding="md" className="space-y-3">
      <div className="flex flex-wrap items-start justify-between gap-2">
        <dl className="space-y-1">
          <dt className="text-sm text-platforma-subtle">{t("teamKpi.total")}</dt>
          <dd className="break-words text-xl font-semibold tabular-nums">{money(data.basis_total)}</dd>
          <dd className="text-sm">{t("personalKpi.count", { count: data.confirmed_count })}</dd>
          {data.review_count > 0 && <dd className="text-sm text-platforma-subtle">{t("personalKpi.review", { count: data.review_count })}</dd>}
          {data.unattributed_count > 0 && <dd className="text-sm text-platforma-subtle">
            {t("teamKpi.unattributed", { count: data.unattributed_count })}
          </dd>}
        </dl>
        <Button variant="secondary" disabled={report.isFetching || normalizeAppError(download.error).status === 409}
          isLoading={download.isPending} onClick={() => download.mutate(data.revision)}>{t("financeCashflow.export")}</Button>
      </div>
      {download.error && (normalizeAppError(download.error).status === 409
        ? <StatusNotice tone="warning" title={t("financeBalances.changed")} /> : <ErrorState error={download.error} />)}
      {rows.length === 0 ? <EmptyState title={t("teamKpi.empty")} /> :
        <ul className="divide-y divide-platforma-border">
          {rows.map(row => <li key={row.member} className="grid min-w-0 items-start gap-2 py-3 sm:grid-cols-[minmax(0,1fr)_auto]">
            <div className="min-w-0">
              <p className="break-words font-medium">{row.name}</p>
              <p className="text-sm text-platforma-subtle">{t("personalKpi.count", { count: row.confirmed_count })}</p>
              {row.review_count > 0 && <p className="text-sm text-platforma-subtle">{t("personalKpi.review", { count: row.review_count })}</p>}
              {filters.member == null && <Button variant="ghost" className="whitespace-normal text-start break-words" disabled={download.isPending}
                onClick={() => selectMember(row.member, row.name)}>{t("teamKpi.onlyMember", { name: row.name })}</Button>}
            </div>
            <p className="font-semibold tabular-nums">{money(row.basis_amount)}</p>
          </li>)}
        </ul>}
      {data.rows.length > 10 && <CrmPagination compact shown={rows.length} total={data.rows.length} page={page}
        pageSize={pageSize} onPageChange={setPage} onPageSizeChange={setPageSize}
        previousLabel={t("pagination.previous")} nextLabel={t("pagination.next")} />}
    </Surface>}
  </section>;
}
