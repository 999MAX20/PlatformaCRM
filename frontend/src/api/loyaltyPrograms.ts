import { saveCsv } from "./analyticsExports";
import { apiClient } from "./client";
import type { Id } from "../types";

export const audiences = ["b2c", "b2b", "b2b2c"] as const;
export type Audience = typeof audiences[number];
export type LoyaltyTerms = {
  name: string; method: "fixed" | "percent"; value: string;
  starts_on: string | null; ends_on: string | null; budget_points: string | null; evidence: string;
};
export type LoyaltyDraft = LoyaltyTerms & { id: Id; revision: number; audience: Audience };
type LoyaltyPage = { items: LoyaltyDraft[]; next: Id | null; can_edit: boolean; currency: string;
  export?: { state: "ready"; revision: string } | { state: "too_many"; limit: number } };
export type LoyaltyFilters = { audience?: Audience; start?: string; end?: string };
type LoyaltyHistory = { items: LoyaltyDraft[]; next: number | null };
type LoyaltyPreview = { revision: number; points: string | null; state: "estimate" | "outside_period";
  budget: "unknown" | "exceeded" | "within" | "not_applicable" };
const path = "/api/loyalty-programs/";

export const loyaltyProgramsApi = {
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
};
