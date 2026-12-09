import { apiClient } from "./client";
import type { Id } from "../types";
import type { AnalyticsPeriod } from "../types/analyticsWorkspace";

export const financeSourceOperations = ["pending", "health_failed", "sync_failed", "no_sync"] as const;
export type FinanceSourceFilters = AnalyticsPeriod & {
  provider?: string; status?: string; operation?: typeof financeSourceOperations[number];
};
export type FinanceSourceRow = {
  id: Id; name: string; provider: string; status: string;
  health_status: string | null; health_at: string | null;
  sync_status: string | null; sync_at: string | null; pending: boolean;
};
type FinanceSources = AnalyticsPeriod & {
  revision: string; selected_connector: Id | null; source_mode: "manual" | "external";
  accounting: { state: "manual" | "available" | "unavailable" | "stale"; reason: string | null; verified_at: string | null };
  providers: string[]; rows: FinanceSourceRow[];
};
const url = "/api/analytics/reports/finance-sources/";

export const financeSourcesApi = {
  report: async (business: Id, filters: FinanceSourceFilters, signal?: AbortSignal) =>
    (await apiClient.get<FinanceSources>(url, { params: { business, ...filters }, signal })).data,
  export: async (business: Id, filters: FinanceSourceFilters, revision: string) =>
    (await apiClient.get<Blob>(url, { params: { business, ...filters, export_revision: revision }, responseType: "blob" })).data,
};
