import { apiClient } from "./client";
import type { Id } from "../types";

export const bankTariffMethods = ["card", "qr", "installment", "transfer", "other"] as const;
export type BankTariffMethod = typeof bankTariffMethods[number];
export type TariffIdentity = { bank: string; agreement: string; product: string; method: BankTariffMethod;
  branch: Id | null; installment_months: number | null };
export type TariffTerms = { effective_from: string; effective_to: string | null; percent: string;
  fixed_fee: string; minimum_fee: string | null; maximum_fee: string | null; rounding: "half_up" | "half_even"; evidence: string };
export type TariffDraft = TariffIdentity & TariffTerms & { id: Id; branch_name: string | null; revision: number; state: "draft" };
export type TariffEstimate = { state: "estimate"; revision: number; gross: string; fee: string; net: string; currency: string };
type TariffPage = { items: TariffDraft[]; next: number | null };
type TariffList = TariffPage & { branches: { id: Id; name: string }[]; can_manage: boolean };

const url = "/api/bank-tariffs/";
const headers = (key: string) => ({ "Idempotency-Key": key });

export const bankTariffsApi = {
  list: async (business: Id, params: { method?: BankTariffMethod; branch?: Id; before?: number }, signal?: AbortSignal) =>
    (await apiClient.get<TariffList>(url, { params: { business, ...params }, signal })).data,
  versions: async (business: Id, tariff: Id, before?: number, signal?: AbortSignal) =>
    (await apiClient.get<TariffPage>(`${url}${tariff}/`, { params: { business, before }, signal })).data,
  create: async (business: Id, identity: TariffIdentity, terms: TariffTerms, idempotencyKey: string) =>
    (await apiClient.post<TariffDraft>(url, { business, identity, terms }, { headers: headers(idempotencyKey) })).data,
  revise: async (business: Id, draft: TariffDraft, terms: TariffTerms, idempotencyKey: string) =>
    (await apiClient.post<TariffDraft>(`${url}${draft.id}/versions/`,
      { business, expected_revision: draft.revision, terms }, { headers: headers(idempotencyKey) })).data,
  estimate: async (business: Id, draft: TariffDraft, gross: string, signal?: AbortSignal) =>
    (await apiClient.get<TariffEstimate>(`${url}${draft.id}/estimate/`,
      { params: { business, revision: draft.revision, gross }, signal })).data,
};
