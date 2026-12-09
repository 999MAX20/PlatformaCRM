import type { Id } from "../types";
import { apiClient } from "./client";

export const guaranteeModes = ["none", "add", "top_up"] as const;
type GuaranteeMode = typeof guaranteeModes[number];
export type PayrollExampleInputs = {
  fixed_basis: "gross" | "net";
  guarantee_mode: GuaranteeMode;
  fixed_earned: string | null;
  piece_earned: string | null;
  kpi_earned: string | null;
  supplements: string | null;
  reversals: string | null;
  guarantee_amount: string | null;
  deductions: string | null;
  employer_costs: string | null;
  confirmed_paid: string | null;
};
type PayrollExampleResult = Record<"gross" | "net" | "employer_total" | "confirmed_paid" | "remaining", string | null>;

export const calculatePayrollExample = async (business: Id, facts: PayrollExampleInputs) =>
  (await apiClient.post<PayrollExampleResult>("/api/payroll/example/", { business, ...facts })).data;
