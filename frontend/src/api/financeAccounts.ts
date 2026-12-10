import { saveCsv } from "./analyticsExports";
import { apiClient } from "./client";
import type { Id } from "../types";

export const financeAccountKinds = ["cash", "bank", "transit"] as const;
export type FinanceAccountKind = typeof financeAccountKinds[number];
export type FinanceAccountCursor = { type: "cash" | "account"; after: Id };
export type FinanceAccount = { id: Id; name: string; kind: FinanceAccountKind; branch: Id | null; branch_name: string | null;
  currency: "KZT"; balance: string | null; balance_state: "opening_unverified" };
export type FinanceAccountDraft = { kind: Exclude<FinanceAccountKind, "cash">; name: string; branch: Id | null };
type Directory = {
  items: FinanceAccount[];
  next: FinanceAccountCursor | null;
  branches: { id: Id; name: string }[];
  can_manage: boolean;
  export?: { state: "ready"; revision: string } | { state: "too_many"; limit: number };
};

type PreviewOptions<T> = { items: T[]; more: boolean };
export type CashflowPreviewAccount = {
  name: string; opening: string | null; recorded: string | null; expense: string; transfer: string;
  closing: string | null; control: string | null; difference: string | null;
};
type CashflowAccountPreview = { state: "incomplete_shift" } | {
  state: "preview"; day: string; expense: Id; transfer: Id; cash: CashflowPreviewAccount; bank: CashflowPreviewAccount;
  net: string; internal_net: string;
};
type PreviewInput = { shift: Id; bank: Id; expense: Id; transfer: Id; bank_opening: string | null; bank_control: string | null };

const path = "/api/finance-accounts/";

export const financeAccountsApi = {
  previewBanks: async (business: Id, shift: Id, signal?: AbortSignal) =>
    (await apiClient.get<{ banks: PreviewOptions<{ id: Id; name: string }> }>(`${path}cashflow-preview/`, {
      params: { business, shift }, signal,
    })).data.banks,
  previewDrafts: async (business: Id, shift: Id, bank: Id, signal?: AbortSignal) =>
    (await apiClient.get<{
      expenses: PreviewOptions<{ id: Id; title: string; amount: string }>;
      transfers: PreviewOptions<{ id: Id; source_register_id: Id | null; amount: string }>;
    }>(`${path}cashflow-preview/`, { params: { business, shift, bank }, signal })).data,
  previewCashflow: async (business: Id, data: PreviewInput) =>
    (await apiClient.post<CashflowAccountPreview>(`${path}cashflow-preview/`, { business, ...data })).data,
  list: async (business: Id, kind?: FinanceAccountKind, branch?: Id, cursor?: FinanceAccountCursor,
    signal?: AbortSignal, options?: { includeExport: boolean }) =>
    (await apiClient.get<Directory>(path, {
      params: { business, kind, branch, cursor_type: cursor?.type, after: cursor?.after, include_export: options?.includeExport },
      signal,
    })).data,
  download: async (business: Id, kind: FinanceAccountKind | undefined, branch: Id | undefined, revision: string) => {
    const { data } = await apiClient.get<Blob>(`${path}csv/`, {
      params: { business, kind, branch, revision }, responseType: "blob",
    });
    saveCsv(data, "finance-accounts.csv");
  },
  create: async (business: Id, draft: FinanceAccountDraft, key: string) =>
    (await apiClient.post<FinanceAccount>(path, { business, ...draft }, { headers: { "Idempotency-Key": key } })).data,
};
