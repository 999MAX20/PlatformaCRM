import { apiClient } from "./client";
import type { Id } from "../types";
import type { FinanceOverviewFilters } from "../types/analyticsWorkspace";

export const profitLossLines = ["charges", "reversals", "recognized_net", "discounts", "material_costs", "direct_costs",
  "gross_result", "operating_costs", "operating_result", "tax", "net_result"] as const;
export type ProfitLossLine = typeof profitLossLines[number];
export type ProfitLossFilters = FinanceOverviewFilters & { compare: boolean; compare_start?: string; compare_end?: string };
type ReportLine = { amount: string | null; count: number | null; unknown: number | null;
  state: "empty" | "partial" | "unknown" | "access_limited" | "too_many" };
export type ProfitLossPeriod = { start: string; end: string; lines: Record<ProfitLossLine, ReportLine> };
type ProfitLossReport = { current: ProfitLossPeriod; previous: ProfitLossPeriod | null; comparison_mode?: "custom"; branch: Id | null;
  currency: string; branches: { id: Id; name: string }[]; revision: string };
const url = "/api/analytics/reports/profit-loss/";

export const profitLossApi = {
  report: async (business: Id, filters: ProfitLossFilters, signal?: AbortSignal) =>
    (await apiClient.get<ProfitLossReport>(url, { params: { business, ...filters }, signal })).data,
  export: async (business: Id, filters: ProfitLossFilters, revision: string) =>
    (await apiClient.get<Blob>(url, { params: { business, ...filters, export_revision: revision }, responseType: "blob" })).data,
};
