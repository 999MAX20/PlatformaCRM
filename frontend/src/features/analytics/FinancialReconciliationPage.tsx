import { FinanceScreen, Records, Segments } from "./finance/FinancePanels";
import { FinancePeriod, FinanceBranch, Figure } from "./finance/FinanceControls";
import { keepPreviousData, useMutation, useQuery } from "@tanstack/react-query";
import { useState } from "react";
import { Link, useSearchParams } from "react-router";

import { analyticsApi } from "../../api/analytics";
import { analyticsExports } from "../../api/analyticsExports";
import { normalizeAppError } from "../../api/appError";
import { CrmPagination } from "../../components/crm/CrmPagination";
import { Button } from "../../components/ui/Button";
import { isCalendarDate } from "../../components/ui/DateRangePicker";
import { Select } from "../../components/ui/Select";
import { EmptyState, ErrorState, LoadingState } from "../../components/ui/StateViews";
import { StatusNotice } from "../../components/ui/StatusNotice";
import { useActiveBusiness } from "../../hooks/useBusiness";
import { dateInTimeZone, formatDate, formatDateTime, formatMoney } from "../../lib/format";
import { useI18n } from "../../lib/i18n";
import type { Business, Id } from "../../types";
import { reconciliationSources, type ReconciliationFilters, type ReconciliationIssue,
  type ReconciliationIssueKind, type ReconciliationStatementResult } from "../../types/analyticsWorkspace";
import { useAuth } from "../auth/AuthProvider";
import { ReconciliationInputForm } from "./ReconciliationInputForm";
import { ReconciliationStatementForm } from "./ReconciliationStatementForm";

const issueKinds: ReconciliationIssueKind[] = ["missing", "conflict", "source_conflict"];
const reviewKinds: ReconciliationIssueKind[] = ["no_candidate", "review_required", "ambiguous_candidates"];
const paymentLinkStyle = "platforma-focus-ring inline-flex min-h-11 items-center text-sm underline underline-offset-4";

export default function FinancialReconciliationPage() {
  const { business, error, isLoading } = useActiveBusiness();
  const { user } = useAuth();
  if (isLoading) return <LoadingState scope="page" />;
  if (error) return <ErrorState error={error} />;
  if (!business || !user) return null;
  return <ReconciliationWorkspace key={`${business.id}:${user.id}`} business={business} userId={user.id} />;
}

function ReconciliationWorkspace({ business, userId }: { business: Business; userId: Id }) {
  const { t } = useI18n();
  const [params] = useSearchParams();
  const today = dateInTimeZone(new Date(), business.timezone);
  const [selection, setSelection] = useState<ReconciliationFilters>(() => {
    const end = params.get("end") || today;
    const start = params.get("start") || "";
    if (isCalendarDate(start) && isCalendarDate(end) && start <= end) {
      const id = Number(params.get("branch"));
      return { start, end, branch: Number.isSafeInteger(id) && id > 0 ? id : undefined };
    }
    const from = new Date(`${today}T12:00:00Z`);
    from.setUTCDate(from.getUTCDate() - 29);
    return { start: from.toISOString().slice(0, 10), end: today };
  });
  const [issueKind, setIssueKind] = useState<ReconciliationIssueKind | "">("");
  const [inputMode, setInputMode] = useState<"row" | "statement" | null>(null);
  const [statementResult, setStatementResult] = useState<ReconciliationStatementResult | null>(null);
  const report = useQuery({
    queryKey: ["financial-reconciliation", userId, business.id, selection],
    queryFn: ({ signal }) => analyticsApi.reconciliation(business.id, selection, signal),
    retry: false, gcTime: 0, staleTime: 0, refetchOnMount: "always", refetchOnWindowFocus: false, placeholderData: keepPreviousData,
  });
  const download = useMutation({
    mutationFn: (revision: string) => analyticsExports.reconciliation(business.id, selection, revision, issueKind || undefined),
  });

  if (report.error && ["permission", "authentication"].includes(normalizeAppError(report.error).category)) {
    return <ErrorState error={report.error} />;
  }
  const visible = report.isPlaceholderData || report.error ? undefined : report.data;
  const checked = visible?.state === "ready" ? visible.sections.reduce((sum, part) => sum + part.checked_count, 0) : 0;
  const matched = visible?.state === "ready" ? visible.sections.reduce((sum, part) => sum + part.matched_count, 0) : 0;
  const totals = visible?.state === "ready" ? { checked, matched, issues: visible.issue_count } : null;
  const rows = visible?.state === "ready" ? visible.rows.filter(row => !issueKind || row.issue === issueKind) : [];
  const normalized = selection.source === "normalized_input";
  const inputBranches = visible?.state === "ready" && visible.can_add_input ? visible.input_branches : undefined;
  const refreshAfterInput = () => {
    setInputMode(null);
    setIssueKind("");
    download.reset();
    void report.refetch();
  };
  const previousPage = `/app/analytics?${new URLSearchParams({ tab: "finance", start: selection.start, end: selection.end })}`;
  const busy = report.isFetching || download.isPending;
  function apply(next: ReconciliationFilters) {
    download.reset();
    setStatementResult(null);
    if (next.source !== selection.source) setIssueKind("");
    if (next.start === selection.start && next.end === selection.end && next.branch === selection.branch
        && next.source === selection.source) void report.refetch();
    else setSelection(next);
  }
  return <FinanceScreen title={t("financeReconciliation.title")} testId="finance-reconciliation" busy={report.isFetching}
    scope={{ start: selection.start, end: selection.end, branch: selection.branch?.toString() }} actions={<>
      <FinancePeriod value={{ start: selection.start, end: selection.end }} today={today} disabled={busy} allowFuture
        onApply={period => apply({ ...selection, ...period })} />
      <FinanceBranch value={selection.branch?.toString()} branches={report.data?.branches ?? []} disabled={busy}
        onApply={value => apply({ ...selection, branch: Number(value) || undefined })} />
      {visible?.state === "ready" && visible.rows.length > 0 && visible.issue_count === visible.rows.length &&
        <Button variant="secondary" isLoading={download.isPending} disabled={report.isFetching || Boolean(download.error)}
          onClick={() => download.mutate(visible.revision)}>{t("analyticsWorkspace.download")}</Button>}
    </>}>
    <div className="fin-tools justify-between">
      <Segments value={normalized ? "manual" : "crm"} label={t("financeReconciliation.sourceFilter")} disabled={busy}
        options={[{ value: "crm", label: t("fin.crmBooks") }, { value: "manual", label: t("fin.manualCheck") }]}
        onChange={value => apply({ ...selection, source: value === "manual" ? "normalized_input" : undefined })} />
      <div className="fin-tools">
          {normalized && inputBranches?.length ? <>
            <Button type="button" className="min-h-11" variant="secondary" disabled={selection.start > today}
              onClick={() => setInputMode("row")}>{t("financeReconciliation.addInput")}</Button>
            <Button type="button" className="min-h-11" variant="secondary"
              onClick={() => setInputMode("statement")}>{t("financeReconciliation.importStatement")}</Button>
          </> : null}
        <Button disabled={download.isPending} isLoading={report.isFetching} onClick={() => apply(selection)}>{t("financeReconciliation.run")}</Button>
      </div>
    </div>
    {normalized && statementResult && <StatusNotice tone="info" title={t("financeReconciliation.statementResult", {
      created: statementResult.created, count: statementResult.row_count,
    })} />}
    {report.isFetching && !visible && <LoadingState />}
    {report.error && <ErrorState error={report.error} onReadRetry={() => report.refetch()} />}
    {visible?.state === "too_many" && <StatusNotice tone="info" title={t("financeReconciliation.tooMany", { limit: visible.limit })} />}
    {visible?.state === "ready" && totals && <>
      <div className="fin-stats fin-totals">{(["checked", "matched", "issues"] as const).map(key =>
        <Figure key={key} title={t(`financeReconciliation.${key}`)} value={String(totals[key])} accent={key === "matched"} />)}
      </div>
        {visible.other_currency_count > 0 && <p className="text-sm text-platforma-subtle">
          {t("financeReconciliation.otherCurrency", { count: visible.other_currency_count })}
        </p>}
      <section className="fin-group">
        <div className="fin-bar">
            <h2 className="font-semibold">{t(normalized ? "financeReconciliation.reviewList" : "financeReconciliation.issueList")}</h2>
          <div className="fin-tools">
            {!normalized && <Select label={t("financeReconciliation.sourceFilter")} value={selection.source ?? ""} disabled={busy}
              options={[{ value: "", label: t("common.all") }, ...reconciliationSources.filter(value => value !== "normalized_input")
                .map(value => ({ value, label: t(`financeReconciliation.${value}`) }))]}
              onChange={event => apply({ ...selection, source: (event.target.value || undefined) as ReconciliationFilters["source"] })} />}
          <Select label={t("financeReconciliation.type")} value={issueKind} disabled={download.isPending}
            options={[{ value: "", label: t("common.all") }, ...(normalized ? reviewKinds : issueKinds).map(value => ({
              value, label: t(`financeReconciliation.${value}`),
            }))]} onChange={event => setIssueKind(event.target.value as ReconciliationIssueKind | "")} />
          </div>
        </div>
          {visible.issue_count > visible.rows.length && <StatusNotice tone="info" title={t("financeReconciliation.sample", {
            shown: visible.rows.length, total: visible.issue_count,
          })} />}
          {download.error && (normalizeAppError(download.error).status === 409
            ? <StatusNotice tone="warning" title={t("financeReconciliation.changed")} />
            : <ErrorState error={download.error} />)}
        {visible.issue_count === 0
        ? <EmptyState title={t(normalized ? "financeReconciliation.emptyInputs"
          : checked === 0 ? "financeReconciliation.empty" : "financeReconciliation.clear")} />
          : <IssueList key={`${visible.revision}:${issueKind}`} rows={rows} currency={visible.currency} timezone={visible.timezone} />}
      </section>
    </>}
    {inputMode === "row" && normalized && inputBranches?.length ? <ReconciliationInputForm businessId={business.id}
      branches={inputBranches} start={selection.start} end={selection.end} today={today}
      onClose={() => setInputMode(null)} onSaved={refreshAfterInput} /> : null}
    {inputMode === "statement" && normalized && inputBranches?.length ? <ReconciliationStatementForm businessId={business.id}
      branches={inputBranches} onClose={() => setInputMode(null)} onSaved={result => {
        setStatementResult(result);
        refreshAfterInput();
      }} /> : null}
    <div className="fin-info">
      <p className="text-sm text-platforma-subtle">{t(normalized ? "financeReconciliation.inputScope" : "financeReconciliation.scope")}</p>
    <Link className="platforma-focus-ring inline-flex min-h-11 items-center text-sm underline underline-offset-4" to={previousPage}>
      {t("analyticsWorkspace.finance")}
    </Link>
    </div>
  </FinanceScreen>;
}

function IssueList({ rows, currency, timezone }: { rows: ReconciliationIssue[]; currency: string; timezone: string }) {
  const { t, language } = useI18n();
  const [page, setPage] = useState(1);
  const [pageSize, setPageSize] = useState(20);
  const displayed = rows.slice((page - 1) * pageSize, page * pageSize);
  return <>
    {displayed.length === 0 && <p className="text-sm text-platforma-subtle">{t("financeReconciliation.emptyFilter")}</p>}
    {!!displayed.length && <Records label={t("financeReconciliation.title")} rows={displayed}
      rowKey={row => row.section + ":" + (row.source_id ?? row.fact_id)} columns={[
        { title: t("financeReconciliation.sourceFilter"), width: "33%", cell: row => <div>
          <p className="font-semibold">{row.reference ?? <>{t(`financeReconciliation.${row.section}`)} #{row.source_id ?? row.fact_id}</>}</p>
          {row.input_origin === "statement_csv" && <p className="text-sm text-platforma-subtle">{t("financeReconciliation.statementOrigin")}</p>}
          <p className="text-sm text-platforma-subtle">{row.branch ?? t("financeReconciliation.noBranch")} · {row.reference
            ? formatDate(row.occurred_at, "UTC", language) : formatDateTime(row.occurred_at, timezone, true, language)}
            {row.input_kind && <> · {t(row.input_kind === "receipt" ? "financeReconciliation.receipts" : "financeReconciliation.refunds")}</>}
          </p>
          {row.source_id !== null && row.fact_id !== null && <p className="text-sm text-platforma-subtle">
            {t("financeReconciliation.fact", { id: row.fact_id })}
          </p>}
        </div> },
        { title: t("financeReconciliation.type"), width: "25%", cell: row => <div>
          <span className="fin-tag warn">{t(`financeReconciliation.${row.issue}`)}</span>
          {row.payment_reference && <div className="flex flex-wrap gap-x-3">
            <Link className={paymentLinkStyle} to={`/app/payments?client=${row.payment_reference.client}&payment=${row.payment_reference.payment}`}>
              {t("financeReconciliation.openPayment", { id: row.payment_reference.payment })}
            </Link>
            {row.payment_reference.original !== null && <Link className={paymentLinkStyle}
              to={`/app/payments?client=${row.payment_reference.client}&payment=${row.payment_reference.original}`}>
              {t("financeReconciliation.openOriginal", { id: row.payment_reference.original })}
            </Link>}
          </div>}
          {row.candidate_count !== undefined && <div>
            <p className="text-sm text-platforma-subtle">{t("financeReconciliation.candidates", { count: row.candidate_count })}</p>
            <div className="flex flex-wrap gap-x-3">{row.candidate_payments?.map(payment => <Link key={payment}
              className={paymentLinkStyle} to={`/app/payments?payment=${payment}`}>
              {t("financeReconciliation.openPayment", { id: payment })}
            </Link>)}</div>
          </div>}
        </div> },
        ...(["expected", "recorded", "difference"] as const).map(key => ({
          title: t(`financeReconciliation.${key}`), numeric: true, cell: (row: ReconciliationIssue) => row[key] === null
            ? "—" : formatMoney(row[key], currency, language),
        })),
      ]} />}
    {rows.length > 10 && <CrmPagination compact shown={displayed.length} total={rows.length} page={page}
      pageSize={pageSize} onPageChange={setPage} onPageSizeChange={setPageSize} previousLabel={t("pagination.previous")}
      nextLabel={t("pagination.next")} />}
  </>;
}
