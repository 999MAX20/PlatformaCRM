import { keepPreviousData, useMutation, useQuery } from "@tanstack/react-query";
import { useEffect, useState } from "react";
import { ChevronLeft } from "lucide-react";
import { Link, useSearchParams } from "react-router";

import { analyticsApi } from "../../api/analytics";
import { analyticsExports } from "../../api/analyticsExports";
import { normalizeAppError } from "../../api/appError";
import { CrmListToolbar, CrmListWorkspace } from "../../components/crm/CrmListWorkspace";
import { CrmPagination } from "../../components/crm/CrmPagination";
import { ClientPicker } from "../../components/forms/ClientPicker";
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
import { isManualDentalFinance } from "../../lib/financePilot";
import { useI18n } from "../../lib/i18n";
import { canViewVisitPlans } from "../../lib/permissions";
import type { Business, Id } from "../../types";
import {
  advanceBalanceStates, advancePeriodFields, receivableAgingStates,
  type AdvancePeriodAmounts, type BalanceFilters, type BalanceRegister, type CashflowExportFormat,
} from "../../types/analyticsWorkspace";
import { useAuth } from "../auth/AuthProvider";
import { ReceivableTermsDialog } from "../payments/ReceivableTermsDialog";
import { AdvancePlanFilterDialog } from "./AdvancePlanFilterDialog";
import { exactFinanceAmounts } from "./financeAmounts";
import { FinancePilotTabs } from "./FinancePilotTabs";

const pointFields = ["principal", "applied", "reversed", "balance"] as const;
const reportFormats = ["csv", "xlsx", "pdf"] as const;
const periodLabels = {
  opening: "financeCashflow.opening", received: "financeBalances.advances.principal",
  allocated: "financeBalances.advances.applied", refunded: "financeBalances.advances.reversed",
  closing: "financeCashflow.closing",
} as const;

export default function BalanceRegisterPage({ register }: { register: BalanceRegister }) {
  const { user } = useAuth();
  const { business, error, isLoading } = useActiveBusiness();
  if (isLoading) return <LoadingState scope="page" />;
  if (error) return <ErrorState error={error} />;
  if (!business || !user) return null;
  return <BalanceWorkspace register={register} business={business} userId={user.id} canPickPlan={canViewVisitPlans(user, business.id)}
    key={`${register}:${business.id}:${user.id}`} />;
}

function BalanceWorkspace({ register, business, userId, canPickPlan }: {
  register: BalanceRegister; business: Business; userId: Id; canPickPlan: boolean;
}) {
  const { t, language } = useI18n();
  const { setPageHeader } = usePageHeader();
  const [params] = useSearchParams();
  const isDebt = register === "receivables";
  const pilot = isManualDentalFinance(business);
  const today = dateInTimeZone(new Date(), business.timezone);
  const [filters, setFilters] = useState<BalanceFilters>(() => {
    const requested = params.get("as_of") || "";
    const requestedStart = params.get("start") || "";
    const branch = params.get("branch") || "";
    const asOf = isCalendarDate(requested) && requested >= "0002-01-01" && requested <= today ? requested : today;
    const start = !isDebt && isCalendarDate(requestedStart) && requestedStart >= "0002-01-01" && requestedStart <= asOf
      ? requestedStart : undefined;
    return { as_of: asOf, start,
      branch: branch === "unassigned" || /^[1-9]\d{0,18}$/.test(branch) ? branch : undefined };
  });
  const [draft, setDraft] = useState(filters);
  const [page, setPage] = useState(1);
  const [pageSize, setPageSize] = useState(20);
  const [termsFact, setTermsFact] = useState<Id>();
  const [choosingPlan, setChoosingPlan] = useState(false);
  const result = useQuery({
    queryKey: ["finance-balance", register, userId, business.id, filters],
    queryFn: ({ signal }) => analyticsApi.balances(business.id, register, filters, signal),
    retry: false, gcTime: 0, refetchOnWindowFocus: false, placeholderData: keepPreviousData,
  });
  const download = useMutation({
    mutationFn: (options: { revision: string; format: CashflowExportFormat }) =>
      analyticsExports.balances(business.id, register, filters, { ...options, language }),
  });
  const title = t(`financeBalances.${register}`);
  useEffect(() => {
    setPageHeader({ title });
    return () => setPageHeader(null);
  }, [setPageHeader, title]);
  if (result.error && ["permission", "authentication"].includes(normalizeAppError(result.error).category)) {
    return <ErrorState error={result.error} />;
  }
  const valid = isCalendarDate(draft.as_of) && draft.as_of >= "0002-01-01" && draft.as_of <= today &&
    (!draft.start || (isCalendarDate(draft.start) && draft.start >= "0002-01-01" && draft.start <= draft.as_of));
  const data = result.isPlaceholderData || result.error ? undefined : result.data;
  const rows = data?.state === "ready" ? data.rows.slice((page - 1) * pageSize, page * pageSize) : [];
  const money = (amount: string | null) => amount === null ? "—" : formatMoney(amount, data?.currency, language);
  const periodMoney = exactFinanceAmounts(language).money;
  const periodTotals = data?.state === "ready" ? data.period_totals : undefined;
  const showReportFormats = isDebt || Boolean(periodTotals);
  const periodAmounts = (values: Partial<AdvancePeriodAmounts>) => <dl className="grid min-w-0 grid-cols-2 gap-2 text-sm sm:grid-cols-3 xl:grid-cols-5">
    {advancePeriodFields.map(key => <div key={key} className="min-w-0">
      <dt className="text-platforma-subtle break-words">{t(periodLabels[key])}</dt>
      <dd className="font-medium tabular-nums break-words">{periodMoney(values[key] ?? null)}</dd>
    </div>)}
  </dl>;
  const canFilterAging = isDebt && result.data?.state === "ready" && result.data.terms_state === "ready";
  const balanceQuery = new URLSearchParams({ as_of: filters.as_of, ...(filters.branch ? { branch: filters.branch } : {}) });
  return <CrmListWorkspace title={title} testId={`finance-${register}`} busy={result.isFetching} backLink={!pilot &&
    <Link className="platforma-focus-ring inline-flex min-h-11 shrink-0 items-center gap-1 text-sm font-medium text-brand-700 hover:underline lg:min-h-8"
      to="/app/analytics?tab=finance">
      <ChevronLeft size={16} aria-hidden="true" />{t("analyticsWorkspace.finance")}
    </Link>
  }>
    <FinancePilotTabs business={business} active="balances" branch={filters.branch} start={filters.start} end={filters.as_of} />
    {pilot && <nav aria-label={t("financePilot.balances")} className="flex flex-wrap items-center gap-2">
      <Link aria-current={isDebt ? "page" : undefined} className={`platforma-focus-ring rounded-control px-3 py-2 text-sm ${isDebt ? "bg-brand-50 font-semibold text-brand-700" : "underline"}`}
        to={`/app/finance/receivables?${balanceQuery}`}>{t("financePilot.debts")}</Link>
      <Link aria-current={!isDebt ? "page" : undefined} className={`platforma-focus-ring rounded-control px-3 py-2 text-sm ${!isDebt ? "bg-brand-50 font-semibold text-brand-700" : "underline"}`}
        to={`/app/finance/advances?${balanceQuery}`}>{t("financePilot.advances")}</Link>
    </nav>}
    <CrmListToolbar testId="balance-register-toolbar" onSubmit={event => {
          event.preventDefault();
          if (!valid) return;
          download.reset();
          setPage(1);
          if (draft.as_of === filters.as_of && draft.start === filters.start && draft.branch === filters.branch
            && draft.client === filters.client && draft.plan === filters.plan && draft.aging === filters.aging
            && draft.balance_state === filters.balance_state && draft.doctor_id === filters.doctor_id) void result.refetch();
          else setFilters(draft);
        }}>
        {draft.start ? <DateRangePicker label={t("analyticsWorkspace.period")} today={today} max={today} allowClear={false}
          value={{ from: draft.start, to: draft.as_of }} onChange={({ from, to }) => setDraft({ ...draft, start: from, as_of: to })} />
          : <Input label={t("financeBalances.asOf")} type="date" min="0002-01-01" max={today} required
            value={draft.as_of} onChange={event => setDraft({ ...draft, as_of: event.target.value })} />}
        {!isDebt && <Button type="button" variant="secondary" className="min-h-11"
          onClick={() => setDraft({ ...draft, start: draft.start ? undefined : `${(draft.as_of || today).slice(0, 7)}-01` })}>
          {t(draft.start ? "financeBalances.asOf" : "financeAdvancePeriod.switchOn")}
        </Button>}
        <Select portal label={t("financeReconciliation.branch")} value={draft.branch || ""}
          options={[{ value: "", label: t("branches.all") },
            ...(result.data?.branches || []).map(branch => ({ value: branch.id, label: branch.name })),
            { value: "unassigned", label: t("financeReconciliation.noBranch") },
          ]} onChange={event => setDraft({ ...draft, branch: event.target.value || undefined })} />
        <ClientPicker label={t("common.client")} businessId={business.id} value={draft.client ?? ""}
          placeholder={t("common.all")} showClientNumber
          onChange={client => setDraft({ ...draft, client: client || undefined, plan: undefined })} />
        {isDebt && Boolean(result.data?.doctors?.length) && <Select portal label={t("financeCashflow.doctor")} value={draft.doctor_id ?? ""}
          options={[{ value: "", label: t("common.all") }, ...(result.data?.doctors ?? []).map(item => ({
            value: item.id, label: `${item.name} · № ${item.id}`,
          }))]} onChange={event => setDraft({ ...draft, doctor_id: event.target.value || undefined })} />}
        {!isDebt && canPickPlan && <Button type="button" variant="secondary" className="min-h-11 justify-start text-start"
          onClick={() => setChoosingPlan(true)}>{draft.plan
            ? `${t("plans.plan")} № ${draft.plan}` : t("financeBalances.choosePlan")}</Button>}
        {canFilterAging && <Select portal label={t("receivableAging.label")} value={draft.aging ?? ""}
          options={[{ value: "", label: t("common.all") },
            ...receivableAgingStates.map(value => ({ value, label: t(`receivableAging.${value}`) }))]}
          onChange={event => setDraft({ ...draft, aging: (event.target.value || undefined) as BalanceFilters["aging"] })} />}
        {!isDebt && <Select portal label={t("financeBalances.balanceState")} value={draft.balance_state ?? ""}
          options={[{ value: "", label: t("common.all") },
            ...advanceBalanceStates.map(value => ({ value, label: t(`financeBalances.balanceStates.${value}`) }))]}
          onChange={event => setDraft({ ...draft, balance_state: (event.target.value || undefined) as BalanceFilters["balance_state"] })} />}
        <Button type="submit" className="min-h-11" isLoading={result.isFetching} disabled={!valid || download.isPending}>{t("financeBalances.show")}</Button>
    </CrmListToolbar>
    <p className="text-sm text-platforma-subtle">{t(isDebt ? "financeBalances.debtCoverage" : "financeBalances.advanceCoverage")}</p>
    {result.isFetching && !data && <LoadingState />}
    {result.error && <ErrorState error={result.error} />}
    {data?.state === "too_many" && <StatusNotice tone="info" title={t("financeBalances.tooMany", { limit: data.limit })} />}
    {data?.state === "ready" && <>
      {isDebt && data.terms_state === "setup_required" &&
        <StatusNotice tone="info" title={t("receivableTerms.setup")} />}
      {data.rows.length === 0 && !periodTotals ? <EmptyState title={t("financeBalances.empty")} /> :
        <Surface as="section" padding="none" data-testid="balance-register-results">
          <div className="flex flex-wrap items-center justify-between gap-2 px-3 py-3 sm:px-4">
            {periodTotals ? <div className="min-w-0 space-y-2">
              <h2 className="text-sm text-platforma-subtle">{t("financeAdvancePeriod.confirmed")}</h2>
              {data.start && <p className="text-xs text-platforma-subtle">
                {data.start !== data.as_of && <><time dateTime={data.start}>{formatDate(data.start, "UTC", language)}</time>{" – "}</>}
                <time dateTime={data.as_of}>{formatDate(data.as_of, "UTC", language)}</time>
              </p>}
              {periodAmounts(periodTotals)}
            </div> : <dl className="min-w-0"><dt className="text-sm text-platforma-subtle">
              {t("financeBalances.total")}
              <time dateTime={filters.as_of} className="block text-xs sm:ms-2 sm:inline">{formatDate(filters.as_of, "UTC", language)}</time>
            </dt>
              <dd className="text-xl font-semibold tabular-nums">{money(data.total)}</dd></dl>}
            <div className="flex flex-wrap gap-2">
              {(showReportFormats ? reportFormats : ["csv"] as const).map(format => <Button key={format} variant="secondary"
                className="min-h-11" isLoading={download.isPending && download.variables?.format === format}
                disabled={result.isFetching || download.isPending || Boolean(download.error)}
                onClick={() => download.mutate({ revision: data.revision, format })}>
                {showReportFormats ? t("financeCashflow.exportFormat", { format: format.toUpperCase() }) : t("analyticsWorkspace.download")}
              </Button>)}
            </div>
          </div>
          {data.unknown_count > 0 && <p className="px-3 pb-3 text-sm text-platforma-subtle sm:px-4">
            {t(periodTotals ? "financeAdvancePeriod.unknownCount" : "financeBalances.unknownCount", { count: data.unknown_count })}
          </p>}
          {download.error && <div className="px-3 pb-3 sm:px-4">{normalizeAppError(download.error).status === 409
            ? <StatusNotice tone="warning" title={t("financeBalances.changed")} />
            : <ErrorState error={download.error} />}</div>}
          {data.rows.length === 0 ? <EmptyState title={t("financeAdvancePeriod.empty")} /> :
          <ul className="divide-y divide-platforma-border border-t border-platforma-border">
            {rows.map(row => <li key={row.id} className="grid min-w-0 gap-3 px-3 py-3 sm:px-4 lg:grid-cols-[minmax(0,1fr)_minmax(0,2fr)]">
              <div className="min-w-0 space-y-1 break-words">
                <p className="font-semibold">{row.client_name}</p>
                {pilot && <Link className="platforma-focus-ring inline-flex min-h-11 items-center text-sm underline underline-offset-4"
                  to={`/app/payments?client=${row.client}`}>{t("calendar.card.paymentHistory")}</Link>}
                <p className="text-sm text-platforma-subtle">{data.branches.find(branch => branch.id === row.branch)?.name ??
                    t("financeReconciliation.noBranch")} · {formatDate(row.posting_date, "UTC", language)}</p>
                {row.source_date !== row.posting_date && <p className="text-sm text-platforma-subtle">
                  {t("financePeriods.sourceDate")} {formatDate(row.source_date, "UTC", language)}
                </p>}
                {isDebt && data.terms_state === "ready" && row.balance !== null && (
                  row.due_date ? <dl className="flex flex-wrap gap-x-3 gap-y-1 text-sm">
                    <div>
                      <dt className="text-platforma-subtle">{t("receivableTerms.date")}</dt>
                      <dd className="font-medium tabular-nums">{formatDate(row.due_date, "UTC", language)}</dd>
                    </div>
                    {row.days_overdue != null && <div className="self-end">
                      <dt className="sr-only">{t("receivableTerms.title")}</dt>
                      <dd className={row.days_overdue > 0 ? "text-platforma-warning" : "text-platforma-subtle"}>
                        {row.days_overdue > 0 ? t("receivableTerms.overdue", { count: row.days_overdue }) : t("receivableTerms.onTime")}
                      </dd>
                    </div>}
                  </dl> : <p className="text-sm text-platforma-subtle">{t("receivableTerms.unknown")}</p>
                )}
                {isDebt ? <div className="flex flex-wrap items-center gap-2">
                  <Link className="platforma-focus-ring inline-flex min-h-11 items-center text-sm underline underline-offset-4"
                    to={`/app/appointments/${row.id}`}>{t("financeBalances.visit", { id: row.id })}</Link>
                  <Button variant="secondary" onClick={() => setTermsFact(row.source_fact)}>{t("receivableTerms.title")}</Button>
                </div>
                  : <Link className="platforma-focus-ring inline-flex min-h-11 items-center text-sm underline underline-offset-4"
                    to={`/app/payments?client=${row.client}&payment=${row.id}`}>{t("financeBalances.receipt", { id: row.id })}</Link>}
                {row.issue && <p className="text-sm text-platforma-warning">{row.pending_amount
                  ? t("paymentReview.pending", { amount: money(row.pending_amount) })
                  : t(`financeBalances.${row.issue}`)}</p>}
              </div>
              {periodTotals ? periodAmounts(row) : <dl className="grid min-w-0 grid-cols-2 gap-2 text-sm md:grid-cols-4">
                {pointFields.map(key => <div key={key}>
                  <dt className="text-platforma-subtle break-words">{t(`financeBalances.${register}.${key}`)}</dt>
                  <dd className="font-medium tabular-nums break-words">{money(row[key])}</dd>
                </div>)}
              </dl>}
            </li>)}
          </ul>}
          {data.rows.length > 10 && <CrmPagination compact shown={rows.length} total={data.rows.length} page={page}
            pageSize={pageSize} onPageChange={setPage} onPageSizeChange={setPageSize}
            previousLabel={t("pagination.previous")} nextLabel={t("pagination.next")} />}
        </Surface>}
    </>}
    {!isDebt && canPickPlan && choosingPlan && <AdvancePlanFilterDialog business={business.id} user={userId} client={draft.client}
      onClose={() => setChoosingPlan(false)} onSelect={plan => {
        setDraft(current => ({ ...current, plan }));
        setChoosingPlan(false);
      }} />}
    {isDebt && termsFact !== undefined && <ReceivableTermsDialog business={business.id} user={userId}
      fact={termsFact} day={filters.as_of} onClose={() => setTermsFact(undefined)} onSaved={() => {
        download.reset();
        void result.refetch();
      }} key={`${termsFact}:${filters.as_of}`} />}
  </CrmListWorkspace>;
}
