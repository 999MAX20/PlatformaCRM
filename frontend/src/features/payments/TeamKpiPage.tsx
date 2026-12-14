import { FinanceScreen, FiltersDialog, Records } from "../analytics/finance/FinancePanels";
import { Figure, FinanceBranch, FinancePeriod } from "../analytics/finance/FinanceControls";
import { keepPreviousData, useMutation, useQuery } from "@tanstack/react-query";
import { useState } from "react";
import { Link } from "react-router";
import { saveCsv } from "../../api/analyticsExports";
import { normalizeAppError } from "../../api/appError";
import { teamKpiApi, type TeamKpiFilters } from "../../api/teamKpi";
import { CrmPagination } from "../../components/crm/CrmPagination";
import { Button } from "../../components/ui/Button";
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
  if (report.error && ["permission", "authentication"].includes(normalizeAppError(report.error).category)) {
    return <ErrorState error={report.error} />;
  }
  const data = report.error || report.isPlaceholderData ? undefined : report.data;
  const rows = data?.state === "ready" ? data.rows.slice((page - 1) * pageSize, page * pageSize) : [];
  const { money } = exactFinanceAmounts(language);
  const selectMember = (member?: Id, name = "") => {
    download.reset();
    setPage(1);
    setDraft(current => ({ ...current, member }));
    setFilters(current => ({ ...current, member }));
    setMemberName(name);
  };
  const busy = report.isFetching || download.isPending;
  function apply(next: TeamKpiFilters) {
    setPage(1); download.reset(); setDraft(next); setFilters(next);
  }
  return <FinanceScreen title={title} busy={report.isFetching}
    scope={{ start: filters.start, end: filters.end, branch: filters.branch?.toString() }} actions={<>
      <FinancePeriod value={filters} today={today} disabled={busy} onApply={period => apply({ ...filters, ...period })} />
      <FinanceBranch value={filters.branch?.toString()} branches={report.data?.branches ?? []} disabled={busy}
        onApply={branch => apply({ ...filters, branch: Number(branch) || undefined })} />
      {data?.state === "ready" && <Button variant="secondary" disabled={report.isFetching || normalizeAppError(download.error).status === 409}
          isLoading={download.isPending} onClick={() => download.mutate(data.revision)}>{t("financeCashflow.export")}</Button>}
    </>}>
    <div className="fin-tools justify-between">
      <Select label={t("kpiPreview.basis")} options={bases.map(value => ({ value, label: t(`kpiPreview.${value}`) }))}
        disabled={busy} value={filters.basis} onChange={event => apply({ ...filters, basis: event.target.value as TeamKpiFilters["basis"] })} />
      <div className="fin-tools">
        {data?.state === "ready" && <Link className="fin-ctrl" to="/app/kpi/rules">{t("fin.rules")}</Link>}
        <FiltersDialog busy={busy} onOpen={() => setDraft(filters)} applied={!!filters.role}
          onApply={() => apply(draft)} onReset={() => apply({ ...filters, role: undefined })}>
        <Select label={t("teamKpi.currentRole")} value={draft.role ?? ""} options={[
          { value: "", label: t("settings.company.allRoles") },
          ...(report.data?.roles ?? []).map(role => ({ value: role.code, label: role.name ?? t(`settings.role.${role.code}`) })),
        ]} onChange={event => setDraft({ ...draft, role: event.target.value || undefined })} />
        </FiltersDialog>
        {filters.role && <span className="fin-tag">{report.data?.roles?.find(role => role.code === filters.role)?.name ?? t(`settings.role.${filters.role}`)}</span>}
      </div>
    </div>
      {filters.member != null && <div className="flex flex-wrap items-center gap-2">
        <span className="break-words font-medium">{memberName}</span>
        <Button variant="secondary" disabled={download.isPending} onClick={() => selectMember()}>{t("common.clearSelection")}</Button>
      </div>}
    {report.isFetching && !data && <LoadingState />}
    {report.error && <ErrorState error={report.error} onReadRetry={() => report.refetch()} retrying={report.isFetching} />}
    {data?.state === "too_many" && <StatusNotice tone="info" title={t("financeCashflow.tooMany", { limit: data.limit })} />}
    {data?.state === "setup_required" && <StatusNotice tone="info" title={t("teamKpi.setup")} />}
    {data?.state === "ready" && <>
      <div className="fin-stats fin-totals">
        <Figure title={t("teamKpi.total")} value={money(data.basis_total)} />
        <Figure title={t("fin.facts")} value={String(data.confirmed_count)} />
        <Figure title={t("fin.checkRequired")} value={String(data.review_count)}
          hint={data.unattributed_count > 0 ? t("teamKpi.unattributed", { count: data.unattributed_count }) : undefined} />
      </div>
      <section className="fin-group">
        <div className="fin-bar"><h2>{t("fin.shares")}</h2></div>
      {download.error && (normalizeAppError(download.error).status === 409
        ? <StatusNotice tone="warning" title={t("financeBalances.changed")} /> : <ErrorState error={download.error} />)}
      {rows.length === 0 ? <EmptyState title={t("teamKpi.empty")} /> :
        <Records rows={rows} label={t("fin.shares")} rowKey={row => row.member} columns={[
          { title: t("kpiPreview.performer"), cell: row => <strong>{row.name} · №{row.member}</strong> },
          { title: t("fin.facts"), numeric: true, cell: row => row.confirmed_count },
          { title: t("fin.checkRequired"), numeric: true, cell: row => row.review_count },
          { title: t("kpiPreview.basis"), numeric: true, cell: row => money(row.basis_amount) },
          ...(filters.member == null ? [{ title: t("fin.actions"), cell: (row: typeof rows[number]) =>
            <button className="fin-ctrl" disabled={busy} onClick={() => selectMember(row.member, row.name)}>
              {t("teamKpi.onlyMember", { name: row.name })}</button> }] : []),
        ]} />}
      {data.rows.length > 10 && <CrmPagination compact shown={rows.length} total={data.rows.length} page={page}
        pageSize={pageSize} onPageChange={setPage} onPageSizeChange={setPageSize}
        previousLabel={t("pagination.previous")} nextLabel={t("pagination.next")} />}
      </section>
    </>}
    <div className="fin-info"><p>{t("teamKpi.scope")}</p>
    <Link to="/app/finance/kpi-preview" className="platforma-focus-ring inline-flex min-h-11 items-center text-sm underline underline-offset-4">
      {t("kpiPreview.title")}
    </Link>
    </div>
  </FinanceScreen>;
}
