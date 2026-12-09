import { apiClient } from "./client";
import type { Id } from "../types";

export type PayrollVisibility = { visible: boolean; revision: string | null };
export type FinanceCapability = {
  key: "profile" | "payments" | "cash_shifts" | "periods" | "materials" | "kpi" | "sources" | "tax_rules";
  state: "available" | "setup_required" | "needs_review" | "unavailable";
  can_open: boolean;
};
export type FinanceCapabilities = {
  currency: string;
  timezone: string;
  capabilities: FinanceCapability[];
  payroll_visibility?: (PayrollVisibility & { can_change: boolean; can_open: boolean }) | null;
};

const payrollVisibilityPath = "/api/analytics/finance-capabilities/payroll-visibility/";
export const payrollVisibilityKey = (business: Id) => ["payroll-visibility", business] as const;

export const financePreferencesApi = {
  capabilities: async (business: Id, signal?: AbortSignal) =>
    (await apiClient.get<FinanceCapabilities>("/api/analytics/finance-capabilities/", { params: { business }, signal })).data,
  payrollVisibility: async (business: Id, signal?: AbortSignal) =>
    (await apiClient.get<PayrollVisibility>(payrollVisibilityPath, { params: { business }, signal })).data,
  setPayrollVisibility: async (business: Id, data: PayrollVisibility) =>
    (await apiClient.patch<PayrollVisibility>(payrollVisibilityPath, { business, ...data })).data,
};
