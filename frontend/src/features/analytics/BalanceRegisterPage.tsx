import { FileSpreadsheet, FileText } from "lucide-react";
import { keepPreviousData, useMutation, useQuery } from "@tanstack/react-query";
import { useState } from "react";
import { Link, useSearchParams } from "react-router";

import { analyticsApi } from "../../api/analytics";
import { analyticsExports } from "../../api/analyticsExports";
import { normalizeAppError } from "../../api/appError";
import { FinanceScreen, FiltersDialog, Records } from "./finance/FinancePanels";
import { ExportMenu, Figure, FinanceReadError } from "./finance/FinanceControls";
import { decimal, tiyn } from "./finance/financeModel";
import { CrmPagination } from "../../components/crm/CrmPagination";
import { ClientPicker } from "../../components/forms/ClientPicker";
import { paymentsApi } from "../../api/payments";
import { PaymentForm } from "../payments/PaymentForm";
import { Modal } from "../../components/ui/Modal";
import { Button } from "../../components/ui/Button";
import { DateRangePicker, isCalendarDate } from "../../components/ui/DateRangePicker";
import { Input } from "../../components/ui/Input";
import { Select } from "../../components/ui/Select";
import { EmptyState, ErrorState, LoadingState } from "../../components/ui/StateViews";
import { StatusNotice } from "../../components/ui/StatusNotice";
import { useActiveBusiness } from "../../hooks/useBusiness";
import { dateInTimeZone, formatDate, formatMoney } from "../../lib/format";
import { isManualDentalFinance } from "../../lib/financePilot";
import { useI18n } from "../../lib/i18n";
import { canPracticePayment, canViewFinanceAmounts, canViewVisitPlans, hasPermission } from "../../lib/permissions";
import type { Business, Id } from "../../types";
import {
  advanceBalanceStates, advancePeriodFields, receivableAgingStates,
  type AdvancePeriodAmounts, type BalanceFilters, type BalanceRegister, type CashflowExportFormat,
} from "../../types/analyticsWorkspace";
import { useAuth } from "../auth/AuthProvider";
import { ReceivableTermsDialog } from "../payments/ReceivableTermsDialog";
import { AdvancePlanFilterDialog } from "./AdvancePlanFilterDialog";
import { exactFinanceAmounts } from "./financeAmounts";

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
  const [params] = useSearchParams();
  const isDebt = register === "receivables";
  const pilot = isManualDentalFinance(business);
  const { user } = useAuth();
  const canRepay = pilot && isDebt && canPracticePayment(user, business.id)
    && canViewFinanceAmounts(user, business.id) && hasPermission(user, business.id, "appointments");
  const [repayment, setRepayment] = useState<{ visit: Id; client: Id; name: string; date: string }>();
  const today = dateInTimeZone(new Date(), business.timezone);
  const [filters, setFilters] = useState<BalanceFilters>(() => {
    const requested = params.get("as_of") || "";
    const requestedStart = params.get("start") || "";
    const branch = params.get("branch") || "";
    const asOf = isCalendarDate(requested) && requested >= "0002-01-01" && requested <= today ? requested : today;
    const start = !isDebt && isCalendarDate(requestedStart) && requestedStart >= "0002-01-01" && requestedStart <= asOf
      ? requestedStart : undefined;
    return { as_of: asOf, start, aging: isDebt && params.get("aging") === "overdue" ? "overdue" : undefined,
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
  if (result.error && ["permission", "authentication"].includes(normalizeAppError(result.error).category)) {
    return <ErrorState error={result.error} />;
  }
  const valid = isCalendarDate(draft.as_of) && draft.as_of >= "0002-01-01" && draft.as_of <= today &&
    (!draft.start || (isCalendarDate(draft.start) && draft.start >= "0002-01-01" && draft.start <= draft.as_of));
  const data = result.isPlaceholderData || result.error ? undefined : result.data;
  const ready = data?.state === "ready" ? data : undefined;
  const rows = ready?.rows.slice((page - 1) * pageSize, page * pageSize) ?? [];
  const money = (amount: string | null) => data?.currency === "KZT" ? exactFinanceAmounts(language).money(amount)
    : amount === null ? "—" : formatMoney(amount, data?.currency, language);
  const periodMoney = exactFinanceAmounts(language).money;
  const periodTotals = data?.state === "ready" ? data.period_totals : undefined;
  const showReportFormats = isDebt || Boolean(periodTotals);
  const canFilterAging = isDebt && result.data?.state === "ready" && result.data.terms_state === "ready";
  const balanceQuery = new URLSearchParams({ as_of: filters.as_of, ...(filters.branch ? { branch: filters.branch } : {}) });
  function apply(next: BalanceFilters) {
    download.reset();
    setPage(1);
    setDraft(next);
    if (JSON.stringify(next) === JSON.stringify(filters)) void result.refetch({ cancelRefetch: false });
    else setFilters(next);
  }
  const active = Boolean(filters.client || filters.plan || filters.aging || filters.balance_state || filters.doctor_id);
  const overdue = ready?.rows.filter(row => (row.days_overdue ?? 0) > 0) ?? [];
  const label = t(isDebt ? "fin.debtList" : "fin.advanceList");
  const clear = () => apply({ as_of: filters.as_of, start: filters.start, branch: filters.branch });
  const focusDate = filters.as_of;
  return <FinanceScreen title={t("financePilot.balances")} testId={`finance-${register}`} busy={result.isFetching}
    scope={{ start: filters.start || focusDate.slice(0, 7) + "-01", end: focusDate, branch: filters.branch }}
    actions={<>
      <form className="fin-tools items-end" onSubmit={event => {
        event.preventDefault();
        if (valid) apply({ ...filters, start: draft.start, as_of: draft.as_of, branch: draft.branch });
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
        <Button type="submit" variant="secondary" disabled={!valid || download.isPending} isLoading={result.isFetching}>{t("fin.apply")}</Button>
      </form>
      {ready && <ExportMenu busy={download.isPending || result.isFetching}
        items={(showReportFormats ? reportFormats : ["csv"] as const).map(format => ({
          key: format, icon: format === "pdf" ? FileText : FileSpreadsheet, label: t("financeCashflow.exportFormat", { format: format.toUpperCase() }),
          disabled: Boolean(download.error), onSelect: () => download.mutate({ revision: ready.revision, format }),
        }))} />}
    </>}>
    <nav className="fin-inner-tabs" aria-label={t("financePilot.balances")}>
      <Link className="fin-tab" aria-current={isDebt ? "page" : undefined} to={`/app/finance/receivables?${balanceQuery}`}>{t("financePilot.debts")}</Link>
      <Link className="fin-tab" aria-current={!isDebt ? "page" : undefined} to={`/app/finance/advances?${balanceQuery}`}>{t("financePilot.advances")}</Link>
    </nav>
    {ready && <div className="fin-stats fin-totals">
      {periodTotals ? advancePeriodFields.map(field => <Figure key={field} title={t(periodLabels[field])}
        value={periodMoney(periodTotals[field])} accent={field === "closing"} />) : <>
        <Figure title={t("financeBalances.total")} value={money(ready.total)} hint={formatDate(focusDate, "UTC", language)} accent />
        {isDebt && ready.terms_state === "ready" && <Figure title={t("fin.overdue")}
          value={ready.unknown_count || overdue.some(row => row.balance == null) ? "—" :
            money(decimal(overdue.reduce((total, row) => total + tiyn(row.balance!), 0n)))}
          onClick={() => apply({ ...filters, aging: filters.aging === "overdue" ? undefined : "overdue" })}
          active={filters.aging === "overdue"} />}
        <Figure title={t("fin.counts")} value={String(ready.rows.length)} hint={t("fin.scopeNote")} />
      </>}
    </div>}
    <section className="fin-group" data-testid="balance-register-results">
      <div className="fin-bar" data-testid="balance-register-toolbar">
        <h2>{label}</h2>
        <div className="fin-tools">
          {active && <Button variant="ghost" disabled={result.isFetching} onClick={clear}>{t("common.reset")}</Button>}
          <FiltersDialog applied={active} onOpen={() => setDraft(filters)} onReset={clear} busy={result.isFetching || download.isPending}
            disabled={!valid} onApply={() => apply(draft)}>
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
          </FiltersDialog>
        </div>
      </div>
      {result.isFetching && !data && <LoadingState />}
      {result.error && <FinanceReadError query={result} />}
      {data?.state === "too_many" && <StatusNotice tone="info" title={t("financeBalances.tooMany", { limit: data.limit })} />}
      {data?.state === "ready" && <>
        {isDebt && data.terms_state === "setup_required" && <StatusNotice tone="info" title={t("receivableTerms.setup")} />}
          {data.unknown_count > 0 && <p className="px-3 pb-3 text-sm text-platforma-subtle sm:px-4">
            {t(periodTotals ? "financeAdvancePeriod.unknownCount" : "financeBalances.unknownCount", { count: data.unknown_count })}
          </p>}
          {download.error && <div className="px-3 pb-3 sm:px-4">{normalizeAppError(download.error).status === 409
            ? <StatusNotice tone="warning" title={t("financeBalances.changed")} />
            : <ErrorState error={download.error} />}</div>}
        {data.rows.length === 0 ? <EmptyState title={t(periodTotals ? "financeAdvancePeriod.empty" : "financeBalances.empty")} /> :
          <Records rows={rows} label={label} rowKey={row => row.id} columns={[
            { title: t("common.client"), width: "24%", cell: row => <>
              <strong>{row.client_name}</strong>
              <small className="fin-caption-line">{data.branches.find(branch => branch.id === row.branch)?.name ?? t("financeReconciliation.noBranch")}</small>
              {canRepay && row.balance && tiyn(row.balance) > 0n && !row.issue &&
                <div><button type="button" className="fin-ctrl" disabled={result.isFetching} onClick={() =>
                  setRepayment({ visit: row.id, client: row.client, name: row.client_name, date: row.source_date })
                }>{t("financePilot.payDebt")}</button></div>}
              {pilot && <Link to={`/app/payments?client=${row.client}`}>{t("calendar.card.paymentHistory")}</Link>}
            </> },
            { title: t("fin.posted"), width: "17%", cell: row => <>
              {formatDate(row.posting_date, "UTC", language)}
              {row.source_date !== row.posting_date && <small className="fin-caption-line">{t("financePeriods.sourceDate")} {formatDate(row.source_date, "UTC", language)}</small>}
              <div>{isDebt ? <Link to={`/app/appointments/${row.id}`}>{t("financeBalances.visit", { id: row.id })}</Link>
                : <Link to={`/app/payments?client=${row.client}&payment=${row.id}`}>{t("financeBalances.receipt", { id: row.id })}</Link>}</div>
              {row.issue && <p className="text-platforma-warning">{row.pending_amount ? t("paymentReview.pending", { amount: money(row.pending_amount) }) : t(`financeBalances.${row.issue}`)}</p>}
            </> },
            ...(isDebt ? [{ title: t("receivableTerms.date"), width: "20%", cell: (row: typeof rows[number]) => <>
              {data.terms_state === "ready" && row.balance !== null && (row.due_date ? <>
                {formatDate(row.due_date, "UTC", language)}
                {row.days_overdue != null && <div><span className={row.days_overdue > 0 ? "fin-tag warn" : "fin-tag ok"}>
                  {row.days_overdue > 0 ? t("receivableTerms.overdue", { count: row.days_overdue }) : t("receivableTerms.onTime")}
                </span></div>}</> : t("receivableTerms.unknown"))}
              <button className="fin-ctrl" onClick={() => setTermsFact(row.source_fact)}>{t("receivableTerms.title")}</button>
            </> }] : []),
            ...(periodTotals ? advancePeriodFields.map(key => ({ title: t(periodLabels[key]), numeric: true,
              cell: (row: typeof rows[number]) => periodMoney(row[key] ?? null) })) :
              pointFields.map(key => ({ title: t(`financeBalances.${register}.${key}`), numeric: true,
                cell: (row: typeof rows[number]) => <span className={key === "balance" ? "fin-amount" : ""}>{money(row[key])}</span> }))),
          ]} />}
          {data.rows.length > 10 && <CrmPagination compact shown={rows.length} total={data.rows.length} page={page}
            pageSize={pageSize} onPageChange={setPage} onPageSizeChange={setPageSize}
            previousLabel={t("pagination.previous")} nextLabel={t("pagination.next")} />}
      </>}
    </section>
    <p className="fin-note">{t(isDebt ? "financeBalances.debtCoverage" : "financeBalances.advanceCoverage")}</p>
    {!isDebt && canPickPlan && choosingPlan && <AdvancePlanFilterDialog business={business.id} user={userId} client={draft.client}
      onClose={() => setChoosingPlan(false)} onSelect={plan => {
        setDraft(current => ({ ...current, plan }));
        setChoosingPlan(false);
      }} />}
    {canRepay && repayment && <VisitRepayment business={business} userId={userId} {...repayment}
      onClose={() => setRepayment(undefined)} />}
    {isDebt && termsFact !== undefined && <ReceivableTermsDialog business={business.id} user={userId}
      fact={termsFact} day={filters.as_of} onClose={() => setTermsFact(undefined)} onSaved={() => {
        download.reset();
        void result.refetch();
      }} key={`${termsFact}:${filters.as_of}`} />}
  </FinanceScreen>;
}

function VisitRepayment({ business, userId, visit, client, name, date, onClose }: {
  business: Business; userId: Id; visit: Id; client: Id; name: string; date: string; onClose: () => void;
}) {
  const { t, language } = useI18n();
  // A register can be historical. Only the current visit amount may be submitted.
  const debt = useQuery({
    queryKey: ["finance-repayment", business.id, userId, client, visit],
    queryFn: ({ signal }) => paymentsApi.visitDebt({ business: business.id, appointment: visit }, signal),
    retry: false, gcTime: 0, refetchOnMount: "always", refetchOnWindowFocus: false, refetchOnReconnect: false,
  });
  const remaining = debt.data?.remaining;
  if (debt.isSuccess && !debt.isFetching && remaining && tiyn(remaining) > 0n) {
    return <PaymentForm businessId={business.id} currency={business.currency} initialClient={{ id: client, label: name }}
      fixedAppointment={{ id: visit, label: `№ ${visit} · ${formatDate(date, "UTC", language)}` }}
      canLinkDeal={false} canLinkAppointment={false} initialAmount={remaining}
      debtRepayment={{ remaining, onRefresh: () => { void debt.refetch(); } }} onSaved={onClose} onClose={onClose} />;
  }
  return <Modal open title={t("financePilot.payDebt")} onClose={onClose} size="md">
    {debt.isFetching ? <LoadingState /> : debt.error ? <ErrorState inFlow error={debt.error} onReadRetry={() => debt.refetch()} />
      : <p role="status">{t(remaining == null ? "financePilot.debtUnknown" : "booking.noDebt")}</p>}
  </Modal>;
}
