import { useMutation, useQuery } from "@tanstack/react-query";
import { useState } from "react";
import { Link } from "react-router";

import { analyticsApi } from "../../api/analytics";
import { analyticsExports } from "../../api/analyticsExports";
import { normalizeAppError } from "../../api/appError";
import { CrmPagination } from "../../components/crm/CrmPagination";
import { Button } from "../../components/ui/Button";
import { ErrorState, LoadingState } from "../../components/ui/StateViews";
import { StatusNotice } from "../../components/ui/StatusNotice";
import { formatDateTime, formatMoney } from "../../lib/format";
import { useI18n } from "../../lib/i18n";
import type { Id } from "../../types";
import type { AnalyticsPeriod } from "../../types/analyticsWorkspace";

export function AccrualRegisterDetails({ business, userId, period, currency }: {
  business: Id; userId: Id; period: AnalyticsPeriod; currency: string;
}) {
  const { t, language } = useI18n();
  const [page, setPage] = useState(1);
  const [pageSize, setPageSize] = useState(20);
  const register = useQuery({
    queryKey: ["analytics-accruals", userId, business, period.start, period.end],
    queryFn: ({ signal }) => analyticsApi.accrualRegister(business, period, signal),
    staleTime: 0,
    gcTime: 0,
    refetchOnWindowFocus: false,
    retry: false,
  });
  const download = useMutation({
    mutationFn: (revision: string) => analyticsExports.accrualRegister(business, period, revision),
  });
  function refresh() {
    download.reset();
    setPage(1);
    void register.refetch();
  }
  const refreshButton = <Button variant="secondary" onClick={refresh}>{t("analyticsWorkspace.refresh")}</Button>;

  if (register.isPending) return <LoadingState />;
  if (register.error) {
    const status = normalizeAppError(register.error).category;
    return <ErrorState error={register.error} action={status === "permission" || status === "authentication" ? undefined : refreshButton} />;
  }
  const result = register.data;
  if (!result) return null;
  if (result.state === "too_many") return <StatusNotice tone="info" title={t("finance.accrualRegister.tooMany", { limit: result.limit })} />;
  if (result.state === "unknown") return <StatusNotice tone="info" title={t("finance.accrualCoverage.unknown")} />;
  const rows = result.rows.slice((page - 1) * pageSize, page * pageSize);

  return <div className="min-w-0 space-y-4" data-testid="accrual-register">
    <div className="flex flex-wrap items-start justify-between gap-2">
      <div>
        <p className="text-lg font-semibold tabular-nums">{formatMoney(result.total, currency, language)}</p>
        <p className="text-sm text-platforma-subtle">{t("finance.accrualCoverage.partial")}</p>
      </div>
      <Button variant="secondary" isLoading={download.isPending} disabled={register.isFetching || Boolean(download.error)}
        onClick={() => download.mutate(result.revision)}>{t("analyticsWorkspace.download")}</Button>
    </div>
    {download.error ? normalizeAppError(download.error).status === 409
      ? <StatusNotice tone="warning" title={t("finance.accrualRegister.changed")} action={refreshButton} />
      : <ErrorState error={download.error} action={refreshButton} /> : null}
    <ul className="divide-y divide-platforma-border border-t border-platforma-border">
      {rows.map(row => <li key={row.id} className="grid gap-2 py-3 sm:grid-cols-[minmax(0,1fr)_auto]">
        <div className="min-w-0">
          <p className="font-medium break-words">{t(`finance.accrualRegister.${row.kind}`)} <span className="text-platforma-subtle">#{row.id}</span></p>
          <dl className="mt-1 space-y-1 text-sm text-platforma-subtle">
            <div><dt className="inline">{t("finance.accrualRegister.posted")}</dt>{" "}<dd className="inline tabular-nums">{formatDateTime(row.occurred_at, row.business_timezone, true, language)}</dd></div>
            <div><dt className="inline">{t("finance.accrualRegister.rendered")}</dt>{" "}<dd className="inline tabular-nums">{formatDateTime(row.service_ended_at, row.business_timezone, true, language)}</dd></div>
          </dl>
          {row.branch && <p className="mt-1 text-sm break-words">{row.branch}</p>}
          {row.reverses_fact_id !== null && <p className="mt-1 text-sm text-platforma-subtle">{t("finance.accrualRegister.reverses", { id: row.reverses_fact_id })}</p>}
          {row.visit_id !== null && <Link className="platforma-focus-ring inline-flex min-h-11 items-center text-sm underline underline-offset-4"
            to={`/app/appointments/${row.visit_id}`}>{t("finance.accrualRegister.visit", { id: row.visit_id })}</Link>}
        </div>
        <p className="font-semibold tabular-nums sm:text-right">{formatMoney(row.amount, row.currency, language)}</p>
      </li>)}
    </ul>
    {result.rows.length > 10 && <CrmPagination compact shown={rows.length} total={result.rows.length} page={page}
      pageSize={pageSize} onPageChange={setPage} onPageSizeChange={setPageSize} previousLabel={t("pagination.previous")}
      nextLabel={t("pagination.next")} />}
  </div>;
}
