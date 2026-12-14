import { FinanceScreen, Records } from "../analytics/finance/FinancePanels";
import { Figure, FinancePeriod } from "../analytics/finance/FinanceControls";
import { keepPreviousData, useMutation, useQuery } from "@tanstack/react-query";
import { useState } from "react";
import { Link, useSearchParams } from "react-router";
import { saveCsv } from "../../api/analyticsExports";
import { normalizeAppError } from "../../api/appError";
import { personalKpiApi, type PersonalKpiFilters } from "../../api/personalKpi";
import { CrmPagination } from "../../components/crm/CrmPagination";
import { Button } from "../../components/ui/Button";
import { isCalendarDate } from "../../components/ui/DateRangePicker";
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
  const today = dateInTimeZone(new Date(), business.timezone);
  const [filters, setFilters] = useState(initial);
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
  if (report.error && ["permission", "authentication"].includes(normalizeAppError(report.error).category)) {
    return <ErrorState error={report.error} />;
  }
  const data = report.isPlaceholderData || report.error ? undefined : report.data;
  const example = data?.control_example;
  const rows = data?.state === "ready" ? data.rows.slice((page - 1) * pageSize, page * pageSize) : [];
  const { money, decimal } = exactFinanceAmounts(language);
  const busy = report.isFetching || download.isPending;
  const apply = (draft: PersonalKpiFilters) => {
        download.reset();
        setPage(1);
        if (filters.start === draft.start && filters.end === draft.end && filters.basis === draft.basis) void report.refetch();
        else setFilters(draft);
  };
  return <FinanceScreen title={t("personalKpi.title")} scope={filters} busy={report.isFetching} actions={<>
      <FinancePeriod value={filters} today={today} disabled={busy} onApply={period => apply({ ...filters, ...period })} />
      {data?.state === "ready" && <Button variant="secondary" disabled={report.isFetching || normalizeAppError(download.error).status === 409}
          isLoading={download.isPending} onClick={() => download.mutate(data.revision)}>{t("financeCashflow.export")}</Button>}
    </>}>
    <div className="fin-tools justify-between">
      <Select label={t("kpiPreview.basis")} options={bases.map(value => ({ value, label: t(`kpiPreview.${value}`) }))}
        disabled={busy} value={filters.basis} onChange={event => apply({ ...filters, basis: event.target.value as PersonalKpiFilters["basis"] })} />
      {example && <Button id="personal-kpi-control-example" type="button" variant="secondary" size="lg"
        onClick={() => setShowExample(true)}>{t("kpiTarget.controlExample")}</Button>}
    </div>
    {report.isFetching && !data && <LoadingState />}
    {report.error && <ErrorState error={report.error} onReadRetry={() => report.refetch()} />}
    {data?.state === "too_many" && <StatusNotice tone="info" title={t("financeCashflow.tooMany", { limit: data.limit })} />}
    {data?.state === "setup_required" && <StatusNotice tone="info" title={t("personalKpi.setup")} />}
    {data?.state === "ready" && <>
      <div className="fin-stats fin-totals">
        <Figure title={t("personalKpi.total")} value={money(data.basis_total)} />
        <Figure title={t("fin.facts")} value={String(data.confirmed_count)} />
        <Figure title={t("fin.checkRequired")} value={String(data.review_count)} />
      </div>
      <section className="fin-group">
        <div className="fin-bar"><h2>{t("fin.myShares")}</h2></div>
      {download.error && (normalizeAppError(download.error).status === 409
        ? <StatusNotice tone="warning" title={t("financeBalances.changed")} /> : <ErrorState error={download.error} />)}
      {rows.length === 0 ? <EmptyState title={t("personalKpi.empty")} /> :
        <Records rows={rows} label={t("fin.myShares")} rowKey={row => row.fact} columns={[
          { title: t("kpiPreview.fact"), cell: row => <strong>{t("personalKpi.fact", { id: row.fact })}</strong> },
          { title: t("fin.posted"), cell: row => formatDate(row.posting_date, "UTC", language) },
          { title: t("fin.share"), numeric: true, cell: row => t("personalKpi.share", { value: decimal(row.share) }) },
          { title: t("kpiPreview.basis"), numeric: true, cell: row => money(row.basis_amount) },
        ]} />}
      {data.rows.length > 10 && <CrmPagination compact shown={rows.length} total={data.rows.length}
        page={page} pageSize={pageSize} onPageChange={setPage} onPageSizeChange={setPageSize}
        previousLabel={t("pagination.previous")} nextLabel={t("pagination.next")} />}
      </section>
    </>}
    <div className="fin-info"><p>{t("personalKpi.scope")}</p>
      <Link to="/app/account" className="platforma-focus-ring inline-flex min-h-11 items-center text-sm underline underline-offset-4">
        {t("account.profileEyebrow")}
      </Link>
    </div>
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
  </FinanceScreen>;
}
