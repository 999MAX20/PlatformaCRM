import { apiClient } from "./client";
import type { Id } from "../types";

export type TargetInputs = { target: string; actual: string; rate: string; bonus: string };
export type TargetEstimate = {
  state: "estimate"; progress: string | null; remaining: string | null; percent_reward: string;
  earned_bonus: string; estimated_reward: string; reward_at_target: string | null; currency: "KZT";
};
export type TargetControlExample = { inputs: TargetInputs; estimate: TargetEstimate };

export async function previewKpiTarget(business: Id, inputs: TargetInputs) {
  return (await apiClient.post<TargetEstimate>("/api/analytics/reports/kpi-target-preview/", { business, ...inputs })).data;
}
