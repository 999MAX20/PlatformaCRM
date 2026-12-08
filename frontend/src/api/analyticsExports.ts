import { apiClient } from "./client";
import type { Id } from "../types";
import type { AnalyticsExportJob, AnalyticsPeriod, BalanceFilters, BalanceRegister, CashflowFilters, FinanceOverviewFilters, MaterialCostFilters, ReconciliationFilters, ReconciliationIssueKind, WorkspaceReport } from "../types/analyticsWorkspace";

export function saveCsv(data: Blob, filename: string) {
  const url = URL.createObjectURL(data);
  const link = document.createElement("a");
  link.href = url;
  link.download = filename;
  document.body.appendChild(link);
  link.click();
  link.remove();
  setTimeout(() => URL.revokeObjectURL(url), 1000);
}

export const analyticsExports = {
  financeOverview: async (business: Id, filters: FinanceOverviewFilters, revision: string) => {
    const { data } = await apiClient.get<Blob>("/api/analytics/reports/finance-overview/", {
      params: { business, ...filters, export_revision: revision }, responseType: "blob",
    });
    saveCsv(data, `finance-overview-${filters.start}-${filters.end}.csv`);
  },
  materialCosts: async (business: Id, filters: MaterialCostFilters, revision: string) => {
    const { data } = await apiClient.get<Blob>("/api/analytics/reports/material-costs/", {
      params: { business, ...filters, export_revision: revision }, responseType: "blob",
    });
    saveCsv(data, `material-costs-${filters.start}-${filters.end}.csv`);
  },
  cashflow: async (business: Id, filters: CashflowFilters, revision: string, group?: string) => {
    const { data } = await apiClient.get<Blob>("/api/analytics/reports/cashflow/", {
      params: { business, ...filters, export_revision: revision, export_group: group }, responseType: "blob",
    });
    saveCsv(data, group ? `cashflow-${filters.group_by}-${group}.csv` : `cashflow-${filters.start}-${filters.end}.csv`);
  },
  balances: async (business: Id, register: BalanceRegister, filters: BalanceFilters, revision: string) => {
    const { data } = await apiClient.get<Blob>(`/api/analytics/reports/balances/${register}/`, {
      params: { business, ...filters, export_revision: revision }, responseType: "blob",
    });
    saveCsv(data, `${register}-${filters.as_of}.csv`);
  },
  history: async (params: { business: Id; page: number; page_size: number; kind?: string; status?: string }) => {
    const { data } = await apiClient.get<{ count: number; results: AnalyticsExportJob[] }>("/api/export-jobs/", { params });
    return data;
  },
  request: async (business: Id, period: AnalyticsPeriod, report: WorkspaceReport): Promise<AnalyticsExportJob | null> => {
    const response = await apiClient.get<Blob>("/api/analytics/reports/export/", {
      params: { business, ...period, report }, responseType: "blob",
    });
    if (response.status === 202) {
      const job: AnalyticsExportJob = JSON.parse(await response.data.text());
      if (!job.id || !["pending", "running", "succeeded", "failed"].includes(job.status)) throw new Error("Invalid export response");
      return job;
    }
    saveCsv(response.data, `${report}-${period.start}-${period.end}.csv`);
    return null;
  },
  accrualRegister: async (business: Id, period: AnalyticsPeriod, revision: string) => {
    const { data } = await apiClient.get<Blob>("/api/analytics/reports/accruals/", {
      params: { business, ...period, export_revision: revision }, responseType: "blob",
    });
    saveCsv(data, `accruals-${period.start}-${period.end}.csv`);
  },
  reconciliation: async (business: Id, filters: ReconciliationFilters, revision: string, issue?: ReconciliationIssueKind) => {
    const { data } = await apiClient.get<Blob>("/api/analytics/reports/reconciliation/", {
      params: { business, ...filters, export_revision: revision, issue }, responseType: "blob",
    });
    saveCsv(data, `reconciliation-${filters.start}-${filters.end}.csv`);
  },
  job: async (id: Id, business: Id) => {
    const { data } = await apiClient.get<AnalyticsExportJob>(`/api/export-jobs/${id}/`, { params: { business } });
    return data;
  },
  download: async (id: Id, business: Id) => {
    const { data } = await apiClient.get<Blob>(`/api/export-jobs/${id}/download/`, { params: { business }, responseType: "blob" });
    saveCsv(data, `analytics-${id}.csv`);
  },
};
