import { keepPreviousData, useMutation, useQuery } from "@tanstack/react-query";
import { useEffect, useState } from "react";
import { Link, useSearchParams } from "react-router";

import { analyticsApi } from "../../api/analytics";
import { analyticsExports } from "../../api/analyticsExports";
import { normalizeAppError } from "../../api/appError";
import { CrmPagination } from "../../components/crm/CrmPagination";
import { ClientPicker } from "../../components/forms/ClientPicker";
import { usePageHeader } from "../../components/layout/PageHeaderContext";
import { Button } from "../../components/ui/Button";
import { Surface } from "../../components/ui/Card";
import { DateRangePicker, isCalendarDate } from "../../components/ui/DateRangePicker";
import { Select } from "../../components/ui/Select";
import { EmptyState, ErrorState, LoadingState } from "../../components/ui/StateViews";
import { StatusNotice } from "../../components/ui/StatusNotice";
import { useActiveBusiness } from "../../hooks/useBusiness";
import { dateInTimeZone, formatDate } from "../../lib/format";
import { useI18n } from "../../lib/i18n";
import type { Business, Id } from "../../types";
import type { MaterialCostFilters, MaterialCostStatus } from "../../types/analyticsWorkspace";
import { useAuth } from "../auth/AuthProvider";
import { exactFinanceAmounts } from "./financeAmounts";

const statuses: MaterialCostStatus[] = ["known", "partial", "unknown"];
const linkStyle = "platforma-focus-ring inline-flex min-h-11 items-center text-sm underline underline-offset-4";

function stockMovementHref(branch: Id, material: Id, movement: Id, receipt: Id | null) {
  const query = new URLSearchParams({
    view: "movement", branch: String(branch), material: String(material), movement: String(movement),
  });
  if (receipt !== null) query.set("receipt", String(receipt));
  return `/app/business/stock?${query}`;
}

export default function MaterialCostsPage() {
  const { user } = useAuth();
  const { business, error, isLoading } = useActiveBusiness();
  if (isLoading) return <LoadingState scope="page" />;
  if (error) return <ErrorState error={error} />;
  if (!business || !user) return null;
  return <MaterialCostsWorkspace business={business} userId={user.id} key={`${business.id}:${user.id}`} />;
}

function MaterialCostsWorkspace({ business, userId }: { business: Business; userId: Id }) {
  const { t, language } = useI18n();
  const { setPageHeader } = usePageHeader();
  const [params] = useSearchParams();
  const today = dateInTimeZone(new Date(), business.timezone);
  const [filters, setFilters] = useState<MaterialCostFilters>(() => {
    const start = params.get("start") || "";
    const end = params.get("end") || "";
    const visit = params.get("visit") || "";
    const branch = params.get("branch") || "";
    const scope = {
      visit: /^[1-9]\d{0,18}$/.test(visit) ? visit : undefined,
      branch: /^[1-9]\d{0,18}$/.test(branch) ? branch : undefined,
    };
    if (isCalendarDate(start) && isCalendarDate(end) && start >= "0002-01-01" && start <= end && end <= today) {
      return { start, end, ...scope };
    }
    const from = new Date(`${today}T12:00:00Z`);
    from.setUTCDate(from.getUTCDate() - 29);
    return { start: from.toISOString().slice(0, 10), end: today, ...scope };
  });
  const [draft, setDraft] = useState(filters);
  const [page, setPage] = useState(1);
  const [pageSize, setPageSize] = useState(20);
  const report = useQuery({
    queryKey: ["material-costs", business.id, userId, filters],
    queryFn: ({ signal }) => analyticsApi.materialCosts(business.id, filters, signal),
    retry: false, gcTime: 0, refetchOnWindowFocus: false, placeholderData: keepPreviousData,
  });
  const download = useMutation({
    mutationFn: (revision: string) => analyticsExports.materialCosts(business.id, filters, revision),
  });
  useEffect(() => {
    setPageHeader({ title: t("financeMaterialCosts.title") });
    return () => setPageHeader(null);
  }, [setPageHeader, t]);
  if (report.error && ["permission", "authentication"].includes(normalizeAppError(report.error).category)) {
    return <ErrorState error={report.error} />;
  }
  const valid = isCalendarDate(draft.start) && isCalendarDate(draft.end) &&
    draft.start >= "0002-01-01" && draft.start <= draft.end && draft.end <= today;
  const data = report.isPlaceholderData || report.error ? undefined : report.data;
  const catalog = { specialist: report.data?.specialists || [], service: report.data?.services || [],
    room: report.data?.rooms || [] };
  const { number, decimal: exact, money: cost } = exactFinanceAmounts(language);
  const rows = data?.state === "ready" ? data.rows.slice((page - 1) * pageSize, page * pageSize) : [];
  return <section className="min-w-0 space-y-4" data-testid="finance-material-costs">
    <h1 className="text-xl font-semibold lg:sr-only">{t("financeMaterialCosts.title")}</h1>
    <Link className={linkStyle} to="/app/analytics?tab=finance">{t("analyticsWorkspace.finance")}</Link>
    <Surface as="section" padding="md" className="space-y-3">
      <p className="text-sm text-platforma-subtle">{t("financeMaterialCosts.scope")}</p>
      <form className="grid items-end gap-3 md:grid-cols-2 xl:grid-cols-[minmax(0,1.2fr)_repeat(2,minmax(0,1fr))_auto]"
        onSubmit={event => {
          event.preventDefault();
          if (!valid) return;
          setPage(1);
          download.reset();
          if (draft.start === filters.start && draft.end === filters.end && draft.branch === filters.branch
            && draft.status === filters.status && draft.client === filters.client && draft.specialist === filters.specialist
            && draft.service === filters.service && draft.room === filters.room) void report.refetch();
          else setFilters(draft);
        }}>
        <DateRangePicker label={t("analyticsWorkspace.period")} today={today} max={today} allowClear={false}
          value={{ from: draft.start, to: draft.end }} onChange={({ from, to }) => setDraft({ ...draft, start: from, end: to })} />
        <Select label={t("financeReconciliation.branch")} value={draft.branch || ""}
          options={[{ value: "", label: t("branches.all") }, ...(report.data?.branches || []).map(branch => ({
            value: branch.id, label: branch.name,
          }))]} onChange={event => setDraft({ ...draft, branch: event.target.value || undefined })} />
        <Select label={t("financeMaterialCosts.status")} value={draft.status || ""}
          options={[{ value: "", label: t("common.all") }, ...statuses.map(value => ({
            value, label: t(`financeMaterialCosts.${value}`),
          }))]} onChange={event => setDraft({ ...draft, status: (event.target.value || undefined) as MaterialCostStatus | undefined })} />
        <Button type="submit" isLoading={report.isFetching} disabled={!valid || download.isPending}>{t("financeCashflow.show")}</Button>
        <details className="min-w-0 border-t border-platforma-border pt-2 md:col-span-2 xl:col-span-4">
          <summary className="platforma-focus-ring min-h-11 cursor-pointer py-3 text-sm">{t("financeMaterialCosts.visitFilters")}</summary>
          <div className="grid gap-3 md:grid-cols-2 xl:grid-cols-4">
            <ClientPicker label={t("common.client")} businessId={business.id} value={draft.client || ""}
              onChange={client => setDraft({ ...draft, client: client || undefined })} />
            {(["specialist", "service", "room"] as const).map(key =>
              <Select key={key} label={t(`financeMaterialCosts.${key}`)} value={draft[key] || ""}
                options={[{ value: "", label: t("common.all") }, ...catalog[key].map(option => ({
                  value: option.id, label: option.name,
                }))]} onChange={event => setDraft({ ...draft, [key]: event.target.value || undefined })} />)}
          </div>
          <p className="mt-2 text-sm text-platforma-subtle">{t("financeMaterialCosts.visitFiltersScope")}</p>
        </details>
      </form>
    </Surface>
    {report.isFetching && !data && <LoadingState />}
    {report.error && <ErrorState error={report.error} />}
    {data?.state === "too_many" && <StatusNotice tone="info" title={t("financeMaterialCosts.tooMany", { limit: data.limit })} />}
    {data?.state === "ready" && <Surface as="section" padding="md" className="space-y-4">
      <div className="flex flex-wrap items-center justify-between gap-3">
        <dl className="grid gap-3 sm:grid-cols-2 sm:gap-6">
          <div><dt className="text-sm text-platforma-subtle">{t("financeMaterialCosts.knownCost")}</dt>
            <dd className="break-words font-semibold tabular-nums">{cost(data.known_cost)}</dd></div>
          <div><dt className="text-sm text-platforma-subtle">{t("financeMaterialCosts.incomplete")}</dt>
            <dd className="font-semibold tabular-nums">{number.format(data.incomplete_visits)}</dd></div>
        </dl>
        {data.rows.length > 0 && <Button variant="secondary" isLoading={download.isPending}
          disabled={report.isFetching || normalizeAppError(download.error).status === 409}
          onClick={() => download.mutate(data.revision)}>{t("financeCashflow.export")}</Button>}
      </div>
      {download.error && (normalizeAppError(download.error).status === 409
        ? <StatusNotice tone="warning" title={t("financeBalances.changed")} />
        : <ErrorState error={download.error} />)}
      {data.rows.length === 0 ? <EmptyState title={t("financeMaterialCosts.empty")} /> :
        <ul className="divide-y divide-platforma-border border-t border-platforma-border">
          {rows.map(row => <li key={`${row.visit}:${row.branch}`} className="min-w-0 space-y-2 py-3">
            <div className="flex flex-wrap items-start justify-between gap-2">
              <div className="min-w-0 break-words">
                <h2 className="font-semibold">{t("financeMaterialCosts.visit", { id: row.visit })}</h2>
                <p className="text-sm text-platforma-subtle">{data.branches.find(branch => branch.id === row.branch)?.name}</p>
                <p className="text-sm">{t(`financeMaterialCosts.${row.status}`)}</p>
              </div>
              <dl className="space-y-1 text-sm">
                <div><dt className="text-platforma-subtle">{t("financeMaterialCosts.knownCost")}</dt>
                  <dd className="font-semibold tabular-nums">{cost(row.known_cost)}</dd></div>
                {"recognized_revenue" in row && <div>
                  <dt className="text-platforma-subtle">{t("financeMaterialCosts.recognizedRevenue")}</dt>
                  <dd className="font-semibold tabular-nums">{cost(row.recognized_revenue ?? null)}</dd>
                </div>}
              </dl>
            </div>
            <details>
              <summary className="platforma-focus-ring min-h-11 cursor-pointer py-3 text-sm">{t("financeMaterialCosts.movements")}</summary>
              <ul className="divide-y divide-platforma-border rounded-card bg-surface-muted px-3">
                {row.parts.map(part => <li key={`${part.movement}:${part.receipt}`}
                  className="min-w-0 space-y-1 break-words py-3 text-sm">
                  <p className="font-semibold">{part.material}{part.quantity && ` · ${exact(part.quantity)} ${t(`stock.unit.${part.unit}`)}`}</p>
                  <p className="text-platforma-subtle">{formatDate(part.date, "UTC", language)} ·{" "}
                    <Link className={linkStyle} to={stockMovementHref(row.branch, part.material_id, part.movement, part.receipt)}>
                      {t(part.kind === "return" ? "financeMaterialCosts.return" : "financeMaterialCosts.issue", { id: part.movement })}
                    </Link>
                    {part.source_movement && ` · ${t("stock.returnFrom", { id: part.source_movement })}`}
                  </p>
                  <p>{part.lot || t("financeMaterialCosts.untracked")}{part.receipt && <> ·{" "}
                    <Link className={linkStyle} to={stockMovementHref(row.branch, part.material_id, part.receipt, part.receipt)}>
                      {t("financeMaterialCosts.receipt", { id: part.receipt })}
                    </Link>
                  </>}</p>
                  <p className="tabular-nums">{part.cost !== null && part.quantity !== null && part.unit_cost !== null
                    ? `${exact(part.quantity)} × ${cost(part.unit_cost)} = ${cost(part.cost)}`
                    : t("financeMaterialCosts.unknown")}</p>
                </li>)}
              </ul>
              <Link className={linkStyle} to={`/app/appointments/${row.visit}`}>{t("financeMaterialCosts.openVisit")}</Link>
            </details>
          </li>)}
        </ul>}
      {data.rows.length > 10 && <CrmPagination compact shown={rows.length} total={data.rows.length} page={page}
        pageSize={pageSize} onPageChange={setPage} onPageSizeChange={setPageSize} previousLabel={t("pagination.previous")}
        nextLabel={t("pagination.next")} />}
    </Surface>}
  </section>;
}
