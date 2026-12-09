import { apiClient } from "./client";
import type { KpiBasis } from "./kpiPreview";
import type { TargetControlExample } from "./kpiTargetPreview";
import type { Id } from "../types";

export type PersonalKpiFilters = { start: string; end: string; basis: KpiBasis };
type Fact = { fact: Id; posting_date: string; branch: Id; share: string; basis_amount: string };
type PersonalKpiReport = PersonalKpiFilters & { revision: string; currency: "KZT"; control_example?: TargetControlExample } & (
  { state: "ready"; basis_total: string | null; confirmed_count: number; review_count: number; rows: Fact[] }
  | { state: "too_many"; limit: number }
  | { state: "setup_required" }
);
const url = "/api/analytics/reports/personal-kpi/";

export const personalKpiApi = {
  report: async (business: Id, filters: PersonalKpiFilters, signal?: AbortSignal) =>
    (await apiClient.get<PersonalKpiReport>(url, { params: { business, ...filters }, signal })).data,
  export: async (business: Id, filters: PersonalKpiFilters, revision: string) =>
    (await apiClient.get<Blob>(url, { params: { business, ...filters, export_revision: revision }, responseType: "blob" })).data,
};
