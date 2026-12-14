import { useMutation, useQuery } from "@tanstack/react-query";
import { FileSpreadsheet, FileText, History, Plus } from "lucide-react";
import { useState } from "react";
import { useSearchParams } from "react-router";

import { analyticsApi } from "../../api/analytics";
import { analyticsExports } from "../../api/analyticsExports";
import { normalizeAppError } from "../../api/appError";
import type { ActionMenuItem } from "../../components/ui/ActionMenu";
import { Button } from "../../components/ui/Button";
import { isCalendarDate } from "../../components/ui/DateRangePicker";
import { Dialog } from "../../components/ui/Overlay";
import { useSectionQueryFailure } from "../../components/ui/SectionReadFailure";
import { ErrorState, LoadingState } from "../../components/ui/StateViews";
import { StatusNotice } from "../../components/ui/StatusNotice";
import { useActiveBusiness } from "../../hooks/useBusiness";
import { dateInTimeZone } from "../../lib/format";
import { useI18n } from "../../lib/i18n";
import { canPracticePayment, hasPermission } from "../../lib/permissions";
import type { Business, Id } from "../../types";
import type { CashflowExportFormat, CashflowFilters, CashflowGroup } from "../../types/analyticsWorkspace";
import { useAuth } from "../auth/AuthProvider";
import { cashflowSearch, filterId, groups, methods, readCashflowSearch } from "./cashflowSearch";
import { ExportHistory } from "./ExportHistory";
import { PaymentForm } from "../payments/PaymentForm";
import { ExportMenu, FinanceBranch, FinanceBranchScope, FinancePeriod, FinanceReadError, ReportChanged } from "./finance/FinanceControls";
import { ReconciliationNotice } from "./finance/FinanceChecks";
import { financeReadOptions } from "./finance/financeModel";
import { FinanceWorkspace, useFinanceAccess } from "./finance/FinanceWorkspace";
import { FlowFilters } from "./finance/FlowFilters";
import { FlowLedger, FlowTotals, type Kind } from "./finance/FlowLedger";
import { useMovementLabels } from "./finance/MovementTable";
import { TodaySummary } from "./finance/TodaySummary";

const formats: CashflowExportFormat[] = ["csv", "xlsx", "pdf"];

function readSavedFilters(key: string): CashflowFilters | null {
  try {
    const value: unknown = JSON.parse(localStorage.getItem(key) || "null");
    if (!value || typeof value !== "object") return null;
    const { start, end, branch, method, group_by, doctor_id, registrar_id } = value as Record<string, unknown>;
    const group = groups.find(item => item === group_by);
    if (typeof start !== "string" || typeof end !== "string" || !isCalendarDate(start) ||
      !isCalendarDate(end) || start < "0002-01-01" || start > end || !group) return null;
    const filters = {
      start, end, group_by: group,
      branch: branch === "unassigned" ? branch : filterId(branch),
      method: methods.find(item => item === method),
      doctor_id: filterId(doctor_id), registrar_id: filterId(registrar_id),
    };
    if (filters.branch !== branch || filters.method !== method || filters.doctor_id !== doctor_id ||
      filters.registrar_id !== registrar_id) return null;
    return filters;
  } catch {
    return null;
  }
}

export default function CashflowPage() {
  const { user } = useAuth();
  const { business, error, isLoading } = useActiveBusiness();
  const [params] = useSearchParams();
  if (isLoading) return <LoadingState scope="page" />;
  if (error) return <ErrorState error={error} />;
  if (!business || !user) return null;
  const reportParams = new URLSearchParams(params);
  for (const key of ["view", "bucket", "kind", "order"]) reportParams.delete(key);
  return <FinanceBranchScope key={`${business.id}:${user.id}`}>
    <CashflowWorkspace business={business} userId={user.id} key={`${business.id}:${user.id}:${reportParams}`} />
  </FinanceBranchScope>;
}

function CashflowWorkspace({ business, userId }: { business: Business; userId: Id }) {
  const { t, language } = useI18n();
  const [params, setParams] = useSearchParams();
  const { user } = useAuth();
  const access = useFinanceAccess(business);
  const { pilot } = access;
  const { method } = useMovementLabels(access);
  const daily = pilot.reports && params.get("period") === "today";
  const title = t(daily ? "calendar.today" : "fin.flow");
  const [paymentOpen, setPaymentOpen] = useState(false);
  const [paymentSaved, setPaymentSaved] = useState(false);
  const today = dateInTimeZone(new Date(), business.timezone);
  const savedKey = `platforma.cashflow-filters.${business.id}.${userId}`;
  const [savedFilters, setSavedFilters] = useState(() => readSavedFilters(savedKey));
  const [saveStatus, setSaveStatus] = useState<"saved" | "saveFailed" | null>(null);
  const [filters] = useState<CashflowFilters>(() => {
    const requested = readCashflowSearch(params);
    const { start, end, branch } = requested;
    if (params.get("period") === "today") return { ...requested, start: today, end: today, branch, group_by: "day" };
    if (isCalendarDate(start) && isCalendarDate(end) && start >= "0002-01-01" && start <= end && end <= today) {
      return requested;
    }
    const from = new Date(`${today}T12:00:00Z`);
    from.setUTCDate(from.getUTCDate() - 29);
    return { start: from.toISOString().slice(0, 10), end: today, branch, group_by: "day" };
  });
  const [historyOpen, setHistoryOpen] = useState(false);
  const report = useQuery({
    queryKey: ["cashflow", business.id, userId, filters],
    queryFn: ({ signal }) => analyticsApi.cashflow(business.id, filters, signal),
    ...financeReadOptions,
  });
  const download = useMutation({
    mutationFn: (options: { revision: string; group?: string; format: CashflowExportFormat }) =>
      analyticsExports.cashflow(business.id, filters, { ...options, language }),
  });
  const backgroundExport = useMutation({
    mutationFn: () => analyticsExports.requestCashflow(business.id, filters),
    onSuccess: () => setHistoryOpen(true),
  });
  const failure = useSectionQueryFailure(report);
  if (failure) return failure;
  const data = report.isSuccess ? report.data : undefined;
  const busy = report.isFetching || download.isPending || backgroundExport.isPending;
  const saveFilters = () => {
    try {
      localStorage.setItem(savedKey, JSON.stringify(filters));
      setSavedFilters(filters);
      setSaveStatus("saved");
    } catch {
      setSaveStatus("saveFailed");
    }
  };
  const show = (next: CashflowFilters) => {
    // Replace the report entry before opening any source. Back remounts this workspace from its URL.
    const search = cashflowSearch(params, next);
    search.delete("bucket");
    if (daily) {
      search.set("period", "today");
      for (const key of ["start", "end"]) {
        const fromReport = params.get(key);
        if (fromReport) search.set(key, fromReport);
        else search.delete(key);
      }
    }
    if (search.toString() !== params.toString()) {
      setParams(search, { replace: true, preventScrollReset: true });
      return;
    }
    setSaveStatus(null);
    download.reset();
    backgroundExport.reset();
    void report.refetch({ cancelRefetch: false });
  };
  const start = params.get("start") ?? "";
  const end = params.get("end") ?? "";
  const todayRange = daily && isCalendarDate(start) && isCalendarDate(end) && start <= end && end <= today
    ? { start, end, branch: filters.branch } : undefined;
  const change = (view: { kind?: Kind; bucket?: string; grouped?: boolean; oldest?: boolean }, by?: CashflowGroup) => {
    const next = new URLSearchParams(params);
    if (by) {
      next.set("group_by", by);
      next.set("start", filters.start);
      next.set("end", filters.end);
    }
    const update = (key: string, value: string) => value ? next.set(key, value) : next.delete(key);
    if (view.kind !== undefined) update("kind", view.kind);
    if (view.bucket !== undefined) update("bucket", view.bucket);
    if (view.grouped !== undefined) update("view", view.grouped ? "groups" : "");
    if (view.oldest !== undefined) update("order", view.oldest ? "asc" : "");
    setParams(next, { replace: true, preventScrollReset: true });
  };
  const kind = (["receipt", "refund", "expense", "outflow"] as const).find(item => item === params.get("kind")) ?? "";
  const group = !daily && data?.state === "ready" ? data.groups.find(item => item.date === params.get("bucket")) : undefined;
  const changed = download.error && normalizeAppError(download.error).status === 409;
  const exportItems: ActionMenuItem[] = [];
  function addFormats(revision: string, bucket?: string) {
    for (const format of formats) exportItems.push({
      key: (bucket ? "group-" : "") + format, icon: format === "pdf" ? FileText : FileSpreadsheet,
      label: format === "csv" ? t(bucket ? "financeCashflow.exportGroup" : "financeCashflow.export")
        : t(bucket ? "financeCashflow.exportGroupFormat" : "financeCashflow.exportFormat", { format: format.toUpperCase() }),
      disabled: Boolean(changed), onSelect: () => download.mutate({ revision, group: bucket, format }),
    });
  }
  if (group) addFormats(group.revision, group.date);
  if (data?.state === "ready") addFormats(data.revision);
  if (!daily) exportItems.push({ key: "history", icon: History, onSelect: () => setHistoryOpen(true),
    label: t("exportHistory.title"), separatorBefore: true });
  const exportMenu = <ExportMenu busy={busy} items={exportItems} />;
  const filter = { filters, data, methods, method, busy, daily, today, apply: show, saved: savedFilters };
  const paymentAllowed = daily && canPracticePayment(user, business.id);
  const todayDate = new Date(today + "T12:00:00Z");
  const subtitle = !daily ? undefined : language === "kk"
    ? `${todayDate.getUTCDate()} ${t(`calendar.month.${todayDate.getUTCMonth() + 1}`)} ${todayDate.getUTCFullYear()}`
    : new Intl.DateTimeFormat(language, { dateStyle: "full", timeZone: "UTC" }).format(todayDate);

  return <FinanceWorkspace scope={filters} todayRange={todayRange}
    title={title} subtitle={subtitle} tools={<>
      {!daily && <FinancePeriod value={filters} today={today} disabled={busy} onApply={period => show({ ...filters, ...period })} />}
      <FinanceBranch loading={report.isPending} branches={data?.branches ?? []} value={filters.branch} disabled={busy} unassigned
        onApply={branch => show({ ...filters, branch })} />
      {!daily && exportMenu}
      {paymentAllowed && <Button className="fin-accept" onClick={() => { setPaymentSaved(false); setPaymentOpen(true); }}><Plus size={17} aria-hidden />{t("financePilot.accept")}</Button>}
    </>}>
    {paymentOpen && paymentAllowed && <PaymentForm businessId={business.id} currency={business.currency}
      canLinkDeal={false} canLinkAppointment={hasPermission(user, business.id, "appointments")}
      onClose={() => setPaymentOpen(false)} onSaved={() => { setPaymentOpen(false); setPaymentSaved(true); }} />}
    {paymentSaved && <p role="status" className="text-sm text-platforma-success">{t("payments.saved")}</p>}
    <Dialog title={t("exportHistory.title")} open={historyOpen} onClose={() => setHistoryOpen(false)} size="lg" backdropBlur={false}>
      {historyOpen && <ExportHistory business={business} userId={userId} />}
    </Dialog>
    {report.isFetching && !data && <LoadingState />}
    {report.error && <FinanceReadError query={report} />}
    {backgroundExport.error && <ErrorState error={backgroundExport.error} />}
    {download.error && (changed ? <ReportChanged busy={busy} refresh={async () => {
      const updated = await report.refetch({ cancelRefetch: false });
      if (updated.isSuccess) download.reset();
    }} />
      : <ErrorState error={download.error} />)}
    {data?.state === "too_many" && <>
      <FlowFilters {...filter} />
      <StatusNotice tone="info" title={t("financeCashflow.tooMany", { limit: data.limit })}
        action={<Button variant="secondary" isLoading={backgroundExport.isPending} disabled={report.isFetching}
          onClick={() => backgroundExport.mutate()}>{t("financeCashflow.exportBackground")}</Button>} />
    </>}
    {data?.state === "ready" && <>
      {data.rows.length === 0 && (filters.branch || filters.method || filters.doctor_id || filters.registrar_id) &&
        <StatusNotice tone="info" title={t("financeCashflow.emptySelection")} action={
          <Button variant="secondary" disabled={busy} onClick={() =>
            show({ start: filters.start, end: filters.end, group_by: filters.group_by })}>
            {t("financeCashflow.resetFilters")}
          </Button>} />}
      <FlowTotals totals={data.totals} kind={kind} onSelect={value => {
        change({ kind: value, grouped: false, bucket: "" });
        document.getElementById("fin-operations")?.scrollIntoView({ block: "nearest" });
      }} />
      {daily ? <TodaySummary business={business} user={userId} data={data} access={access} filter={filter} />
        : !filters.method && !filters.doctor_id && !filters.registrar_id && filters.branch !== "unassigned" &&
          <ReconciliationNotice business={business.id} user={userId} scope={filters} />}
      {saveStatus && <p className="fin-caption" role="status">{t(`financeCashflow.${saveStatus}`)}</p>}
      <FlowLedger key={`${kind}:${group?.date ?? ""}`} business={business} user={userId} data={data} access={access} kind={kind} filter={filter}
        group={group} groups={groups} exportMenu={exportMenu} change={change} save={saveFilters}
        saved={saveStatus === "saved"} />
      {!daily && <div className="fin-caption fin-report-note">
        <p>{t("fin.scope")}</p>
        <p>{t("financeCashflow.opening")} — · {t("financeCashflow.closing")} —. {t("financeCashflow.unknown")}</p>
      </div>}
    </>}
  </FinanceWorkspace>;
}
