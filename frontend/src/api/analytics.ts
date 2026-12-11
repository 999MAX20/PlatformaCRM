import { createCrudApi } from "./crud";
import { apiClient } from "./client";
import type { AnalyticsEvent, AnalyticsReportSummary, Id, OwnerDashboardMetrics, ReportWidget, ScheduledReport, TeamPerformanceMetrics } from "../types";
import type { CashflowShift, CashflowShiftCheck, CashflowShiftScope } from "../types/analyticsWorkspace";
import type { WorkspaceEntity, WorkspaceEntityKind } from "../types/analyticsWorkspace";
import type { AccrualRegister, AnalyticsPeriod, AnalyticsWorkspace, BalanceFilters, BalanceRegister, BalanceReport, CashflowFilters, CashflowReport, FinancialReconciliation, FinanceOverviewFilters, FinanceOverviewReport, MaterialCostFilters, MaterialCostReport, ReconciliationFilters, ReconciliationInputDraft, ReconciliationStatementResult, WorkspaceRecord, WorkspaceRecordFilter } from "../types/analyticsWorkspace";

export const analyticsApi = {
  financeOverview: async (business: Id, filters: FinanceOverviewFilters, signal?: AbortSignal) => {
    const { data } = await apiClient.get<FinanceOverviewReport>("/api/analytics/reports/finance-overview/", {
      params: { business, ...filters }, signal,
    });
    return data;
  },
  cashflow: async (business: Id, filters: CashflowFilters, signal?: AbortSignal) => {
    const { data } = await apiClient.get<CashflowReport>("/api/analytics/reports/cashflow/", {
      params: { business, ...filters }, signal,
    });
    return data;
  },
  cashflowShifts: async (business: Id, filters: CashflowShiftScope, signal?: AbortSignal) => {
    const { data } = await apiClient.get<{ shifts: CashflowShift[]; more: boolean }>(
      "/api/analytics/reports/cashflow/cash-shift-check/", { params: { business, ...filters }, signal },
    );
    return data;
  },
  cashflowShiftCheck: async (business: Id, filters: CashflowShiftScope, shift: number, signal?: AbortSignal) => {
    const { data } = await apiClient.get<CashflowShiftCheck>(
      "/api/analytics/reports/cashflow/cash-shift-check/", { params: { business, ...filters, shift }, signal },
    );
    return data;
  },
  materialCosts: async (business: Id, filters: MaterialCostFilters, signal?: AbortSignal) => {
    const { data } = await apiClient.get<MaterialCostReport>("/api/analytics/reports/material-costs/", {
      params: { business, ...filters }, signal,
    });
    return data;
  },
  balances: async (business: Id, register: BalanceRegister, filters: BalanceFilters, signal?: AbortSignal) => {
    const { data } = await apiClient.get<BalanceReport>(`/api/analytics/reports/balances/${register}/`, {
      params: { business, ...filters }, signal,
    });
    return data;
  },
  workspace: async (business: Id, period: Partial<AnalyticsPeriod>, options?: { signal?: AbortSignal; compare?: boolean }) => {
    const { data } = await apiClient.get<AnalyticsWorkspace>("/api/analytics/reports/summary/", {
      params: { business, view: "workspace", compare: options?.compare === false ? undefined : "previous", ...period },
      signal: options?.signal,
    });
    return data;
  },
  records: async (business: Id, period: AnalyticsPeriod, filters: WorkspaceRecordFilter, page: number, pageSize: number, signal?: AbortSignal) => {
    const { data } = await apiClient.get<{ count: number; results: WorkspaceRecord[] }>("/api/analytics/reports/records/", {
      params: { business, ...period, ...filters, page, page_size: pageSize }, signal,
    });
    return data;
  },
  crmEntities: async (business: Id, period: AnalyticsPeriod, kind: WorkspaceEntityKind, page: number, pageSize: number, signal?: AbortSignal) => {
    const { data } = await apiClient.get<{ count: number; results: WorkspaceEntity[] }>("/api/analytics/reports/crm-entities/", {
      params: { business, ...period, kind, page, page_size: pageSize }, signal,
    });
    return data;
  },
  accrualRegister: async (business: Id, period: AnalyticsPeriod, signal?: AbortSignal) => {
    const { data } = await apiClient.get<AccrualRegister>("/api/analytics/reports/accruals/", {
      params: { business, ...period }, signal,
    });
    return data;
  },
  reconciliation: async (business: Id, filters: ReconciliationFilters, signal?: AbortSignal) => {
    const { data } = await apiClient.get<FinancialReconciliation>("/api/analytics/reports/reconciliation/", {
      params: { business, ...filters }, signal,
    });
    return data;
  },
  addReconciliationInput: async (business: Id, input: ReconciliationInputDraft) => {
    const { data } = await apiClient.post<{ id: number }>("/api/analytics/reports/reconciliation/", input, { params: { business } });
    return data;
  },
  importReconciliationStatement: async (business: Id, branch: string, statement: File) => {
    const form = new FormData();
    form.append("branch_id", branch);
    form.append("statement", statement);
    const { data } = await apiClient.post<ReconciliationStatementResult>("/api/analytics/reports/reconciliation/", form, {
      params: { business }, headers: { "Content-Type": "multipart/form-data" },
    });
    return data;
  },
  ...createCrudApi<AnalyticsEvent>("/api/analytics-events/"),
  widgets: createCrudApi<ReportWidget>("/api/report-widgets/"),
  scheduledReports: createCrudApi<ScheduledReport>("/api/scheduled-reports/"),
  ownerDashboard: async (business?: Id) => {
    const { data } = await apiClient.get<OwnerDashboardMetrics>("/api/analytics/owner-dashboard/", {
      params: business ? { business } : undefined,
    });
    return data;
  },
  teamPerformance: async (business?: Id) => {
    const { data } = await apiClient.get<TeamPerformanceMetrics>("/api/team/performance/", {
      params: business ? { business } : undefined,
    });
    return data;
  },
  reportSummary: async (business?: Id) => {
    const { data } = await apiClient.get<AnalyticsReportSummary>("/api/analytics/reports/summary/", {
      params: business ? { business } : undefined,
    });
    return data;
  },
  exportReport: async ({ business, report }: { business?: Id; report: "source_roi" | "funnel_velocity" | "manager_performance" | "retention_ltv" }) => {
    const { data } = await apiClient.get<Blob>("/api/analytics/reports/export/", {
      params: business ? { business, report } : { report },
      responseType: "blob",
    });
    const url = window.URL.createObjectURL(data);
    const link = document.createElement("a");
    link.href = url;
    link.download = `${report}.csv`;
    link.click();
    window.URL.revokeObjectURL(url);
  },
};
