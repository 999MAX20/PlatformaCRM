import { apiClient } from "./client";
import type { Id } from "../types";

export const financeAccountKinds = ["cash", "bank", "transit"] as const;
export type FinanceAccountKind = typeof financeAccountKinds[number];
export type FinanceAccountCursor = { type: "cash" | "account"; after: Id };
export type FinanceAccount = { id: Id; name: string; kind: FinanceAccountKind; branch: Id | null; branch_name: string | null;
  currency: "KZT"; balance: string | null; balance_state: "opening_unverified" };
export type FinanceAccountDraft = { kind: Exclude<FinanceAccountKind, "cash">; name: string; branch: Id | null };
type Directory = { items: FinanceAccount[]; next: FinanceAccountCursor | null; branches: { id: Id; name: string }[]; can_manage: boolean };

const path = "/api/finance-accounts/";

export const financeAccountsApi = {
  list: async (business: Id, kind?: FinanceAccountKind, branch?: Id, cursor?: FinanceAccountCursor, signal?: AbortSignal) =>
    (await apiClient.get<Directory>(path, { params: { business, kind, branch, cursor_type: cursor?.type, after: cursor?.after }, signal })).data,
  create: async (business: Id, draft: FinanceAccountDraft, key: string) =>
    (await apiClient.post<FinanceAccount>(path, { business, ...draft }, { headers: { "Idempotency-Key": key } })).data,
};
