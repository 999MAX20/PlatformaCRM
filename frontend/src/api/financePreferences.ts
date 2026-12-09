import { apiClient } from "./client";
import type { Id } from "../types";

export type PayrollVisibility = { visible: boolean; revision: string | null };

const payrollVisibilityPath = "/api/analytics/finance-capabilities/payroll-visibility/";
export const payrollVisibilityKey = (business: Id) => ["payroll-visibility", business] as const;

export const financePreferencesApi = {
  payrollVisibility: async (business: Id, signal?: AbortSignal) =>
    (await apiClient.get<PayrollVisibility>(payrollVisibilityPath, { params: { business }, signal })).data,
  setPayrollVisibility: async (business: Id, data: PayrollVisibility) =>
    (await apiClient.patch<PayrollVisibility>(payrollVisibilityPath, { business, ...data })).data,
};
