import { apiClient } from "./client";
import type { KpiBasis } from "./kpiPreview";
import type { Id } from "../types";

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
type DraftCommand = { name: string } | { rule: Id; expected_version: number };
const root = "/api/kpi-rule-drafts/";

export const kpiRulesApi = {
  list: async (business: Id, before?: number, signal?: AbortSignal) =>
    (await apiClient.get<DraftPage>(root, { params: { business, before }, signal })).data,
  versions: async (business: Id, rule: Id, before?: number, signal?: AbortSignal) =>
    (await apiClient.get<DraftPage>(`${root}${rule}/`, { params: { business, before }, signal })).data,
  overlaps: async (business: Id, rule: Id, version: number, signal?: AbortSignal) =>
    (await apiClient.get<DraftOverlap>(`${root}${rule}/overlaps/`, { params: { business, version }, signal })).data,
  save: async (business: Id, contents: KpiDraftContents, command: DraftCommand, key: string) => {
    const route = "rule" in command ? `${root}${command.rule}/versions/` : root;
    const fields = "rule" in command ? { expected_version: command.expected_version } : { name: command.name };
    return (await apiClient.post<KpiRuleDraft>(route, { business, ...contents, ...fields },
      { headers: { "Idempotency-Key": key } })).data;
  },
};
