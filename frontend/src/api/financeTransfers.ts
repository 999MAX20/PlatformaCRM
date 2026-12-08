import { apiClient } from "./client";
import type { FinanceAccount } from "./financeAccounts";
import type { Id } from "../types";

export type TransferAccount = { type: "cash" | "account"; id: Id };
export type TransferDraftInput = {
  source: TransferAccount;
  destination: TransferAccount;
  amount: string;
  transfer_date: string;
  reason: string;
};
type TransferDraft = Omit<TransferDraftInput, "source" | "destination"> & {
  id: Id;
  source: FinanceAccount;
  destination: FinanceAccount;
  currency: "KZT";
  state: "draft";
};
type TransferDrafts = {
  items: TransferDraft[];
  next: Id | null;
  state: "ready" | "setup_required";
  can_manage: boolean;
};

const path = "/api/finance-transfer-drafts/";

export const financeTransfersApi = {
  list: async (business: Id, before?: Id, signal?: AbortSignal) =>
    (await apiClient.get<TransferDrafts>(path, { params: { business, before }, signal })).data,
  create: async (business: Id, draft: TransferDraftInput, key: string) =>
    (await apiClient.post<TransferDraft>(path, { business, ...draft }, { headers: { "Idempotency-Key": key } })).data,
};
