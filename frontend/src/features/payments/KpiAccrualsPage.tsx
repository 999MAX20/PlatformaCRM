import { FinanceScreen, Records } from "../analytics/finance/FinancePanels";
import { Figure } from "../analytics/finance/FinanceControls";
import { useInfiniteQuery, useQuery, useMutation } from "@tanstack/react-query";
import { useState } from "react";
import { Link, useSearchParams } from "react-router";

import { saveCsv } from "../../api/analyticsExports";
import { kpiRulesApi, type KpiAccrualFilters } from "../../api/kpiRules";
import { teamApi } from "../../api/team";
import { CrmPagination } from "../../components/crm/CrmPagination";
import { Button } from "../../components/ui/Button";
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
  const [params] = useSearchParams();
  const rule = positiveId(params.get("rule"));
  const version = positiveId(params.get("version"));
  if (isLoading) return <LoadingState scope="page" />;
  if (error) return <ErrorState error={error} />;
  if (!business || !user) return null;
  return <FinanceScreen title={t("fin.accruals")} actions={<>
    <VersionPicker business={business.id} user={user.id} rule={rule} version={version} />
    <Link className="fin-ctrl" to="/app/kpi/rules">{t("fin.rules")}</Link>
  </>}>
    {rule && version
      ? <AccrualWorkspace business={business} user={user.id} rule={rule} version={version}
          key={`${business.id}:${user.id}:${rule}:${version}`} />
      : <EmptyState title={t("kpiAccruals.chooseRule")} />}
  </FinanceScreen>;
}

function VersionPicker({ business, user, rule, version }: { business: Id; user: Id; rule?: number | null; version?: number | null }) {
  const { t } = useI18n();
  const [, setParams] = useSearchParams();
  const rules = useInfiniteQuery({
    queryKey: ["finance-accrual-rule-list", business, user],
    initialPageParam: undefined as number | undefined,
    queryFn: ({ pageParam, signal }) => kpiRulesApi.list(business, {}, pageParam, signal),
    getNextPageParam: page => page.next ?? undefined, gcTime: 0, retry: false,
  });
  const versions = useInfiniteQuery({
    queryKey: ["finance-accrual-versions", business, user, rule],
    initialPageParam: undefined as number | undefined, enabled: !!rule && rules.isSuccess,
    queryFn: ({ pageParam, signal }) => kpiRulesApi.versions(business, rule!, pageParam, signal),
    getNextPageParam: page => page.next ?? undefined, gcTime: 0, retry: false,
  });
  const choices = rules.data?.pages.flatMap(page => page.items) ?? [];
  const history = versions.data?.pages.flatMap(page => page.items) ?? [];
  const update = (id: number, revision: number) => setParams({ rule: String(id), version: String(revision) });
  return <>
    {rules.error ? <ErrorState inFlow error={rules.error} onReadRetry={() => rules.refetch()} /> : !!choices.length && <>
      <Select label={t("fin.rules")} value={rule ?? ""} options={[
        { value: "", label: t("kpiAccruals.chooseRule") },
        ...(rule && !choices.some(item => item.rule === rule) ? [{ value: rule, label: "№ " + rule }] : []),
        ...choices.map(item => ({ value: item.rule, label: item.name + " · № " + item.rule })),
      ]} onChange={event => {
        const row = choices.find(item => item.rule === Number(event.target.value));
        if (row) update(row.rule, row.version); else setParams({});
      }} />
      {rules.hasNextPage && <Button variant="ghost" isLoading={rules.isFetching} onClick={() => void rules.fetchNextPage()}>{t("pagination.next")}</Button>}
    </>}
    {versions.error ? <ErrorState inFlow error={versions.error} onReadRetry={() => versions.refetch()} /> : rule && history.length > 0 && <>
      <Select label={t("fin.version")} value={version ?? ""} options={Array.from(new Set([
        ...(version ? [version] : []), ...history.map(item => item.version),
      ])).map(value => ({ value, label: t("kpiRules.version", { number: value }) }))}
        onChange={event => update(rule, Number(event.target.value))} />
      {versions.hasNextPage && <Button variant="ghost" isLoading={versions.isFetching} onClick={() => void versions.fetchNextPage()}>{t("pagination.next")}</Button>}
    </>}
  </>;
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
    <section className="fin-group fin-pad fin-stack">
      {data && <div className="space-y-1">
        <h2 className="break-words font-semibold">{data.rule_name} · {t("kpiRules.version", { number: data.rule_version })}</h2>
        <p className="text-sm text-platforma-subtle">{t(`kpiPreview.${data.basis}`)} · {decimal(data.rate)} %</p>
      </div>}
      <form className="fin-form" onSubmit={event => {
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
    </section>
    {report.isPending && <LoadingState />}
    {report.error && <ErrorState error={report.error} onReadRetry={() => report.refetch()} />}
    {data?.state === "setup_required" && <StatusNotice tone="warning" title={t("kpiAccruals.setup")} />}
    {data?.state === "unavailable_scope" && <StatusNotice tone="warning" title={t("kpiRules.overlapUnavailable")} />}
    {data?.state === "too_many" && <StatusNotice tone="warning" title={t("kpiAccruals.limit", { limit: data.limit })} />}
    {data?.state === "ready" && <>
      <div className="fin-stats fin-totals">
        <Figure title={t("kpiAccruals.previewTotal")} value={money(data.preview_total)} accent />
        <Figure title={t("fin.facts")} value={String(data.confirmed_count)} />
        <Figure title={t("fin.checkRequired")} value={String(data.review_count)} />
      </div>
      <section className="fin-group">
        <div className="fin-bar"><h2>{t("fin.accrualRows")}</h2>
          <Button variant="secondary" disabled={report.isFetching} isLoading={download.isPending}
            onClick={() => download.mutate(data.revision)}>{t("financeCashflow.export")}</Button>
        </div>
      </section>
      <div className="fin-info">
        <p className="text-sm text-platforma-subtle">{t("kpiAccruals.coverage", {
          confirmed: data.confirmed_count, review: data.review_count, unassigned: data.unattributed_count,
        })}</p>
        {download.error && <ErrorState error={download.error} />}
      </div>
      {data.rows.length === 0 && <EmptyState title={t("kpiAccruals.empty")} />}
      {!!data.rows.length && <section className="fin-group"><Records label={t("fin.accrualRows")} rowKey={row => row.fact + ":" + row.member}
        rows={data.rows.slice((page - 1) * pageSize, page * pageSize)} columns={[
          { title: t("kpiPreview.performer"), cell: row => <strong>{row.name} · № {row.member}</strong> },
          { title: t("kpiPreview.fact"), cell: row => <div>
            <p className="text-sm">{t("kpiAccruals.fact", { id: row.fact })} · {formatDay(row.posting_date)} · {
              data.branches.find(branch => branch.id === row.branch)?.name ?? `№ ${row.branch}`}</p>
            {row.source_date !== row.posting_date && <p className="text-sm">{t("kpiAccruals.sourceDate")} {formatDay(row.source_date)}</p>}
          </div> },
          { title: t("fin.share"), cell: row =>
            <p className="text-sm text-platforma-subtle">{t("kpiAccruals.share", {
              basis: money(row.basis_amount), percent: decimal(row.share), version: row.attribution_version,
            })}</p>
          },
          { title: t("kpiPreview.rate"), numeric: true, cell: () => decimal(data.rate) + " %" },
          { title: t("kpiAccruals.previewTotal"), numeric: true, cell: row => money(row.preview_amount) },
        ]} />
      </section>}
      {data.rows.length > 10 && <CrmPagination compact shown={Math.min(pageSize, data.rows.length - (page - 1) * pageSize)}
        total={data.rows.length} page={page} pageSize={pageSize} onPageChange={setPage} onPageSizeChange={setPageSize}
        previousLabel={t("pagination.previous")} nextLabel={t("pagination.next")} />}
    </>}
  </>;
}
