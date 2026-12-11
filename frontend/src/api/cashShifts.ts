import { saveReportFile } from "./analyticsExports";
import { apiClient } from "./client";
import type { Id } from "../types";
import type { CashflowExportFormat } from "../types/analyticsWorkspace";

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
