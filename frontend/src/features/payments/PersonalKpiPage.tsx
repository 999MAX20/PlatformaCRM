import { keepPreviousData, useMutation, useQuery } from "@tanstack/react-query";
import { useEffect, useState } from "react";
import { Link, useSearchParams } from "react-router";
import { saveCsv } from "../../api/analyticsExports";
import { normalizeAppError } from "../../api/appError";
import { personalKpiApi, type PersonalKpiFilters } from "../../api/personalKpi";
import { CrmPagination } from "../../components/crm/CrmPagination";
import { usePageHeader } from "../../components/layout/PageHeaderContext";
import { Button } from "../../components/ui/Button";
import { Surface } from "../../components/ui/Card";
import { DateRangePicker, isCalendarDate } from "../../components/ui/DateRangePicker";
import { Modal } from "../../components/ui/Modal";
import { Select } from "../../components/ui/Select";
import { EmptyState, ErrorState, LoadingState } from "../../components/ui/StateViews";
import { StatusNotice } from "../../components/ui/StatusNotice";
import { useActiveBusiness } from "../../hooks/useBusiness";
import { dateInTimeZone, formatDate } from "../../lib/format";
import { useI18n } from "../../lib/i18n";
import type { Business, Id } from "../../types";
import { useAuth } from "../auth/AuthProvider";
import { exactFinanceAmounts } from "../analytics/financeAmounts";
import { KpiTargetResults } from "./KpiTargetPreview";

const bases = ["rendered", "allocated"] as const;

export default function PersonalKpiPage() {
  const { business, isLoading, error } = useActiveBusiness();
  const { user } = useAuth();
  const [params] = useSearchParams();
  if (isLoading) return <LoadingState scope="page" />;
  if (error) return <ErrorState error={error} />;
  if (!business || !user) return null;
  const today = dateInTimeZone(new Date(), business.timezone);
  const start = params.get("start") ?? "";
  const end = params.get("end") ?? "";
  const scoped = isCalendarDate(start) && isCalendarDate(end) && start >= "0002-01-01" && start <= end && end <= today;
  const basis = params.get("basis") === "allocated" ? "allocated" : "rendered";
  const initial: PersonalKpiFilters = { start: scoped ? start : `${today.slice(0, 7)}-01`, end: scoped ? end : today, basis };
  return <PersonalKpiReport key={`${user.id}:${business.id}:${params}`} business={business} user={user.id} initial={initial} />;
}

function PersonalKpiReport({ business, user, initial }: { business: Business; user: Id; initial: PersonalKpiFilters }) {
  const { t, language } = useI18n();
  const { setPageHeader } = usePageHeader();
  const today = dateInTimeZone(new Date(), business.timezone);
  const [filters, setFilters] = useState(initial);
  const [draft, setDraft] = useState(filters);
  const [page, setPage] = useState(1);
  const [pageSize, setPageSize] = useState(20);
  const [showExample, setShowExample] = useState(false);
  const report = useQuery({
    queryKey: ["personal-kpi", business.id, user, filters],
    queryFn: ({ signal }) => personalKpiApi.report(business.id, filters, signal),
    retry: false, gcTime: 0, placeholderData: keepPreviousData,
  });
  const download = useMutation({ mutationFn: async (revision: string) => {
    saveCsv(await personalKpiApi.export(business.id, filters, revision), "personal-kpi-basis.csv");
  }});
  useEffect(() => {
    setPageHeader({ title: t("personalKpi.title") });
    return () => setPageHeader(null);
  }, [setPageHeader, t]);
  if (report.error && ["permission", "authentication"].includes(normalizeAppError(report.error).category)) {
    return <ErrorState error={report.error} />;
  }
  const valid = isCalendarDate(draft.start) && isCalendarDate(draft.end) &&
    draft.start >= "0002-01-01" && draft.start <= draft.end && draft.end <= today;
  const data = report.isPlaceholderData || report.error ? undefined : report.data;
  const example = data?.control_example;
  const rows = data?.state === "ready" ? data.rows.slice((page - 1) * pageSize, page * pageSize) : [];
  const { money, decimal } = exactFinanceAmounts(language);
  return <section className="min-w-0 space-y-4">
    <h1 className="text-xl font-semibold lg:sr-only">{t("personalKpi.title")}</h1>
    <div className="flex flex-wrap items-center justify-between gap-2">
      <Link to="/app/account" className="platforma-focus-ring inline-flex min-h-11 items-center text-sm underline underline-offset-4">
        {t("account.profileEyebrow")}
      </Link>
      {example && <Button id="personal-kpi-control-example" type="button" variant="secondary" size="lg"
        onClick={() => setShowExample(true)}>{t("kpiTarget.controlExample")}</Button>}
    </div>
    <Surface as="section" padding="md" className="space-y-3">
      <p className="text-sm text-platforma-subtle">{t("personalKpi.scope")}</p>
      <form className="grid items-end gap-3 sm:grid-cols-[minmax(0,1.3fr)_minmax(0,1fr)_auto]" onSubmit={event => {
        event.preventDefault();
        if (!valid) return;
        download.reset();
        setPage(1);
        if (filters.start === draft.start && filters.end === draft.end && filters.basis === draft.basis) void report.refetch();
        else setFilters(draft);
      }}>
        <DateRangePicker label={t("analyticsWorkspace.period")} today={today} max={today} allowClear={false}
          value={{ from: draft.start, to: draft.end }} onChange={({ from, to }) => setDraft({ ...draft, start: from, end: to })} />
        <Select label={t("kpiPreview.basis")} options={bases.map(value => ({ value, label: t(`kpiPreview.${value}`) }))}
          value={draft.basis} onChange={event => setDraft({ ...draft, basis: event.target.value as PersonalKpiFilters["basis"] })} />
        <Button type="submit" disabled={!valid || download.isPending} isLoading={report.isFetching}>{t("personalKpi.show")}</Button>
      </form>
    </Surface>
    {report.isFetching && !data && <LoadingState />}
    {report.error && <ErrorState error={report.error} onReadRetry={() => report.refetch()} />}
    {data?.state === "too_many" && <StatusNotice tone="info" title={t("financeCashflow.tooMany", { limit: data.limit })} />}
    {data?.state === "setup_required" && <StatusNotice tone="info" title={t("personalKpi.setup")} />}
    {data?.state === "ready" && <Surface as="section" padding="md" className="space-y-3">
      <div className="flex flex-wrap items-start justify-between gap-2">
        <dl className="space-y-1">
          <dt className="text-sm text-platforma-subtle">{t("personalKpi.total")}</dt>
          <dd className="break-words text-xl font-semibold tabular-nums">{money(data.basis_total)}</dd>
          <dd className="text-sm">{t("personalKpi.count", { count: data.confirmed_count })}</dd>
          {data.review_count > 0 && <dd className="text-sm text-platforma-subtle">{t("personalKpi.review", { count: data.review_count })}</dd>}
        </dl>
        <Button variant="secondary" disabled={report.isFetching || normalizeAppError(download.error).status === 409}
          isLoading={download.isPending} onClick={() => download.mutate(data.revision)}>{t("financeCashflow.export")}</Button>
      </div>
      {download.error && (normalizeAppError(download.error).status === 409
        ? <StatusNotice tone="warning" title={t("financeBalances.changed")} /> : <ErrorState error={download.error} />)}
      {rows.length === 0 ? <EmptyState title={t("personalKpi.empty")} /> :
        <ul className="divide-y divide-platforma-border">
          {rows.map(row => <li key={row.fact} className="grid min-w-0 gap-2 py-2.5 sm:grid-cols-[minmax(0,1fr)_auto]">
            <div>
              <p className="font-medium">{t("personalKpi.fact", { id: row.fact })}</p>
              <p className="text-sm text-platforma-subtle">{formatDate(row.posting_date, "UTC", language)} · {t("personalKpi.share", { value: decimal(row.share) })}</p>
            </div>
            <p className="font-semibold tabular-nums">{money(row.basis_amount)}</p>
          </li>)}
        </ul>}
      {data.rows.length > 10 && <CrmPagination compact shown={rows.length} total={data.rows.length}
        page={page} pageSize={pageSize} onPageChange={setPage} onPageSizeChange={setPageSize}
        previousLabel={t("pagination.previous")} nextLabel={t("pagination.next")} />}
    </Surface>}
    {example && <Modal title={t("kpiTarget.controlExample")} open={showExample}
      focusReturnId="personal-kpi-control-example" onClose={() => setShowExample(false)}>
      <div className="space-y-4">
        <p className="text-sm text-platforma-subtle">{t("personalKpi.controlScope")}</p>
        <dl className="grid grid-cols-2 gap-3 text-sm">
          {(["target", "actual", "rate", "bonus"] as const).map(key => <div key={key} className="min-w-0">
            <dt className="text-platforma-subtle">{t(`kpiTarget.${key}`)}</dt>
            <dd className="break-words font-semibold tabular-nums">{key === "rate" ? `${decimal(example.inputs[key])}%` : money(example.inputs[key])}</dd>
          </div>)}
        </dl>
        <KpiTargetResults result={example.estimate} />
      </div>
    </Modal>}
  </section>;
}
