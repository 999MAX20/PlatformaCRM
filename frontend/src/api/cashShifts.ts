import { saveCsv } from "./analyticsExports";
import { apiClient } from "./client";
import type { Id } from "../types";

export type CashRegister = { id: Id; name: string; branch: Id; branch_name: string };
export type CashShift = {
  id: Id; register: CashRegister; state: "open" | "review" | "closed"; revision: number;
  opened_at: string; closed_at: string | null; opening_amount: string; receipts: string; refunds: string;
  expected_amount: string; counted_amount: string | null; difference: string | null; reason: string; currency: string;
};
type CashCandidate = { id: Id; kind: "receipt" | "refund"; amount: string; occurred_at: string };
type CashBranch = { id: Id; name: string };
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
  export?: { state: "ready"; revision: string } | { state: "too_many"; limit: number };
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
  list: async (business: Id, filters: CashShiftFilters, signal?: AbortSignal) =>
    (await apiClient.get<CashWorkspace>(root, { params: { business, ...filters, include_export: true }, signal })).data,
  download: async (business: Id, filters: CashShiftFilters, revision: string) => {
    const { data } = await apiClient.get<Blob>(`${root}csv/`, { params: { business, ...filters, revision }, responseType: "blob" });
    saveCsv(data, "cash-shifts.csv");
  },
  detail: async (business: Id, id: Id, signal?: AbortSignal) =>
    (await apiClient.get<CashShift & { candidate_payments: CashCandidate[] }>(`${root}${id}/`, { params: { business }, signal })).data,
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
