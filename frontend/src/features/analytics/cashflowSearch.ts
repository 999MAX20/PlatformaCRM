import type { CashflowFilters, CashflowGroup, CashflowMethod } from "../../types/analyticsWorkspace";

export const methods: CashflowMethod[] = ["cash", "card", "transfer", "other"];
export const groups: CashflowGroup[] = ["day", "week", "month"];

export function filterId(value: unknown) {
  return typeof value === "string" && /^[1-9]\d{0,18}$/.test(value) ? value : undefined;
}

// Dates are validated against the clinic's current day by CashflowPage.
export function readCashflowSearch(params: URLSearchParams): CashflowFilters {
  const branch = params.get("branch");
  return {
    start: params.get("start") ?? "",
    end: params.get("end") ?? "",
    branch: branch === "unassigned" ? branch : filterId(branch),
    group_by: groups.find(group => group === params.get("group_by")) ?? "day",
    method: methods.find(method => method === params.get("method")),
    doctor_id: filterId(params.get("doctor_id")),
    registrar_id: filterId(params.get("registrar_id")),
  };
}

export function cashflowSearch(current: URLSearchParams, filters: CashflowFilters) {
  const params = new URLSearchParams(current);
  params.delete("period");
  for (const key of ["start", "end", "branch", "group_by", "method", "doctor_id", "registrar_id"] as const) {
    const value = filters[key];
    if (value) params.set(key, value);
    else params.delete(key);
  }
  return params;
}
