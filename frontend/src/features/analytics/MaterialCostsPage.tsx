import { FinanceScreen, FinanceSearch, FiltersDialog, Records } from "./finance/FinancePanels";
import { FinanceBranch, FinancePeriod, Figure } from "./finance/FinanceControls";
import { Dialog } from "../../components/ui/Overlay";
import { keepPreviousData, useMutation, useQuery } from "@tanstack/react-query";
import { useState } from "react";
import { Link, useSearchParams } from "react-router";

import { analyticsApi } from "../../api/analytics";
import { analyticsExports } from "../../api/analyticsExports";
import { normalizeAppError } from "../../api/appError";
import { stockMovementHref } from "../../api/stock";
import { CrmPagination } from "../../components/crm/CrmPagination";
import { ClientPicker } from "../../components/forms/ClientPicker";
import { Button } from "../../components/ui/Button";
import { isCalendarDate } from "../../components/ui/DateRangePicker";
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
const linkStyle = "fin-ctrl";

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
  const [params] = useSearchParams();
  const today = dateInTimeZone(new Date(), business.timezone);
  const [filters, setFilters] = useState<MaterialCostFilters>(() => {
    const start = params.get("start") || "";
    const end = params.get("end") || "";
    const visit = params.get("visit") || "";
    const branch = params.get("branch") || "";
    const room = params.get("room") || "";
    const scope = {
      visit: /^[1-9]\d{0,18}$/.test(visit) ? visit : undefined,
      branch: /^[1-9]\d{0,18}$/.test(branch) ? branch : undefined,
      room: /^[1-9]\d{0,18}$/.test(room) ? room : undefined,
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
  const [search, setSearch] = useState("");
  const [opened, setOpened] = useState<number>();
  if (report.error && ["permission", "authentication"].includes(normalizeAppError(report.error).category)) {
    return <ErrorState error={report.error} />;
  }
  const data = report.isPlaceholderData || report.error ? undefined : report.data;
  const catalog = { specialist: report.data?.specialists || [], service: report.data?.services || [],
    room: report.data?.rooms || [] };
  const { number, decimal: exact, money: cost } = exactFinanceAmounts(language);
  const entries = data?.state === "ready" ? data.rows.filter(row => [row.visit, ...row.parts.map(part => part.material)]
    .join(" ").toLocaleLowerCase().includes(search.trim().toLocaleLowerCase())) : [];
  const rows = entries.slice((page - 1) * pageSize, page * pageSize);
  const selected = entries.find(row => row.visit === opened);
  const busy = report.isFetching || download.isPending;
  function apply(draft: MaterialCostFilters) {
    setDraft(draft);
          setPage(1);
          download.reset();
          if (draft.start === filters.start && draft.end === filters.end && draft.branch === filters.branch
            && draft.status === filters.status && draft.client === filters.client && draft.specialist === filters.specialist
            && draft.service === filters.service && draft.room === filters.room) void report.refetch();
          else setFilters(draft);
  }
  return <FinanceScreen title={t("financeMaterialCosts.title")} testId="finance-material-costs" scope={filters} busy={report.isFetching} actions={<>
    <FinancePeriod value={filters} today={today} disabled={busy} onApply={period => apply({ ...filters, ...period })} />
    <FinanceBranch value={filters.branch} branches={report.data?.branches ?? []} disabled={busy}
      onApply={branch => apply({ ...filters, branch })} />
        {data?.state === "ready" && data.rows.length > 0 && <Button variant="secondary" isLoading={download.isPending}
          disabled={report.isFetching || normalizeAppError(download.error).status === 409}
          onClick={() => download.mutate(data.revision)}>{t("financeCashflow.export")}</Button>}
  </>}>
    {data?.state === "ready" && <div className="fin-stats fin-totals">
      <Figure title={t("financeMaterialCosts.knownCost")} value={cost(data.known_cost)} />
      <Figure title={t("financeMaterialCosts.incomplete")} value={number.format(data.incomplete_visits)} />
      <Figure title={t("fin.counts")} value={number.format(data.rows.length)} />
    </div>}
    <section className="fin-group">
      <div className="fin-bar"><h2>{t("financeMaterialCosts.movements")}</h2>
        <div className="fin-tools">
          <FinanceSearch label={t("fin.materialSearch")} value={search} onChange={text => { setSearch(text); setPage(1); }} />
          <FiltersDialog busy={busy} onOpen={() => setDraft(filters)} onApply={() => apply(draft)}
            applied={!!(filters.status || filters.client || filters.specialist || filters.service || filters.room)}
            onReset={() => apply({ ...filters, status: undefined, client: undefined, specialist: undefined, service: undefined, room: undefined })}>
        <Select label={t("financeMaterialCosts.status")} value={draft.status || ""}
          options={[{ value: "", label: t("common.all") }, ...statuses.map(value => ({
            value, label: t(`financeMaterialCosts.${value}`),
          }))]} onChange={event => setDraft({ ...draft, status: (event.target.value || undefined) as MaterialCostStatus | undefined })} />
            <ClientPicker label={t("common.client")} businessId={business.id} value={draft.client || ""}
              onChange={client => setDraft({ ...draft, client: client || undefined })} />
            {(["specialist", "service", "room"] as const).map(key =>
              <Select key={key} label={t(`financeMaterialCosts.${key}`)} value={draft[key] || ""}
                options={[{ value: "", label: t("common.all") }, ...catalog[key].map(option => ({
                  value: option.id, label: option.name,
                }))]} onChange={event => setDraft({ ...draft, [key]: event.target.value || undefined })} />)}
          <p className="mt-2 text-sm text-platforma-subtle">{t("financeMaterialCosts.visitFiltersScope")}</p>
          </FiltersDialog>
        </div>
      </div>
    {report.isFetching && !data && <LoadingState />}
    {report.error && <ErrorState error={report.error} onReadRetry={() => report.refetch()} />}
    {data?.state === "too_many" && <StatusNotice tone="info" title={t("financeMaterialCosts.tooMany", { limit: data.limit })} />}
    {data?.state === "ready" && <>
      {download.error && (normalizeAppError(download.error).status === 409
        ? <StatusNotice tone="warning" title={t("financeBalances.changed")} />
        : <ErrorState error={download.error} />)}
      {!rows.length ? <EmptyState title={t(search.trim() ? "common.noResults" : "financeMaterialCosts.empty")} /> :
        <Records rows={rows} rowKey={row => row.visit + ":" + row.branch} label={t("financeMaterialCosts.movements")} columns={[
          { title: t("fin.visit"), cell: row => <div>
            <button className="fin-ctrl" onClick={() => setOpened(row.visit)}>{t("financeMaterialCosts.visit", { id: row.visit })}</button>
            <p className="fin-caption-line">{data.branches.find(b => b.id === row.branch)?.name}</p></div> },
          { title: t("fin.materials"), cell: row => <div>{row.parts.slice(0, 2).map(part => part.material).join(", ")}
            {row.parts.length > 2 && <span className="fin-tag">+{row.parts.length - 2}</span>}</div> },
          { title: t("financeMaterialCosts.status"), cell: row => <span className={"fin-tag " + (row.status === "known" ? "ok" : "warn")}>{t(`financeMaterialCosts.${row.status}`)}</span> },
          ...(entries.some(row => "recognized_revenue" in row) ? [{ title: t("financeMaterialCosts.recognizedRevenue"), numeric: true,
            cell: (row: typeof rows[number]) => cost(row.recognized_revenue ?? null) }] : []),
          { title: t("financeMaterialCosts.knownCost"), numeric: true, cell: row => cost(row.known_cost) },
        ]} />}
      <Dialog title={t("financeMaterialCosts.movements")} open={!!selected} onClose={() => setOpened(undefined)} fitVisualViewport backdropBlur={false} size="lg">
        {selected && <div className="fin-stack"><strong>{t("financeMaterialCosts.visit", { id: selected.visit })}</strong>
              <ul className="divide-y divide-platforma-border rounded-card bg-surface-muted px-3">
                {selected.parts.map(part => <li key={`${part.movement}:${part.receipt}`}
                  className="min-w-0 space-y-1 break-words py-3 text-sm">
                  <p className="font-semibold">{part.material}{part.quantity && ` · ${exact(part.quantity)} ${t(`stock.unit.${part.unit}`)}`}</p>
                  <p className="text-platforma-subtle">{formatDate(part.date, "UTC", language)} ·{" "}
                    <Link className={linkStyle} to={stockMovementHref(selected.branch, part.material_id, part.movement, part.receipt)}>
                      {t(part.kind === "return" ? "financeMaterialCosts.return" : "financeMaterialCosts.issue", { id: part.movement })}
                    </Link>
                    {part.source_movement && ` · ${t("stock.returnFrom", { id: part.source_movement })}`}
                  </p>
                  <p>{part.lot || t("financeMaterialCosts.untracked")}{part.receipt && <> ·{" "}
                    <Link className={linkStyle} to={stockMovementHref(selected.branch, part.material_id, part.receipt, part.receipt)}>
                      {t("financeMaterialCosts.receipt", { id: part.receipt })}
                    </Link>
                  </>}</p>
                  <p className="tabular-nums">{part.cost !== null && part.quantity !== null && part.unit_cost !== null
                    ? `${exact(part.quantity)} × ${cost(part.unit_cost)} = ${cost(part.cost)}`
                    : t("financeMaterialCosts.unknown")}</p>
                </li>)}
              </ul>
              <Link className={linkStyle} to={`/app/appointments/${selected.visit}`}>{t("financeMaterialCosts.openVisit")}</Link>
        </div>}
      </Dialog>
      {entries.length > 10 && <CrmPagination compact shown={rows.length} total={entries.length} page={page}
        pageSize={pageSize} onPageChange={setPage} onPageSizeChange={setPageSize} previousLabel={t("pagination.previous")}
        nextLabel={t("pagination.next")} />}
    </>}
    </section>
    <div className="fin-info"><p>{t("financeMaterialCosts.scope")}</p>
    <Link className={linkStyle} to="/app/analytics?tab=finance">{t("analyticsWorkspace.finance")}</Link>
    </div>
  </FinanceScreen>;
}
