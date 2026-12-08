import { apiClient } from "./client";
import type { Id } from "../types";

export type KpiBasis = "rendered" | "allocated";
export type KpiShare = { member: string; percent: string };
type KpiFact = { id: Id; amount: string; date: string; branch: string };
type KpiResult = {
  event_id: Id; base_amount: string; rate: string; currency: string; state: "ready" | "review_required";
  review_reason?: "unconfirmed_shares" | "ineligible_performer";
  total: string | null; rows: { member: Id; amount: string }[];
};

const url = "/api/analytics/reports/kpi-preview/";
export const kpiPreviewApi = {
  facts: async (business: Id, basis: KpiBasis, signal?: AbortSignal) =>
    (await apiClient.get<{ facts: KpiFact[] }>(url, { params: { business, basis }, signal })).data.facts,
  staff: async (business: Id, basis: KpiBasis, event_id: Id, signal?: AbortSignal) =>
    (await apiClient.get<{ staff: { id: Id; name: string }[] }>(url, { params: { business, basis, event_id }, signal })).data.staff,
  simulate: async (business: Id, input: { basis: KpiBasis; event_id: Id; rate: string; shares: KpiShare[]; verified: boolean }) =>
    (await apiClient.post<KpiResult>(url, { business, ...input, shares: input.shares.map(row => ({ ...row, member: Number(row.member) })) })).data,
};
