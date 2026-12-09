import { apiClient } from "./client";
import type { KpiBasis } from "./kpiPreview";
import type { Id } from "../types";
import type { AnalyticsPeriod } from "../types/analyticsWorkspace";

export type KpiDraftContents = {
  basis: KpiBasis;
  rate: string;
  starts_on: string;
  ends_on: string | null;
  branch: Id | null;
  performer: Id | null;
  reason: string;
};

export type KpiRuleDraft = KpiDraftContents & {
  rule: Id; version: number; name: string; status: "draft";
  branch_name: string; performer_name: string; created_at: string;
};

type DraftPage = { items: KpiRuleDraft[]; next: number | null };
type DraftOverlap = { state: "ready" | "unavailable_scope"; items: KpiRuleDraft[]; truncated: boolean };
export type KpiAccrualFilters = AnalyticsPeriod & { branch?: Id; member?: Id };
type KpiAccrualScope = AnalyticsPeriod & {
  branches: { id: Id; name: string }[]; basis: KpiBasis; currency: string;
  rule_name: string; rule_version: number; rate: string; revision: string;
};
export type KpiAccrualRow = {
  fact: Id; source_date: string; posting_date: string; branch: Id; attribution_version: number;
  member: Id; name: string; share: string; basis_amount: string; preview_amount: string;
};
type KpiAccrualPreview = KpiAccrualScope & (
  { state: "ready"; rows: KpiAccrualRow[]; preview_total: string | null;
    confirmed_count: number; review_count: number; unattributed_count: number } |
  { state: "too_many"; limit: number } | { state: "unavailable_scope" | "setup_required" }
);
type DraftCommand = { name: string } | { rule: Id; expected_version: number };
const root = "/api/kpi-rule-drafts/";

export const kpiRulesApi = {
  list: async (business: Id, before?: number, signal?: AbortSignal) =>
    (await apiClient.get<DraftPage>(root, { params: { business, before }, signal })).data,
  versions: async (business: Id, rule: Id, before?: number, signal?: AbortSignal) =>
    (await apiClient.get<DraftPage>(`${root}${rule}/`, { params: { business, before }, signal })).data,
  overlaps: async (business: Id, rule: Id, version: number, signal?: AbortSignal) =>
    (await apiClient.get<DraftOverlap>(`${root}${rule}/overlaps/`, { params: { business, version }, signal })).data,
  accrualPreview: async (business: Id, rule: Id, version: number, filters: KpiAccrualFilters, signal?: AbortSignal) =>
    (await apiClient.get<KpiAccrualPreview>(`${root}${rule}/accrual-preview/`, { params: { business, version, ...filters }, signal })).data,
  accrualCsv: async (business: Id, rule: Id, version: number, filters: KpiAccrualFilters, revision: string) =>
    (await apiClient.get<Blob>(`${root}${rule}/accrual-preview/`, {
      params: { business, version, ...filters, export_revision: revision }, responseType: "blob",
    })).data,
  save: async (business: Id, contents: KpiDraftContents, command: DraftCommand, key: string) => {
    const route = "rule" in command ? `${root}${command.rule}/versions/` : root;
    const fields = "rule" in command ? { expected_version: command.expected_version } : { name: command.name };
    return (await apiClient.post<KpiRuleDraft>(route, { business, ...contents, ...fields },
      { headers: { "Idempotency-Key": key } })).data;
  },
};
