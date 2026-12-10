import { apiClient } from "./client";
import type { Id } from "../types";

type Named = { id: Id; name: string };
export type ExpenseDraftInput = {
  branch: Id;
  category: Id;
  cash?: Id;
  account?: Id;
  title: string;
  source_date: string;
  amount: string;
  evidence: string;
};

type ExpenseDraft = {
  id: Id;
  branch: string;
  category: string;
  account: string;
  account_kind: "cash" | "bank" | "transit";
  title: string;
  source_date: string;
  amount: string;
  currency: "KZT";
  evidence: string;
  state: "draft" | "posted";
};

export type CashExpenseInput = { draft: Id } | { title: string; category: Id; amount: string; evidence: string };
type CashExpenseOptions = { categories: Named[]; drafts: { id: Id; title: string; amount: string }[] };

type ExpenseDraftPage = { items: ExpenseDraft[]; branches: Named[]; next: Id | null; can_manage: boolean };
type ExpenseOptions = { cash: Named[]; accounts: (Named & { kind: "bank" | "transit" })[]; categories: Named[] };
const path = "/api/finance-expense-drafts/";

export const financeExpenseDraftsApi = {
  list: async (business: Id, branch?: Id, before?: Id, signal?: AbortSignal, expense?: Id) =>
    (await apiClient.get<ExpenseDraftPage>(path, { params: { business, branch, before, expense }, signal })).data,
  options: async (business: Id, branch: Id, signal?: AbortSignal) =>
    (await apiClient.get<ExpenseOptions>(path + "options/", { params: { business, branch }, signal })).data,
  create: async (business: Id, draft: ExpenseDraftInput, key: string) =>
    (await apiClient.post<ExpenseDraft>(path, { business, ...draft }, { headers: { "Idempotency-Key": key } })).data,
  category: async (business: Id, name: string, key: string) =>
    (await apiClient.post<Named>(path + "categories/", { business, name }, { headers: { "Idempotency-Key": key } })).data,
  cashOptions: async (business: Id, shift: Id, signal?: AbortSignal) =>
    (await apiClient.get<CashExpenseOptions>(path + "cash/", { params: { business, shift }, signal })).data,
  postCash: async (business: Id, shift: Id, revision: number, fields: CashExpenseInput, key: string) =>
    (await apiClient.post<ExpenseDraft>(path + "cash/", { business, shift, revision, ...fields }, { headers: { "Idempotency-Key": key } })).data,
};
