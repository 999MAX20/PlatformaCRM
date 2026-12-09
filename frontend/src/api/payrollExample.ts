import type { Id } from "../types";
import { apiClient } from "./client";

export const guaranteeModes = ["none", "add", "top_up"] as const;
type GuaranteeMode = typeof guaranteeModes[number];
export type PayrollFixedBasis = "gross" | "net";
export type PayrollExampleInputs = {
  guarantee_mode: GuaranteeMode;
  piece_earned: string | null;
  kpi_earned: string | null;
  supplements: string | null;
  reversals: string | null;
  guarantee_amount: string | null;
  deductions: string | null;
  employer_costs: string | null;
  confirmed_paid: string | null;
} & (
  | { fixed_basis: PayrollFixedBasis; fixed_earned: string | null; terms?: never }
  | { terms: { member: Id; as_of: string }; fixed_basis?: never; fixed_earned?: never }
);
type PayrollExampleResult = Record<"gross" | "net" | "employer_total" | "confirmed_paid" | "remaining", string | null> & {
  as_of?: string;
  fixed_terms?: { revision: number; basis: PayrollFixedBasis; effective_on: string; amount: string } | null;
};

export const calculatePayrollExample = async (business: Id, facts: PayrollExampleInputs) =>
  (await apiClient.post<PayrollExampleResult>("/api/payroll/example/", { business, ...facts })).data;
