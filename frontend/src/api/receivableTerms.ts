import { apiClient } from "./client";
import type { Id } from "../types";

export type ReceivableTerm = { revision: number; due_date: string; evidence: string; recorded_at: string };
type ReceivableHistory = { state: "setup_required" } | {
  state: "ready";
  as_of: string;
  current: ReceivableTerm | null;
  days_overdue: number | null;
  balance: string | null;
  balance_issue: "too_many" | "missing_source" | null;
  can_record: boolean;
  items: ReceivableTerm[];
  next: number | null;
};

const path = (fact: Id) => `/api/receivables/${fact}/terms/`;

export const receivableTermsApi = {
  history: async (business: Id, fact: Id, as_of: string, before?: number, signal?: AbortSignal) =>
    (await apiClient.get<ReceivableHistory>(path(fact), { params: { business, as_of, before }, signal })).data,
  record: async (business: Id, fact: Id, expected_revision: number, due_date: string, evidence: string, key: string) =>
    (await apiClient.post<ReceivableTerm>(path(fact), { business, expected_revision, due_date, evidence },
      { headers: { "Idempotency-Key": key } })).data,
};
