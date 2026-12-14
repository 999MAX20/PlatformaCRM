import { apiClient } from "./client";
import type { Id } from "../types";
import type { AnalyticsPeriod } from "../types/analyticsWorkspace";

const rowKinds = [
  "receipt", "refund", "expense", "charge", "booked_charge", "visit_price_reduction", "plan_charge", "plan_charge_reversal", "allocation", "allocation_reversal",
] as const;
export const journalKinds = [...rowKinds, "charges", "accruals"] as const;
export type JournalFilters = AnalyticsPeriod & { branch?: string; kind?: typeof journalKinds[number]; fact?: string; author_id?: string };
export type JournalRow = {
  id: Id; kind: typeof rowKinds[number]; amount: string; branch: Id | null; visit: Id | null; client: Id | null;
  source: "payment" | "expense" | "calculation" | "booking_basis" | "visit_price_correction" | "plan_step" | "correction" | "allocation";
  source_id: Id; source_date: string; posting_date: string;
  author_id?: Id | null; author_name?: string | null;
};
type JournalReport = AnalyticsPeriod & {
  currency: string; revision: string; branches: { id: Id; name: string }[];
  authors?: { id: Id; name: string }[];
} & ({ state: "ready"; rows: JournalRow[] } | { state: "too_many"; limit: number });
const url = "/api/analytics/reports/finance-journal/";

export const financeJournalApi = {
  report: async (business: Id, filters: JournalFilters, signal?: AbortSignal) =>
    (await apiClient.get<JournalReport>(url, { params: { business, ...filters }, signal })).data,
  export: async (business: Id, filters: JournalFilters, revision: string) =>
    (await apiClient.get<Blob>(url, { params: { business, ...filters, export_revision: revision }, responseType: "blob" })).data,
};
