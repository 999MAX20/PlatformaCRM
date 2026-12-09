import { saveCsv } from "./analyticsExports";
import { apiClient } from "./client";
import type { Id } from "../types";

export const audiences = ["b2c", "b2b", "b2b2c"] as const;
export type Audience = typeof audiences[number];
export type LoyaltyExpiry = { mode: "never"; days: null } | { mode: "days"; days: number };
export type LoyaltyTerms = {
  name: string; method: "fixed" | "percent"; value: string;
  starts_on: string | null; ends_on: string | null; budget_points: string | null; evidence: string;
  expiry?: LoyaltyExpiry | null;
};
export type LoyaltyDraft = LoyaltyTerms & { id: Id; revision: number; audience: Audience };
type LoyaltyExport = { state: "ready"; revision: string } | { state: "too_many"; limit: number };
type LoyaltyPage = { items: LoyaltyDraft[]; next: Id | null; can_edit: boolean; currency: string; can_open_customer_accounts?: boolean;
  can_configure_expiry?: boolean;
  export?: LoyaltyExport };
export type LoyaltyFilters = { audience?: Audience; start?: string; end?: string };
type LoyaltyHistory = { items: LoyaltyDraft[]; next: number | null };
export type LoyaltyPreview = { revision: number; points: string | null; state: "estimate" | "outside_period";
  budget: "unknown" | "exceeded" | "within" | "not_applicable"; expiry?: LoyaltyExpiry & { expires_on: string | null } };
type CustomerBonusAccount = { id: Id; client: Id; client_name: string; prepared_in_revision: number; created_at: string; state: "prepared" };
type CustomerAccountPage = {
  state: "ready"; program: Id; program_name: string | null; current_revision: number | null;
  items: CustomerBonusAccount[]; next: Id | null; can_edit: boolean; can_preview_receipts?: boolean; export?: LoyaltyExport;
} | { state: "setup_required"; items: []; next: null; can_edit: false };
type ReceiptSource = { fact: Id; payment: Id; amount: string; source_date: string; posting_date: string; branch: Id | null };
type ReceiptOptions = { state: "options"; account: Id; revision: number; currency: "KZT"; items: ReceiptSource[]; next: Id | null };
type ReceiptPreview = { account: Id; revision: number; currency: "KZT"; receipt: ReceiptSource } & (
  LoyaltyPreview | { state: "review_required"; reason: "refund" | "unlinked_or_plan"; points: null }
);
const path = "/api/loyalty-programs/";

export const loyaltyProgramsApi = {
  receiptOptions: async (business: Id, program: Id, account: Id, before?: Id, signal?: AbortSignal) =>
    (await apiClient.get<ReceiptOptions>(`${path}${program}/customer-receipt-preview/`,
      { params: { business, account, before }, signal })).data,
  receiptPreview: async (business: Id, program: Id, account: Id, fact: Id, signal?: AbortSignal) =>
    (await apiClient.get<ReceiptPreview>(`${path}${program}/customer-receipt-preview/`,
      { params: { business, account, fact_id: fact }, signal })).data,
  list: async (business: Id, filters: LoyaltyFilters, before?: Id, signal?: AbortSignal) =>
    (await apiClient.get<LoyaltyPage>(path, { params: { business, ...filters, before, include_export: true }, signal })).data,
  download: async (business: Id, filters: LoyaltyFilters, revision: string) => {
    const { data } = await apiClient.get<Blob>(`${path}csv/`, {
      params: { business, ...filters, revision }, responseType: "blob",
    });
    saveCsv(data, "loyalty-program-drafts.csv");
  },
  history: async (business: Id, id: Id, before?: number, signal?: AbortSignal) =>
    (await apiClient.get<LoyaltyHistory>(`${path}${id}/drafts/`, { params: { business, before }, signal })).data,
  create: async (business: Id, audience: Audience, terms: LoyaltyTerms, key: string) =>
    (await apiClient.post<LoyaltyDraft>(path, { business, audience, terms }, { headers: { "Idempotency-Key": key } })).data,
  revise: async (business: Id, draft: LoyaltyDraft, terms: LoyaltyTerms, key: string) =>
    (await apiClient.post<LoyaltyDraft>(`${path}${draft.id}/drafts/`,
      { business, expected_revision: draft.revision, terms }, { headers: { "Idempotency-Key": key } })).data,
  preview: async (business: Id, draft: LoyaltyDraft, amount: string, day: string) =>
    (await apiClient.post<LoyaltyPreview>(`${path}${draft.id}/preview/`, { business, revision: draft.revision, amount, day })).data,
  customerAccounts: async (business: Id, program: Id, client: Id | undefined, before?: Id, signal?: AbortSignal) =>
    (await apiClient.get<CustomerAccountPage>(`${path}${program}/customer-accounts/`, {
      params: { business, client_id: client, before, include_export: true }, signal,
    })).data,
  downloadCustomerAccounts: async (business: Id, program: Id, client: Id | undefined, revision: string) => {
    const { data } = await apiClient.get<Blob>(`${path}${program}/customer-accounts-csv/`, {
      params: { business, client_id: client, revision }, responseType: "blob",
    });
    saveCsv(data, "loyalty-customer-accounts.csv");
  },
  prepareCustomerAccount: async (business: Id, program: Id, client: Id, revision: number, key: string) =>
    (await apiClient.post<CustomerBonusAccount>(`${path}${program}/customer-accounts/`,
      { business, client_id: client, expected_revision: revision }, { headers: { "Idempotency-Key": key } })).data,
};
