import { apiClient } from "./client";

export const policyFields = ["formal_russian", "inbox_helpful_style", "formy_helpful_style", "inbox_price_next_step"] as const;
export type PolicyField = typeof policyFields[number];
export type RulesInput = Record<PolicyField, boolean> & { revision: number };
export type RulesSnapshot = RulesInput & {
  history: { revision: number; changed_at: string; actor_id: number | null; changes: Partial<Record<PolicyField, boolean>> }[];
};

export const surfaces = ["formy", "inbox", "preview", "crm"] as const;
export const outcomes = ["success", "failed", "blocked", "mock"] as const;
type Outcome = typeof outcomes[number];
type Surface = typeof surfaces[number];
type ModelCall = {
  id: number; business_id: number; created_at: string; surface: Surface; operation: string;
  provider: string; model: string; outcome: Outcome; error_code: string;
  elapsed_ms: number; tokens: number; policy_revision: number | null;
};
type CallPage = {
  summary: Record<Outcome | "total" | "tokens", number>;
  count: number; page: number; results: ModelCall[];
};

export const platformAiApi = {
  rules: async () => (await apiClient.get<RulesSnapshot>("/api/platform/ai/rules/")).data,
  save: async (values: RulesInput, token: string) => (await apiClient.patch<RulesSnapshot>(
    "/api/platform/ai/rules/", values, { headers: { "X-Zani-MFA-Step-Up": token } },
  )).data,
  calls: async (filters: Record<string, string | number>) => (await apiClient.get<CallPage>(
    "/api/platform/ai/calls/", { params: filters },
  )).data,
};
