import { apiClient } from "./client";
import type { Id } from "../types";

type PeriodReport = {
  count: number; receipts: string; refunds: string; charges: string; allocations: string; revision: string;
  expenses?: string;
  unreconciled_payments?: number;
  unreconciled_payment_date?: string | null;
};
export type FinancialPeriod = {
  id: Id; start: string; end: string; closed_at: string | null; business_timezone: string; closed_report: PeriodReport | null;
};
export type PeriodDetail = FinancialPeriod & {
  report: PeriodReport; late_facts: { id: Id; kind: string; amount: string; source_date: string }[];
};
type PeriodFact = { id: Id; kind: string; amount: string; source_date: string; posting_date: string };
export type PeriodCommand =
  | { action: "create"; start: string; end: string }
  | { action: "close"; periodId: Id; revision: string; acknowledged: true }
  | { action: "post-late"; periodId: Id; target_id: Id; event_id: Id; posting_date: string; reason: string };

const root = "/api/financial-periods/";
export const financialPeriodsApi = {
  list: async (business: Id, signal?: AbortSignal) =>
    (await apiClient.get<{ periods: FinancialPeriod[]; can_manage: boolean }>(root, { params: { business }, signal })).data,
  detail: async (business: Id, periodId: Id, signal?: AbortSignal) =>
    (await apiClient.get<PeriodDetail>(`${root}${periodId}/`, { params: { business }, signal })).data,
  facts: async (business: Id, periodId: Id, after: number, signal?: AbortSignal) =>
    (await apiClient.get<{ items: PeriodFact[]; next: number | null }>(`${root}${periodId}/facts/`, {
      params: { business, after }, signal,
    })).data,
  submit: async (business: Id, command: PeriodCommand, key: string) => {
    const { action, ...fields } = command;
    const options = { headers: { "Idempotency-Key": key } };
    if ("periodId" in fields) {
      const { periodId, ...payload } = fields;
      await apiClient.post(`${root}${periodId}/${action}/`, { business, ...payload }, options);
      return periodId;
    }
    const result = await apiClient.post<FinancialPeriod>(root, { business, ...fields }, options);
    return result.data.id;
  },
};
