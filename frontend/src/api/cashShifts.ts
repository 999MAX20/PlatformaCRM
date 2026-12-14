import { saveReportFile } from "./analyticsExports";
import { apiClient } from "./client";
import type { Id } from "../types";
import type { BalanceRegister, BalanceRow, CashflowExportFormat, CashflowMovement } from "../types/analyticsWorkspace";
import type { JournalRow } from "./financeJournal";

export type CashRegister = { id: Id; name: string; branch: Id; branch_name: string };
export type CashShift = {
  id: Id; register: CashRegister; state: "open" | "review" | "closed"; revision: number;
  opened_at: string; closed_at: string | null; opening_amount: string; receipts: string; refunds: string;
  expenses?: string;
  expected_amount: string; counted_amount: string | null; difference: string | null; reason: string; currency: string;
};
type CashCandidate = { id: Id; kind: "receipt" | "refund"; amount: string; occurred_at: string };
type CashShiftExpensePage = { posted_expenses: { id: Id; title: string; amount: string }[]; expenses_before: Id | null };
export type CashShiftDetails = CashShift & CashShiftExpensePage & { candidate_payments: CashCandidate[]; can_post_expense: boolean };
type CashBranch = { id: Id; name: string };
export const shiftReportAmountFields = ["opening_amount", "expenses", "expected_amount", "counted_amount", "difference"] as const;
type CashShiftReport = {
  state: "ready"; revision: string; count: number; uncounted: number;
  totals: Record<typeof shiftReportAmountFields[number], string | null>;
};
export type CashShiftFilters = {
  branch_id?: Id;
  register_id?: Id;
  state?: CashShift["state"];
  opened_from?: string;
  opened_to?: string;
  opened_by_id?: Id;
};
export type CashAccountingFilters = Pick<CashShiftFilters, "branch_id" | "register_id" | "opened_from" | "opened_to"> & {
  shift_id?: Id;
};
export type CashAccountingReport = {
  state: "ready";
  business: Id;
  currency: "KZT";
  timezone: string;
  revision: string;
  filters: CashAccountingFilters;
  branches: CashBranch[];
  registers: CashRegister[];
  shifts: Pick<CashShift, "id" | "register" | "state" | "opened_at" | "closed_at">[];
  totals: Record<"receipts" | "refunds" | "expenses" | "net", string>;
  count: number;
  rows: {
    id: Id; kind: "receipt" | "refund" | "expense"; amount: string;
    source_date: string; posting_date: string;
    branch_id: Id; register_id: Id; shift_id: Id;
    payment_id: Id | null; original_payment_id: Id | null; expense_id: Id | null;
  }[];
};
type CashAccountingResult = CashAccountingReport | { state: "too_many"; limit: number };
export type AccountingRegister = "cashflow" | "journal" | BalanceRegister;
export type AccountingFilters = {
  report: AccountingRegister; start?: string; end: string; branch_id?: Id;
  kind?: JournalRow["kind"]; method?: CashflowMovement["method"]; client?: Id;
};
export type AccountingRow = Pick<BalanceRow, "id" | "posting_date" | "source_date" | "branch" | "client" |
  "source_fact" | "principal" | "applied" | "reversed" | "balance" | "issue">
  | Pick<JournalRow, "id" | "posting_date" | "source_date" | "branch" | "kind" | "amount" | "source" | "source_id">
  | (Pick<CashflowMovement, "id" | "posting_date" | "source_date" | "branch" | "kind" | "amount" | "method" | "payment">
    & { expense: Id | null });
export type AccountingLedger = Pick<CashAccountingReport, "business" | "currency" | "timezone" | "revision" | "branches" | "count"> & {
  state: "ready"; filters: AccountingFilters; rows: AccountingRow[];
  totals?: CashAccountingReport["totals"]; total?: string | null; unknown_count?: number;
};
type LedgerResult = AccountingLedger | { state: "too_many"; branches: CashBranch[]; limit: number };
type CashWorkspace = {
  registers: CashRegister[];
  shifts: CashShift[];
  branches: CashBranch[];
  history_branches: CashBranch[];
  history_openers?: { id: Id; name: string }[];
  available_register_ids: Id[];
  export?: CashShiftReport | { state: "too_many"; limit: number };
  can_operate: boolean;
  can_manage: boolean;
};
export type CashShiftCommand =
  | { action: "register"; branch_id: Id; name: string }
  | { action: "open"; register_id: Id; opening_amount: string }
  | { action: "link"; shiftId: Id; revision: number; payment_id: Id }
  | { action: "count"; shiftId: Id; revision: number; counted_amount: string; reason: string }
  | { action: "confirm"; shiftId: Id; revision: number };

const root = "/api/cash-shifts/";
const accountingReport = `${root}accounting-report/`;
const accountingTypes = {
  csv: "text/csv",
  xlsx: "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet",
  pdf: "application/pdf",
} as const;

// This report has its own grant. Neither the shift history nor its revision can be reused.
export const cashAccountingApi = {
  preview: async (business: Id, filters: CashAccountingFilters, signal: AbortSignal) => {
    const { data } = await apiClient.get<CashAccountingResult>(accountingReport, {
      params: { business, ...filters }, signal,
    });
    if (data.state === "ready" && data.business !== business) throw new Error("Report context changed");
    return data;
  },
  ledger: async (business: Id, filters: AccountingFilters, signal: AbortSignal) => {
    const { data } = await apiClient.get<LedgerResult>(accountingReport, {
      params: { business, ...filters }, signal,
    });
    if (data.state === "ready" && (data.business !== business || data.filters.report !== filters.report)) {
      throw new Error("Report context changed");
    }
    return data;
  },
  file: async (report: CashAccountingReport | AccountingLedger, format: CashflowExportFormat, language: "ru" | "kk" | "en", signal: AbortSignal) => {
    const { data } = await apiClient.get<Blob>(accountingReport, {
      params: {
        business: report.business, ...report.filters, revision: report.revision, export_format: format,
        ...(format === "pdf" ? { export_language: language } : {}),
      },
      responseType: "blob", signal,
    });
    if (!data.size || data.type.split(";")[0] !== accountingTypes[format]) throw new Error("Invalid report file");
    return data;
  },
};

export const cashShiftsApi = {
  list: async (business: Id, filters: CashShiftFilters, signal?: AbortSignal, includeExport = true) =>
    (await apiClient.get<CashWorkspace>(root, { params: { business, ...filters, include_export: includeExport }, signal })).data,
  download: async (business: Id, filters: CashShiftFilters, options: {
    revision: string; format: CashflowExportFormat; language: "ru" | "kk" | "en";
  }) => {
    const { revision, format, language } = options;
    const { data } = await apiClient.get<Blob>(`${root}export/`, {
      params: { business, ...filters, revision, export_format: format, export_language: language }, responseType: "blob",
    });
    saveReportFile(data, `cash-shifts.${format}`);
  },
  detail: async (business: Id, id: Id, signal?: AbortSignal) =>
    (await apiClient.get<CashShiftDetails>(`${root}${id}/`, { params: { business }, signal })).data,
  expenses: async (business: Id, id: Id, revision: number, before: Id) =>
    (await apiClient.get<CashShiftExpensePage>(`${root}${id}/expenses/`, { params: { business, revision, before } })).data,
  command: async (business: Id, command: CashShiftCommand, key: string) => {
    const { action, ...fields } = command;
    const options = { headers: { "Idempotency-Key": key } };
    if ("shiftId" in fields) {
      const { shiftId, ...payload } = fields;
      return (await apiClient.post<CashShift>(`${root}${shiftId}/${action}/`, { business, ...payload }, options)).data;
    }
    const url = action === "register" ? `${root}register/` : root;
    return (await apiClient.post<CashShift | CashRegister>(url, { business, ...fields }, options)).data;
  },
};
