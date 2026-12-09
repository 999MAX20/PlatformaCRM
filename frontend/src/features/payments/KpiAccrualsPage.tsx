import { useMutation, useQuery } from "@tanstack/react-query";
import { useEffect, useState } from "react";
import { Link, useSearchParams } from "react-router";

import { saveCsv } from "../../api/analyticsExports";
import { kpiRulesApi, type KpiAccrualFilters } from "../../api/kpiRules";
import { teamApi } from "../../api/team";
import { CrmPagination } from "../../components/crm/CrmPagination";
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
import { exactFinanceAmounts } from "../analytics/financeAmounts";
import { useAuth } from "../auth/AuthProvider";

function positiveId(value: string | null) {
  const number = Number(value);
  return value && /^[1-9]\d*$/.test(value) && Number.isSafeInteger(number) ? number : undefined;
}

export default function KpiAccrualsPage() {
  const { business, isLoading, error } = useActiveBusiness();
  const { user } = useAuth();
  const { t } = useI18n();
  const { setPageHeader } = usePageHeader();
  const [params] = useSearchParams();
  const rule = positiveId(params.get("rule"));
  const version = positiveId(params.get("version"));
  useEffect(() => {
    setPageHeader({ title: t("kpiAccruals.title") });
    return () => setPageHeader(null);
  }, [setPageHeader, t]);
  if (isLoading) return <LoadingState scope="page" />;
  if (error) return <ErrorState error={error} />;
  if (!business || !user) return null;
  return <section className="min-w-0 space-y-4">
    <h1 className="text-xl font-semibold lg:sr-only">{t("kpiAccruals.title")}</h1>
    <Link className="platforma-focus-ring inline-flex min-h-11 items-center text-sm underline underline-offset-4" to="/app/kpi/rules">
      {t("kpiRules.title")}
    </Link>
    {rule && version
      ? <AccrualWorkspace business={business} user={user.id} rule={rule} version={version}
          key={`${business.id}:${user.id}:${rule}:${version}`} />
      : <EmptyState title={t("kpiAccruals.chooseRule")} />}
  </section>;
}

function AccrualWorkspace({ business, user, rule, version }: { business: Business; user: Id; rule: Id; version: number }) {
  const { t, language } = useI18n();
  const { money, decimal } = exactFinanceAmounts(language);
  const today = dateInTimeZone(new Date(), business.timezone);
  const formatDay = (value: string) => formatDate(value, "UTC", language);
  const [applied, setApplied] = useState<KpiAccrualFilters>({ start: `${today.slice(0, 7)}-01`, end: today });
  const [draft, setDraft] = useState(applied);
  const [page, setPage] = useState(1);
  const [pageSize, setPageSize] = useState(20);
  const staff = useQuery({
    queryKey: ["kpi-accrual-staff", business.id, user],
    queryFn: () => teamApi.allMembers(business.id),
    retry: false, gcTime: 0,
  });
  const report = useQuery({
    queryKey: ["kpi-accrual-preview", business.id, user, rule, version, applied],
    queryFn: ({ signal }) => kpiRulesApi.accrualPreview(business.id, rule, version, applied, signal),
    retry: false, gcTime: 0,
  });
  const download = useMutation({
    mutationFn: async (revision: string) =>
      saveCsv(await kpiRulesApi.accrualCsv(business.id, rule, version, applied, revision), "kpi-reward-preview.csv"),
  });
  const data = report.error ? undefined : report.data;
  const valid = isCalendarDate(draft.start) && isCalendarDate(draft.end) &&
    draft.start >= "0002-01-01" && draft.start <= draft.end && draft.end <= today;
  return <>
    <Surface as="section" padding="md" className="space-y-3">
      {data && <div className="space-y-1">
        <h2 className="break-words font-semibold">{data.rule_name} · {t("kpiRules.version", { number: data.rule_version })}</h2>
        <p className="text-sm text-platforma-subtle">{t(`kpiPreview.${data.basis}`)} · {decimal(data.rate)} %</p>
      </div>}
      <form className="grid items-end gap-3 md:grid-cols-2 xl:grid-cols-[minmax(0,1.2fr)_minmax(0,1fr)_minmax(0,1fr)_auto]" onSubmit={event => {
        event.preventDefault();
        if (!valid) return;
        download.reset();
        setPage(1);
        if (draft.start === applied.start && draft.end === applied.end && draft.branch === applied.branch
          && draft.member === applied.member) void report.refetch();
        else setApplied(draft);
      }}>
        <DateRangePicker label={t("analyticsWorkspace.period")} today={today} max={today} allowClear={false}
          value={{ from: draft.start, to: draft.end }} onChange={({ from, to }) => setDraft({ ...draft, start: from, end: to })} />
        <Select label={t("branches.title")} value={draft.branch ?? ""}
          options={[{ value: "", label: t("branches.all") }, ...(data?.branches ?? []).map(branch => ({
            value: branch.id, label: branch.name,
          }))]} onChange={event => setDraft({ ...draft, branch: Number(event.target.value) || undefined })} />
        <Select label={t("kpiPreview.performer")} value={draft.member ?? ""}
          options={[{ value: "", label: t("kpiRules.allPerformers") }, ...(staff.data ?? []).map(member => ({
            value: member.id, label: member.user.full_name
              ? `${member.user.full_name} · № ${member.id}` : `№ ${member.id}`,
          }))]} disabled={staff.isPending || Boolean(staff.error) || download.isPending}
          onChange={event => setDraft({ ...draft, member: Number(event.target.value) || undefined })} />
        <Button type="submit" isLoading={report.isFetching} disabled={!valid || download.isPending}>{t("kpiAccruals.calculate")}</Button>
      </form>
      {staff.error && <ErrorState error={staff.error} onReadRetry={() => staff.refetch()} />}
    </Surface>
    {report.isPending && <LoadingState />}
    {report.error && <ErrorState error={report.error} onReadRetry={() => report.refetch()} />}
    {data?.state === "setup_required" && <StatusNotice tone="warning" title={t("kpiAccruals.setup")} />}
    {data?.state === "unavailable_scope" && <StatusNotice tone="warning" title={t("kpiRules.overlapUnavailable")} />}
    {data?.state === "too_many" && <StatusNotice tone="warning" title={t("kpiAccruals.limit", { limit: data.limit })} />}
    {data?.state === "ready" && <>
      <Surface as="section" padding="md" className="space-y-2">
        <div className="flex flex-wrap items-center justify-between gap-3">
          <div>
            <h2 className="text-sm font-semibold">{t("kpiAccruals.previewTotal")}</h2>
            <p className="text-xl font-semibold">{money(data.preview_total)}</p>
          </div>
          <Button variant="secondary" disabled={report.isFetching} isLoading={download.isPending}
            onClick={() => download.mutate(data.revision)}>{t("financeCashflow.export")}</Button>
        </div>
        <p className="text-sm text-platforma-subtle">{t("kpiAccruals.coverage", {
          confirmed: data.confirmed_count, review: data.review_count, unassigned: data.unattributed_count,
        })}</p>
        {download.error && <ErrorState error={download.error} />}
      </Surface>
      {data.rows.length === 0 && <EmptyState title={t("kpiAccruals.empty")} />}
      <ul className="space-y-2">
        {data.rows.slice((page - 1) * pageSize, page * pageSize).map(row => <li key={`${row.fact}:${row.member}`}>
          <Surface padding="md" className="space-y-2">
            <div className="flex flex-wrap items-center justify-between gap-2">
              <strong className="break-words">{row.name} · № {row.member}</strong>
              <span className="font-semibold">{money(row.preview_amount)}</span>
            </div>
            <p className="text-sm">{t("kpiAccruals.fact", { id: row.fact })} · {formatDay(row.posting_date)} · {
              data.branches.find(branch => branch.id === row.branch)?.name ?? `№ ${row.branch}`}</p>
            {row.source_date !== row.posting_date && <p className="text-sm">{t("kpiAccruals.sourceDate")} {formatDay(row.source_date)}</p>}
            <p className="text-sm text-platforma-subtle">{t("kpiAccruals.share", {
              basis: money(row.basis_amount), percent: decimal(row.share), version: row.attribution_version,
            })}</p>
          </Surface>
        </li>)}
      </ul>
      {data.rows.length > 10 && <CrmPagination compact shown={Math.min(pageSize, data.rows.length - (page - 1) * pageSize)}
        total={data.rows.length} page={page} pageSize={pageSize} onPageChange={setPage} onPageSizeChange={setPageSize}
        previousLabel={t("pagination.previous")} nextLabel={t("pagination.next")} />}
    </>}
  </>;
}
