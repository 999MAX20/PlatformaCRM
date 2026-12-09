import type { Id } from "../types";
import { apiClient } from "./client";

export type FixedTermsInput = {
  expected_revision: number;
  fixed_amount: string;
  basis: "gross" | "net";
  effective_on: string;
  reason: string;
};

export type FixedTermsDraft = Omit<FixedTermsInput, "expected_revision"> & {
  revision: number;
  created_at: string;
  created_by: Id | null;
};

type FixedTermsPage = { member: Id; name: string; role: string; can_edit: boolean; currency: "KZT" } & (
  { state: "ready"; items: FixedTermsDraft[]; next: number | null; latest: FixedTermsDraft | null; current_revision: number }
  | { state: "setup_required"; items: []; next: null }
);

const path = "/api/payroll/fixed-terms/";

export const payrollTermsApi = {
  list: async (business: Id, member: Id, before?: number, signal?: AbortSignal) =>
    (await apiClient.get<FixedTermsPage>(path, { params: { business, member, before }, signal })).data,
  save: async (business: Id, member: Id, terms: FixedTermsInput, key: string) =>
    (await apiClient.post<FixedTermsDraft>(path, { business, member, ...terms },
      { headers: { "Idempotency-Key": key } })).data,
};
