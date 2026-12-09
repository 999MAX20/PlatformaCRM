import { saveCsv } from "./analyticsExports";
import { apiClient } from "./client";
import type { Id } from "../types";

export const budgetKinds = ["base", "pessimistic", "optimistic"] as const;
export type BudgetKind = typeof budgetKinds[number];
export type BudgetLine = { day: string; direction: "receipt" | "expense"; title: string; amount: string };
export type ForecastTerms = {
  title: string; starts_on: string; ends_on: string; opening_estimate: string | null; assumptions: string;
  lines: BudgetLine[];
};
type Scenario = Omit<ForecastTerms, "lines"> & {
  id: Id; revision: number; state: "draft"; kind: BudgetKind; branch: Id | null; branch_name: string | null;
};
type BudgetCashDay = { day: string; count: number; receipts: string; refunds: string; net: string };
type BudgetCashActivity = { revision: string } & (
  { state: "ready"; start: string; end: string; count: number; receipts: string; refunds: string; net: string; days?: BudgetCashDay[] }
  | { state: "too_many"; start: string; end: string; limit: number }
  | { state: "empty"; start: string; end: string }
  | { state: "access_limited" | "future" }
);
export type Forecast = Scenario & {
  lines: BudgetLine[];
  revisions: { revision: number; title: string; created_at: string }[];
  currency: "KZT"; forecast_receipts: string; forecast_expenses: string; forecast_net: string;
  closing_estimate: string | null; first_deficit: string | null; obligations: null; confirmed_money: null;
  cash_activity?: BudgetCashActivity;
  calendar: { day: string; receipt: string; expense: string; balance: string | null }[];
};
type ScenarioList = {
  items: Scenario[]; next: Id | null; branches: { id: Id; name: string }[]; can_manage: boolean;
  state: "ready" | "setup_required";
};

const path = "/api/finance-budget-scenarios/";

export const budgetScenarios = {
  list: async (business: Id, filters: { kind?: BudgetKind; branch?: Id; before?: Id }, signal?: AbortSignal) =>
    (await apiClient.get<ScenarioList>(path, { params: { business, ...filters }, signal })).data,
  detail: async (business: Id, id: Id, revision?: number, signal?: AbortSignal) =>
    (await apiClient.get<Forecast>(path + id + "/", { params: { business, revision }, signal })).data,
  create: async (business: Id, draft: ForecastTerms & { kind: BudgetKind; branch?: Id }, key: string) =>
    (await apiClient.post<Scenario>(path, { business, ...draft }, { headers: { "Idempotency-Key": key } })).data,
  revise: async (business: Id, id: Id, draft: ForecastTerms, expected_revision: number, key: string) =>
    (await apiClient.post<Scenario>(path + id + "/revisions/", { business, ...draft, expected_revision },
      { headers: { "Idempotency-Key": key } })).data,
  export: async (business: Id, id: Id, revision: number, cashRevision?: string) => {
    const response = await apiClient.get<Blob>(path + id + "/export/", {
      params: { business, revision, cash_revision: cashRevision }, responseType: "blob",
    });
    saveCsv(response.data, "budget-forecast.csv");
  },
};
