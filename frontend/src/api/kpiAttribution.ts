import { apiClient } from "./client";
import type { Id } from "../types";
import type { KpiBasis } from "./kpiPreview";

export type AttributionShare = { member: Id; percent: string };
export type AttributionRevision = { revision: number; basis: KpiBasis; state: "confirmed" | "review_required";
  evidence: string; recorded_at: string; shares: AttributionShare[] };
type AttributionHistory = { event: Id; eligible: boolean; items: AttributionRevision[]; next: number | null };
const url = "/api/analytics/reports/kpi-attribution/";

export const kpiAttributionApi = {
  history: async (business: Id, basis: KpiBasis, event: Id, before?: number, signal?: AbortSignal) =>
    (await apiClient.get<AttributionHistory>(url, { params: { business, basis, event_id: event, before }, signal })).data,
  record: async (business: Id, basis: KpiBasis, event: Id, expectedRevision: number, shares: AttributionShare[],
    verified: boolean, evidence: string, key: string) => (await apiClient.post<AttributionRevision>(url,
      { business, basis, event_id: event, expected_revision: expectedRevision, shares, verified, evidence },
      { headers: { "Idempotency-Key": key } })).data,
};
