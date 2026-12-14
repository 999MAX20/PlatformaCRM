import { apiClient, type PaginatedResponse } from "./client";

export type PaymentMethod = "cash" | "card" | "transfer" | "other";
export type Payment = {
  id: number; business: number; client: number; client_name: string;
  kind: "receipt" | "refund"; original: number | null; amount: string;
  currency: string; refunded_amount: string; remaining_amount: string;
  occurred_at: string; method: PaymentMethod; source: string; note: string;
  reason: string; created_at: string; actor_name: string; can_refund: boolean;
  link: { kind: "deal" | "appointment" | "plan"; id: number } | null;
  advance_branch?: number | null;
  remainder_review?: { state: "pending" | "accepted" | "resolved"; balance: string; can_keep: boolean } | null;
};
export type PaymentDraft = {
  business: number; submission_id: string; client?: number; deal?: number;
  appointment?: number; original?: number; amount: string; currency?: string;
  occurred_at: string; method: PaymentMethod; note: string; reason?: string;
  plan?: number; expected_revision?: number;
  preparation_token?: string;
  expected_visit_debt?: string;
  advance_branch?: number;
};
export type MixedReceiptDraft = {
  business: number; client: number; appointment?: number; plan?: number; expected_revision?: number; submission_id: string; currency: string;
  occurred_at: string; note: string; payments: { amount: string; method: PaymentMethod }[];
};
export type ReceivedPaymentDraft = {
  business: number; appointment: number; submission_id: string; occurred_at: string; confirmed_received: true;
  payments: { amount: string; method: PaymentMethod; reference: string }[];
};
export type PaymentOption = { id: number; label: string; occurred_at?: string | null };
export type PaymentOptionKind = "client" | "deal" | "appointment";
type AppointmentPaymentPage = PaginatedResponse<Payment> & { totals: { currency: string; received: string; refunded: string }[] };

export class AppointmentPaymentsUnavailable extends Error {}

type VisitCalculationLine = { procedure_id: string; service_id: number; name: string };
type VisitCalculationScope = { business: number; appointment: number };
export type StandaloneAdvanceCommand = { allocation: number; basis: string } |
  { receipt: number; amount: string; expected_debt: string; expected_available: string; basis: string };
type StandaloneAdvanceOptions = { remaining: string | null;
  receipts: { id: number; available: string; occurred_at: string }[];
  reversible: { id: number; receipt: number; amount: string }[] };
type ConfirmedVisitBalance = {
  source_version: number; currency: string; total: string;
  paid: string | null; remaining: string | null; overpaid?: string | null; applied_advance?: string | null;
};
export type VisitCalculation =
  | { state: "unavailable" }
  | { state: "pending"; source_version: number; currency: string; lines: VisitCalculationLine[]; excluded: number; can_confirm: boolean;
      booking?: { service: number; name: string; price: string; currency?: string | null } | null }
  | ({ state: "confirmed"; lines: (VisitCalculationLine & { amount: string })[];
      price_correction?: { id: number; original_total: string; change: string } } & ConfirmedVisitBalance)
  | ({ state: "booked"; service_name: string } & ConfirmedVisitBalance);

export type VisitPriceCorrection = VisitCalculationScope & {
  source_version: number; expected_total: string; new_total: string; reason: string;
};
type CorrectedVisit = Extract<VisitCalculation, { state: "confirmed" }>;

const path = "/api/client-payments/";
export type PaymentDocumentLayout = "thermal" | "duplicate";

export const paymentsApi = {
  preliminaryReceipt: async (business: number, appointment: number, language: string, signal?: AbortSignal) =>
    (await apiClient.get<Blob>(`${path}preliminary-receipt/`, { params: { business, appointment, language }, responseType: "blob", signal })).data,
  patientReconciliation: async (business: number, client: number, start: string, end: string, language: string, signal?: AbortSignal) =>
    (await apiClient.get<Blob>(`${path}patient-reconciliation/`, { params: { business, client, start, end, language }, responseType: "blob", signal })).data,

  recordReceived: async (data: ReceivedPaymentDraft) =>
    (await apiClient.post<{ payment_ids: number[]; applied: string; pending: string; remaining: string | null }>(
      `${path}received-payments/`, data)).data,
  keepRemainder: async (business: number, id: number, basis: string, key: string) =>
    (await apiClient.post(`${path}${id}/keep-remainder/`, { business, basis },
      { headers: { "Idempotency-Key": key } })).data,
  standaloneAdvanceOptions: async (params: VisitCalculationScope, signal?: AbortSignal) =>
    (await apiClient.get<StandaloneAdvanceOptions>(`${path}standalone-advance/`, { params, signal })).data,
  changeStandaloneAdvance: async (scope: VisitCalculationScope, command: StandaloneAdvanceCommand, key: string) =>
    (await apiClient.post(`${path}standalone-advance/`, { ...scope, ...command },
      { headers: { "Idempotency-Key": key } })).data,
  visitDebt: async (params: VisitCalculationScope, signal?: AbortSignal) =>
    (await apiClient.get<{ remaining: string | null }>(`${path}visit-debt/`, { params, signal })).data,
  document: async (business: number, payment: number, language: string, signal?: AbortSignal, layout?: PaymentDocumentLayout) =>
    (await apiClient.get<Blob>(`${path}${payment}/document/`, {
      params: { business, language, layout }, responseType: "blob", signal,
    })).data,
  visitCalculation: async (params: VisitCalculationScope, signal?: AbortSignal) =>
    (await apiClient.get<VisitCalculation>(`${path}visit-calculation/`, { params, signal })).data,
  correctVisitPrice: async (data: VisitPriceCorrection, idempotencyKey: string) => {
    const { data: result, status } = await apiClient.post<CorrectedVisit>(`${path}visit-price-correction/`, data, {
      headers: { "Idempotency-Key": idempotencyKey },
    });
    // A missing or unrelated reply is not confirmation. Keep the original command for retry.
    const money = (value: unknown) => typeof value === "string" && /^\d+\.\d{2}$/.test(value);
    if ((status !== 200 && status !== 201) || result?.state !== "confirmed" ||
        result.source_version !== data.source_version || result.currency !== "KZT" ||
        result.total !== data.new_total || !Array.isArray(result.lines) || !result.price_correction?.id ||
        !money(result.price_correction.original_total) || !/^-\d+\.\d{2}$/.test(result.price_correction.change) ||
        !money(result.paid) || !money(result.remaining) || !money(result.overpaid)) {
      throw new Error("Unconfirmed visit price correction");
    }
    return result;
  },
  confirmVisitCalculation: async (data: VisitCalculationScope & { source_version: number; consent: boolean; reason?: string;
    amounts: { procedure_id: string; amount: string }[] }) =>
    (await apiClient.post<VisitCalculation>(`${path}visit-calculation/`, data)).data,
  forAppointment: async (params: { business: number; client: number; appointment: number; page: number }, signal?: AbortSignal) => {
    const { data } = await apiClient.get<AppointmentPaymentPage>(path, { params, signal });
    if (!Array.isArray(data.totals) && data.count === 0 && !data.next && !data.previous && data.results?.length === 0) {
      return { ...data, totals: [] };
    }
    if (!Array.isArray(data.totals)) throw new AppointmentPaymentsUnavailable();
    return data;
  },
  list: async (params: { business: number; client?: number; page: number; page_size?: number; q: string; kind: string;
    appointment?: number; payment?: string; method?: string; start?: string; end?: string }, signal?: AbortSignal) => {
    const { data } = await apiClient.get<PaginatedResponse<Payment>>(path, { params, signal });
    return data;
  },
  create: async (payload: PaymentDraft) => {
    const { data } = await apiClient.post<Payment>(path, payload);
    return data;
  },
  mixedReceipt: async (payload: MixedReceiptDraft) =>
    (await apiClient.post<{ payment_ids: number[] }>(`${path}mixed-receipt/`, payload)).data,
  options: async (params: { business: number; kind: PaymentOptionKind; client?: number; q: string; page: number; completed_only?: boolean }) => {
    const { data } = await apiClient.get<PaginatedResponse<PaymentOption>>(`${path}link-options/`, { params: { ...params, page_size: 5 } });
    return data;
  },
};
