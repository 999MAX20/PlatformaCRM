import { apiClient } from "./client";
import type { PersonalKpiFilters } from "./personalKpi";
import type { Id } from "../types";

export type TeamKpiFilters = PersonalKpiFilters & { branch?: Id; member?: Id; role?: string };
type MemberBasis = { member: Id; name: string; basis_amount: string | null; confirmed_count: number; review_count: number };
type TeamKpiReport = {
  revision: string;
  branches: { id: Id; name: string }[];
  roles: { code: string; name: string | null }[];
  currency: "KZT";
} & (
  { state: "ready"; basis_total: string | null; confirmed_count: number; review_count: number;
    unattributed_count: number; rows: MemberBasis[] }
  | { state: "too_many"; limit: number }
  | { state: "setup_required" }
);
const url = "/api/analytics/reports/team-kpi/";

export const teamKpiApi = {
  report: async (business: Id, filters: TeamKpiFilters, signal?: AbortSignal) =>
    (await apiClient.get<TeamKpiReport>(url, { params: { business, ...filters }, signal })).data,
  export: async (business: Id, filters: TeamKpiFilters, revision: string) =>
    (await apiClient.get<Blob>(url, { params: { business, ...filters, export_revision: revision }, responseType: "blob" })).data,
};
