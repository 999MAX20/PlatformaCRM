import { apiClient } from "./client";
import type { Id } from "../types";

export const stockUnits = ["piece", "pair", "pack", "ml", "gram"] as const;
export type StockUnit = typeof stockUnits[number];
export type StockMaterial = { id: Id; name: string; sku: string; barcode: string; category: string; unit: StockUnit; quantity: string; revision: number };
export type StockReceiptInput = { lot_code?: string; expires_on?: string; unit_cost?: string };
export type StockLot = { lot_code: string | null; receipt_id: Id | null; expires_on: string | null; quantity: string };
export type StockLine = { material: Id; quantity: string; revision: number; receipt_details?: StockReceiptInput;
  lot_removals?: { receipt_id: Id; quantity: string }[] };
export type StockKind = "count" | "receipt";
export type StockMovement = { id: Id; name: string; kind: StockKind | "opening" | "consumption" | "return"; unit: StockUnit; quantity: string; delta: string; reason: string; actor: string; created_at: string;
  receipt_details?: { lot_code: string | null; expires_on: string | null; unit_cost?: string | null; currency?: string | null };
  lot_allocations?: StockLot[];
  cost_status?: "known" | "partial" | "unknown"; recorded_cost?: string | null; source_movement?: Id };
type ReturnSource = { id: Id; lot_code: string | null; receipt_id: Id; expires_on: string | null; remaining: string };
type StockReturn = { source: Id; quantity: string; reason: string; physically_confirmed: boolean };
type StockPage<T> = { items: T[]; next: number | null };
export const expiryStates = ["expired", "expiring", "later", "unknown"] as const;
export type ExpiryState = typeof expiryStates[number];
type ExpiryLot = StockLot & { receipt_id: Id; material: string; sku: string; unit: StockUnit;
  state: ExpiryState; unit_cost?: string | null };
type ExpiryReport = StockPage<ExpiryLot> & { today: string; cutoff: string; currency: string | null; revision: string; export_available: boolean;
  totals: Record<ExpiryState, number> & { priced_risk_lots?: number; known_risk_cost?: string | null } };
type Context = { branches: { id: Id; name: string }[]; categories: string[]; can_manage: boolean;
  can_add_receipt_details?: boolean; can_add_receipt_cost?: boolean; can_count_lots?: boolean };

const root = "/api/stock/";
const keyHeaders = (key: string) => ({ headers: { "Idempotency-Key": key } });

export const stockApi = {
  context: async (business: Id, signal?: AbortSignal) => (await apiClient.get<Context>(root + "context/", { params: { business }, signal })).data,
  list: async (business: Id, branch: Id, search: string, category: string, after: number, signal?: AbortSignal) =>
    (await apiClient.get<StockPage<StockMaterial>>(root, { params: { business, branch, search, category, after }, signal })).data,
  add: async (business: Id, branch: Id, material: Pick<StockMaterial, "name" | "sku" | "barcode" | "category" | "unit"> & { initial?: string }, key: string) =>
    (await apiClient.post<{ id: Id }>(root, { business, branch, ...material }, keyHeaders(key))).data,
  history: async (business: Id, branch: Id, material: Id, before?: number, signal?: AbortSignal) =>
    (await apiClient.get<StockPage<StockMovement>>(`${root}${material}/history/`, { params: { business, branch, before }, signal })).data,
  countLots: async (business: Id, branch: Id, material: Id, after: number, signal?: AbortSignal) =>
    (await apiClient.get<StockPage<StockLot & { receipt_id: Id }>>(`${root}${material}/lots/`, { params: { business, branch, after }, signal })).data,
  expiry: async (business: Id, branch: Id, window: number, state: ExpiryState | "", after: number, signal?: AbortSignal) =>
    (await apiClient.get<ExpiryReport>(`${root}expiry/`, { params: { business, branch, window, state, after }, signal })).data,
  exportExpiry: async (business: Id, branch: Id, window: number, state: ExpiryState | "", revision: string) =>
    (await apiClient.get<Blob>(`${root}expiry/`, {
      params: { business, branch, window, state, export_revision: revision }, responseType: "blob",
    })).data,
  move: async (business: Id, branch: Id, kind: StockKind, lines: StockLine[], reason: string, key: string) =>
    (await apiClient.post(`${root}movements/`, { business, branch, kind, lines, reason }, keyHeaders(key))).data,
  visit: async (business: Id, appointment: Id, before?: number, signal?: AbortSignal) =>
    (await apiClient.get<StockPage<StockMovement> & { can_consume: boolean; can_return?: boolean }>(`${root}visit/${appointment}/`, { params: { business, before }, signal })).data,
  returnSources: async (business: Id, appointment: Id, movement: Id, signal?: AbortSignal) =>
    (await apiClient.get<{ items: ReturnSource[] }>(`${root}visit/${appointment}/return/`, { params: { business, movement }, signal })).data,
  returnMaterial: async (business: Id, appointment: Id, data: StockReturn, key: string) =>
    (await apiClient.post<StockMovement>(`${root}visit/${appointment}/return/`, { business, ...data }, keyHeaders(key))).data,
  available: async (business: Id, appointment: Id, search: string, after: number, signal?: AbortSignal) =>
    (await apiClient.get<StockPage<StockMaterial>>(`${root}visit/${appointment}/catalog/`, { params: { business, search, after }, signal })).data,
  consume: async (business: Id, appointment: Id, lines: StockLine[], key: string, preparationToken?: string) =>
    (await apiClient.post(`${root}visit/${appointment}/`, {
      business, lines, ...(preparationToken ? { preparation_token: preparationToken } : {}),
    }, keyHeaders(key))).data,
};
