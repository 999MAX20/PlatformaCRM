import { keepPreviousData, useMutation, useQuery } from "@tanstack/react-query";
import { useEffect, useState } from "react";
import { Link, useSearchParams } from "react-router";

import { analyticsApi } from "../../api/analytics";
import { analyticsExports } from "../../api/analyticsExports";
import { normalizeAppError } from "../../api/appError";
import { CrmPagination } from "../../components/crm/CrmPagination";
import { usePageHeader } from "../../components/layout/PageHeaderContext";
import { Button } from "../../components/ui/Button";
import { Surface } from "../../components/ui/Card";
import { DateRangePicker, isCalendarDate } from "../../components/ui/DateRangePicker";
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
  const { setPageHeader } = usePageHeader();
  const [params] = useSearchParams();
  const today = dateInTimeZone(new Date(), business.timezone);
  const [selection, setSelection] = useState<ReconciliationFilters>(() => {
    const end = params.get("end") || today;
    const start = params.get("start") || "";
    if (isCalendarDate(start) && isCalendarDate(end) && start <= end) return { start, end };
    const from = new Date(`${today}T12:00:00Z`);
    from.setUTCDate(from.getUTCDate() - 29);
    return { start: from.toISOString().slice(0, 10), end: today };
  });
  const [draft, setDraft] = useState(selection);
  const [issueKind, setIssueKind] = useState<ReconciliationIssueKind | "">("");
  const [inputMode, setInputMode] = useState<"row" | "statement" | null>(null);
  const [statementResult, setStatementResult] = useState<ReconciliationStatementResult | null>(null);
  const report = useQuery({
    queryKey: ["financial-reconciliation", userId, business.id, selection],
    queryFn: ({ signal }) => analyticsApi.reconciliation(business.id, selection, signal),
    retry: false, gcTime: 0, refetchOnWindowFocus: false, placeholderData: keepPreviousData,
  });
  const download = useMutation({
    mutationFn: (revision: string) => analyticsExports.reconciliation(business.id, selection, revision, issueKind || undefined),
  });
  useEffect(() => {
    setPageHeader({ title: t("financeReconciliation.title") });
    return () => setPageHeader(null);
  }, [setPageHeader, t]);

  if (report.error && ["permission", "authentication"].includes(normalizeAppError(report.error).category)) {
    return <ErrorState error={report.error} />;
  }
  const valid = isCalendarDate(draft.start) && isCalendarDate(draft.end) && draft.start <= draft.end;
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
  return <section className="min-w-0 space-y-4" data-testid="finance-reconciliation">
    <h1 className="sr-only">{t("financeReconciliation.title")}</h1>
    <Link className="platforma-focus-ring inline-flex min-h-11 items-center text-sm underline underline-offset-4" to={previousPage}>
      {t("analyticsWorkspace.finance")}
    </Link>
    <Surface padding="md" as="section" className="space-y-4">
      <p className="text-sm text-platforma-subtle">{t(normalized ? "financeReconciliation.inputScope" : "financeReconciliation.scope")}</p>
      <form className="grid items-end gap-3 sm:grid-cols-2 xl:grid-cols-[minmax(0,1.2fr)_minmax(0,1fr)_minmax(0,1fr)_auto]"
        onSubmit={event => {
          event.preventDefault();
          if (!valid) return;
          download.reset();
          setStatementResult(null);
          if (draft.source !== selection.source) setIssueKind("");
          if (draft.start === selection.start && draft.end === selection.end && draft.branch === selection.branch
            && draft.source === selection.source) {
            void report.refetch();
          } else {
            setSelection(draft);
          }
        }}>
        <DateRangePicker label={t("analyticsWorkspace.period")} today={today} allowClear={false}
          value={{ from: draft.start, to: draft.end }}
          onChange={({ from, to }) => setDraft({ ...draft, start: from, end: to })} />
        <Select label={t("financeReconciliation.branch")} value={draft.branch ?? ""}
          options={[{ value: "", label: t("branches.all") }, ...(report.data?.branches ?? []).map(branch => ({
            value: branch.id, label: branch.name,
          }))]} onChange={event => setDraft({ ...draft, branch: event.target.value ? Number(event.target.value) : undefined })} />
        <Select label={t("financeReconciliation.sourceFilter")} value={draft.source ?? ""}
          options={[{ value: "", label: t("common.all") }, ...reconciliationSources.map(value => ({
            value, label: t(`financeReconciliation.${value}`),
          }))]} onChange={event => setDraft({ ...draft, source: (event.target.value || undefined) as ReconciliationFilters["source"] })} />
        <div className="flex flex-wrap gap-2">
          <Button type="submit" disabled={!valid || download.isPending} isLoading={report.isFetching}>{t("financeReconciliation.run")}</Button>
          {normalized && inputBranches?.length ? <>
            <Button type="button" className="min-h-11" variant="secondary" disabled={selection.start > today}
              onClick={() => setInputMode("row")}>{t("financeReconciliation.addInput")}</Button>
            <Button type="button" className="min-h-11" variant="secondary"
              onClick={() => setInputMode("statement")}>{t("financeReconciliation.importStatement")}</Button>
          </> : null}
        </div>
      </form>
      {!valid && <p role="status" className="text-sm text-platforma-subtle">{t("financeReconciliation.periodInvalid")}</p>}
    </Surface>
    {normalized && statementResult && <StatusNotice tone="info" title={t("financeReconciliation.statementResult", {
      created: statementResult.created, count: statementResult.row_count,
    })} />}
    {report.isFetching && !visible && <LoadingState />}
    {report.error && <ErrorState error={report.error} />}
    {visible?.state === "too_many" && <StatusNotice tone="info" title={t("financeReconciliation.tooMany", { limit: visible.limit })} />}
    {visible?.state === "ready" && totals && <>
      <Surface padding="md" as="section" className="space-y-3">
        <dl className="grid gap-3 sm:grid-cols-3">
          {(["checked", "matched", "issues"] as const).map(key => <div key={key}>
            <dt className="text-sm text-platforma-subtle">{t(`financeReconciliation.${key}`)}</dt>
            <dd className="text-xl font-semibold tabular-nums">{totals[key]}</dd>
          </div>)}
        </dl>
        {visible.other_currency_count > 0 && <p className="text-sm text-platforma-subtle">
          {t("financeReconciliation.otherCurrency", { count: visible.other_currency_count })}
        </p>}
      </Surface>
      {visible.issue_count === 0
        ? <EmptyState title={t(normalized ? "financeReconciliation.emptyInputs"
          : checked === 0 ? "financeReconciliation.empty" : "financeReconciliation.clear")} />
        : <Surface padding="md" as="section" className="space-y-3">
          <div className="flex flex-wrap items-center justify-between gap-2">
            <h2 className="font-semibold">{t(normalized ? "financeReconciliation.reviewList" : "financeReconciliation.issueList")}</h2>
            {rows.length > 0 && visible.issue_count === visible.rows.length && <Button variant="secondary" isLoading={download.isPending}
              disabled={report.isFetching || Boolean(download.error)}
              onClick={() => download.mutate(visible.revision)}>{t("analyticsWorkspace.download")}</Button>}
          </div>
          {visible.issue_count > visible.rows.length && <StatusNotice tone="info" title={t("financeReconciliation.sample", {
            shown: visible.rows.length, total: visible.issue_count,
          })} />}
          {download.error && (normalizeAppError(download.error).status === 409
            ? <StatusNotice tone="warning" title={t("financeReconciliation.changed")} />
            : <ErrorState error={download.error} />)}
          <Select label={t("financeReconciliation.type")} value={issueKind} disabled={download.isPending}
            options={[{ value: "", label: t("common.all") }, ...(normalized ? reviewKinds : issueKinds).map(value => ({
              value, label: t(`financeReconciliation.${value}`),
            }))]} onChange={event => setIssueKind(event.target.value as ReconciliationIssueKind | "")} />
          <IssueList key={`${visible.revision}:${issueKind}`} rows={rows} currency={visible.currency} timezone={visible.timezone} />
        </Surface>}
    </>}
    {inputMode === "row" && normalized && inputBranches?.length ? <ReconciliationInputForm businessId={business.id}
      branches={inputBranches} start={selection.start} end={selection.end} today={today}
      onClose={() => setInputMode(null)} onSaved={refreshAfterInput} /> : null}
    {inputMode === "statement" && normalized && inputBranches?.length ? <ReconciliationStatementForm businessId={business.id}
      branches={inputBranches} onClose={() => setInputMode(null)} onSaved={result => {
        setStatementResult(result);
        refreshAfterInput();
      }} /> : null}
  </section>;
}

function IssueList({ rows, currency, timezone }: { rows: ReconciliationIssue[]; currency: string; timezone: string }) {
  const { t, language } = useI18n();
  const [page, setPage] = useState(1);
  const [pageSize, setPageSize] = useState(20);
  const displayed = rows.slice((page - 1) * pageSize, page * pageSize);
  return <>
    {displayed.length === 0 && <p className="text-sm text-platforma-subtle">{t("financeReconciliation.emptyFilter")}</p>}
    <ul className="divide-y divide-platforma-border border-t border-platforma-border">
      {displayed.map(row => <li key={`${row.section}:${row.source_id ?? row.fact_id}`}
        className="grid min-w-0 gap-3 py-3 lg:grid-cols-[minmax(0,1fr)_minmax(0,1fr)]">
        <div className="min-w-0 break-words space-y-1">
          <p className="font-semibold">{row.reference ?? <>{t(`financeReconciliation.${row.section}`)} #{row.source_id ?? row.fact_id}</>}</p>
          <p className="text-sm text-platforma-subtle">{t(`financeReconciliation.${row.issue}`)}</p>
          {row.input_origin === "statement_csv" && <p className="text-sm text-platforma-subtle">{t("financeReconciliation.statementOrigin")}</p>}
          <p className="text-sm text-platforma-subtle">{row.branch ?? t("financeReconciliation.noBranch")} · {row.reference
            ? formatDate(row.occurred_at, "UTC", language) : formatDateTime(row.occurred_at, timezone, true, language)}
            {row.input_kind && <> · {t(row.input_kind === "receipt" ? "financeReconciliation.receipts" : "financeReconciliation.refunds")}</>}
          </p>
          {row.source_id !== null && row.fact_id !== null && <p className="text-sm text-platforma-subtle">
            {t("financeReconciliation.fact", { id: row.fact_id })}
          </p>}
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
        </div>
        <dl className="grid min-w-0 gap-2 text-sm sm:grid-cols-3">
          {(["expected", "recorded", "difference"] as const).map(key => <div key={key}>
            <dt className="text-platforma-subtle">{t(`financeReconciliation.${key}`)}</dt>
            <dd className="font-medium tabular-nums break-words">{row[key] === null ? "—" : formatMoney(row[key], currency, language)}</dd>
          </div>)}
        </dl>
      </li>)}
    </ul>
    {rows.length > 10 && <CrmPagination compact shown={displayed.length} total={rows.length} page={page}
      pageSize={pageSize} onPageChange={setPage} onPageSizeChange={setPageSize} previousLabel={t("pagination.previous")}
      nextLabel={t("pagination.next")} />}
  </>;
}
