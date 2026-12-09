import { apiClient } from "./client";
import type { Id } from "../types";

export const migrationIssues = ["column_count", "source_id", "unsupported_kind", "date", "currency", "branch", "account", "amount",
  "conflicting_id", "repeated_id"] as const;
type IssueCode = typeof migrationIssues[number];
type ControlTotals = { rows: number; received: string; refunded: string };
export type HistoryComparison = {
  branch: Id;
  account_key: string;
  state: "matched" | "different" | "missing_calculated" | "missing_expected";
  calculated: (ControlTotals & { net: string }) | null;
  expected: ControlTotals | null;
};
export type FinanceHistoryCheck = {
  state: "empty" | "review_required" | "checked";
  currency: "KZT";
  rows: number;
  valid_rows: number;
  fingerprint: string;
  revision: string;
  issues: { row: number; code: IssueCode }[];
  issue_counts: Partial<Record<IssueCode, number>>;
  controls: { branch: Id; account_key: string; rows: number; received: string; refunded: string; net: string }[];
  comparison?: HistoryComparison[];
};

const url = "/api/financial-history-preview/";

export const financeMigration = {
  preview: async (business: Id, csv: string, controlsCsv?: string) =>
    (await apiClient.post<FinanceHistoryCheck>(url, { business, csv, controls_csv: controlsCsv })).data,
  export: async (business: Id, csv: string, revision: string, controlsCsv?: string) =>
    (await apiClient.post<Blob>(url, { business, csv, controls_csv: controlsCsv, export_revision: revision },
      { responseType: "blob" })).data,
};
