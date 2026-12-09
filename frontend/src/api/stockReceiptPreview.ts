import { apiClient } from "./client";
import type { Id } from "../types";
import type { StockUnit } from "./stock";

export type ReceiptPreviewInput = {
  business: Id; branch: Id; supplier: string; document_number: string; issued_on: string; csv: string;
};

export type ReceiptPreview = {
  state: "empty" | "checked" | "review_required"; matched: number; currency: "KZT"; fingerprint: string;
  document: {
    id: Id; version: number; latest_version: number; requires_review: boolean;
    state: "new_document" | "exact_repeat" | "revised_document";
  } | null;
  rows: {
    row: number; row_id: string | null; sku: string | null; unit: StockUnit | null; quantity: string | null;
    lot: string | null; expires_on: string | null; unit_cost: string | null;
    material: { id: Id; name: string; sku: string; unit: StockUnit } | null; state: "matched" | "review_required"; issues: string[];
    manual_match: { revision: number; selected_sku: string; state: "applied" | "recheck" } | null;
    can_match: boolean;
  }[];
  export_revision: string;
  posted?: Record<string, { movement: Id; version: number }>;
  posting_token?: string | null;
  erp_draft?: boolean;
};

const path = "/api/stock/receipt-preview/";

export const stockReceiptPreviewApi = {
  preview: async (input: ReceiptPreviewInput) => (await apiClient.post<ReceiptPreview>(path, input)).data,
  match: async (input: ReceiptPreviewInput, row: number, material: Id, review_revision: string, key: string) =>
    (await apiClient.post<ReceiptPreview>(`${path}match/`, { ...input, row, material, review_revision },
      { headers: { "Idempotency-Key": key } })).data,
  post: async (input: ReceiptPreviewInput, lines: number[], token: string, key: string) =>
    (await apiClient.post<ReceiptPreview & { movements: Id[] }>(`${path}post/`, { ...input, lines, token },
      { headers: { "Idempotency-Key": key } })).data,
  export: async (input: ReceiptPreviewInput, export_revision: string) =>
    (await apiClient.post<Blob>(path, { ...input, export_revision }, { responseType: "blob" })).data,
};
