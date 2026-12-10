import { apiClient } from "./client";
import type { Id } from "../types";

export const stockUnits = ["piece", "pair", "pack", "ml", "gram"] as const;
export type StockUnit = typeof stockUnits[number];
export type StockPurchasePackaging = { units_per_package: string | null; revision: number };
export type StockBranchLimits = { minimum: string | null; maximum: string | null; revision: number };
export type StockManufacturerDetails = { name: string; article: string; revision: number };
export type StockGTINDetails = { number: string; revision: number };
export type StockStorageInstruction = { instructions: string; source: string; revision: number };
export type StockKitIdentity = { id: Id; revision: number; name: string; service: Id };
export type StockKitVersion = StockKitIdentity & {
  service_name: string; available: boolean; items: { material: StockMaterial; quantity: string }[];
};
export type StockPurchaseAssumptions = { quantity: string; unit_price: string; delivery_cost: string;
  arrival_on: string; payment_on: string; expires_on?: string };
export type StockPurchaseSimulation = { current_quantity: string; projected_quantity: string; over_maximum: string | null;
  total: string; currency: string; arrival_on: string; payment_on: string; days_to_expiry: number | null };
export type StockExcessLot = { receipt: Id; lot_code: string | null; expires_on: string | null; quantity: string; maximum_release: string };
export type StockExcessSelection = { receipt: Id; quantity: string };
type StockExcessLine = StockExcessSelection & { unit_cost: string | null; value: string | null; currency: string | null };
export type StockExcess = {
  usable_quantity: string; maximum: string | null; excess_quantity: string | null;
  items: StockExcessLot[];
  next: Id | null;
  estimate: (StockExcessLine & { usable_after: string }) | null;
  batch_estimate?: { quantity: string; usable_after: string; unpriced_quantity: string; value: string | null;
    known_value: string | null; currency: string | null; lines: StockExcessLine[] };
};
export type StockMaterial = { id: Id; name: string; sku: string; barcode: string; category: string; unit: StockUnit;
  quantity: string; quantity_without_expired_lots?: string; numbered_quantity?: string; requires_receipt_lot?: boolean;
  revision: number; purchase_packaging?: StockPurchasePackaging; branch_limits?: StockBranchLimits;
  manufacturer_details?: StockManufacturerDetails; gtin_details?: StockGTINDetails;
  storage_instruction?: StockStorageInstruction };
export type StockReceiptInput = { lot_code?: string; expires_on?: string; unit_cost?: string; supplier_name?: string };
export type StockLot = { lot_code: string | null; receipt_id: Id | null; expires_on: string | null; quantity: string };
export type VisitReceiptLot = StockLot & { id: Id; receipt_id: Id; lot_code: string };
export type StockLine = { material: Id; quantity: string; revision: number; receipt_details?: StockReceiptInput;
  lot_removals?: { receipt_id: Id; quantity: string }[]; confirmed_receipt?: Id; units_per_package?: string };
export type StockKind = "count" | "receipt";
export type StockReceiptOpening = { opened_on: string; original_expires_on: string; usable_through: string; source: string };
export type StockMovement = { id: Id; name: string; kind: StockKind | "opening" | "consumption" | "return" | "transfer_out" | "transfer_in"; unit: StockUnit; quantity: string; delta: string; reason: string; actor: string; created_at: string;
  lot_receipt_id?: Id; lot_delta?: string; can_clarify_expiry?: boolean; expiry_clarified?: boolean;
  can_clarify_lot_code?: boolean; lot_code_clarified?: boolean;
  can_clarify_supplier?: boolean; supplier_clarified?: boolean;
  receipt_opening?: StockReceiptOpening; can_record_receipt_opening?: boolean;
  transfer_origin?: { branch: Id; receipt: Id };
  receipt_packaging?: { package_count: number; units_per_package: string };
  receipt_details?: { lot_code: string | null; expires_on: string | null; unit_cost?: string | null;
    currency?: string | null; supplier_name?: string | null };
  lot_allocations?: StockLot[];
  cost_status?: "known" | "partial" | "unknown"; recorded_cost?: string | null; source_movement?: Id };
type ReturnSource = { id: Id; lot_code: string | null; receipt_id: Id; expires_on: string | null; remaining: string };
type StockReturn = { source: Id; quantity: string; reason: string; physically_confirmed: boolean };
type StockPage<T> = { items: T[]; next: number | null };
export type StockPreparedDemand = StockPage<{
  material: Id; name: string; sku: string; unit: StockUnit; known_quantity: string | null;
  known_records: number; missing_records: number;
  usable_today: string; expiring_quantity: string; known_shortfall_today: string | null;
  visible_inbound_quantity: string | null;
  history_issued_quantity: string | null; history_returned_quantity: string | null;
}> & { from: string; through: string; history_from: string; history_through: string;
  prepared: number; unprepared: number; review: number; can_request_purchase: boolean };
export type StockCountScope = { business: Id; branch: Id; material: Id };
export type StockCountSummary = {
  id: Id; state: "draft"; receipt: Id; lot_code: string | null; snapshot_movement: Id;
  snapshot_quantity: string; created_at: string; created_by: string;
};
export type StockCountDraft = StockCountSummary & {
  current_movement: Id; current_quantity: string | null; movement_changed: boolean; lot_changed: boolean | null;
  revision: number; next: number | null; export_revision: string;
  observations: { revision: number; quantity: string; difference: string; note: string; created_by: string; created_at: string }[];
};
export type StockCountLot = { id: Id; receipt: Id; lot_code: string | null; quantity: string };
export type StockCountDiscrepancy = {
  id: Id; material: Pick<StockMaterial, "id" | "name" | "unit">;
  receipt: Id; lot_code: string | null; difference: string; observed_at: string; movement_changed: boolean;
};
export const expiryStates = ["expired", "expiring", "later", "unknown"] as const;
export const defaultExpiryWindow = 30;

export function stockExpiryPath(branch?: Id) {
  const params = new URLSearchParams({ view: "expiry" });
  if (branch !== undefined) params.set("branch", String(branch));
  return `/app/business/stock?${params}`;
}

export function stockMaterialLabelPath(code: string) {
  return `/app/business/stock?${new URLSearchParams({ label: code })}`;
}

export function stockMovementHref(branch: Id, material: Id, movement: Id | string, receipt: Id | string | null) {
  const query = new URLSearchParams({
    view: "movement", branch: String(branch), material: String(material), movement: String(movement),
  });
  if (receipt !== null) query.set("receipt", String(receipt));
  return `/app/business/stock?${query}`;
}
export type ExpiryState = typeof expiryStates[number];
export const lotPriceStates = ["known", "missing"] as const;
export type LotPriceState = typeof lotPriceStates[number];
type ExpiryLot = StockLot & { receipt_id: Id; material: string; sku: string; unit: StockUnit;
  state: ExpiryState; unit_cost?: string | null; supplier_name?: string | null;
  is_receipt: boolean; opened_on?: string | null;
  restriction?: "expired" | "required_lot_missing";
  supplier_status?: "known" | "missing" | "not_applicable" };
export type StockReceiptBatchField = "supplier_name" | "expires_on" | "lot_code";
export type StockReceiptBatchInput = { reason: string } & (
  { field: "supplier_name" | "expires_on"; receipts: Id[]; value: string } |
  { field: "lot_code"; lot_codes: { receipt: Id; lot_code: string }[] }
);
type StockReceiptBatchPreview = { confirmation: string | null;
  items: { receipt: Id; material: string; sku: string; lot_code: string | null; unit: StockUnit;
    remaining: string; supplier_name?: string | null; expires_on?: string | null; used?: boolean }[];
};
const receiptBatchRoutes = { supplier_name: "receipt-suppliers", expires_on: "receipt-expiries",
  lot_code: "receipt-lot-codes" } as const;

function receiptBatchPayload(data: StockReceiptBatchInput) {
  const { field, reason } = data;
  if (field === "lot_code") return { lot_codes: data.lot_codes, reason };
  return { receipts: data.receipts, [field]: data.value, reason };
}
type LotFieldCoverage = { known: number; applicable: number };
type ExpiryReport = StockPage<ExpiryLot> & { today: string; cutoff: string; currency: string | null; revision: string; export_available: boolean;
  totals: Record<ExpiryState, number> & { priced_risk_lots?: number; known_risk_cost?: string | null };
  quality: LotFieldCoverage & { fields: Partial<Record<"lot_code" | "expiry" | "price" | "supplier", LotFieldCoverage>> };
  supplier_available?: boolean;
  cost_coverage?: Record<LotPriceState, number> };
export type StockContext = { branches: { id: Id; name: string }[]; categories: string[]; can_manage: boolean;
  can_add_receipt_details?: boolean; can_add_receipt_cost?: boolean; can_add_receipt_supplier?: boolean;
  can_count_lots?: boolean; can_view_receipt_files?: boolean; can_view_receipt_cost?: boolean; can_require_receipt_lot?: boolean;
  can_manage_manufacturer_details?: boolean;
  can_manage_gtin?: boolean;
  can_manage_storage_instruction?: boolean;
  can_view_prepared_demand?: boolean;
  can_manage_purchase_packaging?: boolean; can_use_material_labels?: boolean; can_manage_branch_limits?: boolean;
  external_authority?: boolean; can_prepare_receipt?: boolean };

const root = "/api/stock/";
const countRoot = "/api/stock-count-drafts/";
const keyHeaders = (key: string) => ({ headers: { "Idempotency-Key": key } });

export type StockTransferState = "in_transit" | "received";
export type StockTransfer = {
  id: Id; material: string; unit: StockUnit; origin: Id; origin_name: string; destination: Id; destination_name: string;
  quantity: string; reason: string; lot_code: string | null; expires_on: string | null; state: StockTransferState;
  received_quantity: string; in_transit_quantity: string;
  dispatched_at: string; dispatched_movement: Id; received_at: string | null; received_movement: Id | null;
};

const transferRoot = "/api/stock-transfers/";
type TransferLot = { receipt: Id; lot_code: string | null; expires_on: string | null; quantity: string };
export type StockTransferReceipt = { quantity: string; expected_received: string };
export type StockTransferSuggestion = { origin: Id; origin_name: string; lot: Id; lot_code: string | null;
  expires_on: string | null; quantity: string; revision: number };

export const stockTransferApi = {
  suggestions: async (business: Id, branch: Id, material: Id, signal?: AbortSignal) =>
    (await apiClient.get<{ items: StockTransferSuggestion[]; shortage: string | null; in_transit: string | null; needs_review: boolean }>(
      `${transferRoot}suggestions/`, { params: { business, branch, material }, signal })).data,
  history: async (business: Id, branch: Id, state: StockTransferState | "", before?: number, signal?: AbortSignal) =>
    (await apiClient.get<StockPage<StockTransfer> & {
      state: "ready" | "setup_required"; can_manage: boolean; partial_receipts_available?: boolean;
    }>(transferRoot,
      { params: { business, branch, state: state || undefined, before }, signal })).data,
  lots: async (business: Id, branch: Id, material: Id, after: number, signal?: AbortSignal) =>
    (await apiClient.get<StockPage<TransferLot> & { revision: number }>(`${transferRoot}lots/`,
      { params: { business, branch, material, after }, signal })).data,
  dispatch: async (business: Id, branch: Id, data: { destination: Id; receipt: Id; revision: number; quantity: string; reason: string }, key: string) =>
    (await apiClient.post<StockTransfer>(transferRoot, { business, branch, ...data }, keyHeaders(key))).data,
  receive: async (business: Id, branch: Id, transfer: Id, key: string, receipt?: StockTransferReceipt) =>
    (await apiClient.post<StockTransfer>(`${transferRoot}${transfer}/receive/`,
      { business, branch, physically_confirmed: true, ...receipt }, keyHeaders(key))).data,
};

export const stockCountApi = {
  review: async (business: Id, branch: Id, before?: number, signal?: AbortSignal) =>
    (await apiClient.get<StockPage<StockCountDiscrepancy> & { state: "ready" | "setup_required" }>(
      `${countRoot}review/`, { params: { business, branch, before }, signal })).data,
  list: async (scope: StockCountScope, before?: number, signal?: AbortSignal) =>
    (await apiClient.get<StockPage<StockCountSummary> & { state: "ready" | "setup_required"; can_manage: boolean }>(
      countRoot, { params: { ...scope, before }, signal },
    )).data,
  lots: async (scope: StockCountScope, after: number, signal?: AbortSignal) =>
    (await apiClient.get<StockPage<StockCountLot>>(`${countRoot}lots/`, { params: { ...scope, after }, signal })).data,
  detail: async (scope: StockCountScope, draft: Id, before?: number, signal?: AbortSignal) =>
    (await apiClient.get<StockCountDraft>(`${countRoot}${draft}/`, { params: { ...scope, before }, signal })).data,
  create: async (scope: StockCountScope, lot: Id, key: string) =>
    (await apiClient.post<StockCountSummary>(countRoot, { ...scope, lot }, keyHeaders(key))).data,
  observe: async (scope: StockCountScope, draft: Id, expected_revision: number, quantity: string, note: string, key: string) =>
    (await apiClient.post(`${countRoot}${draft}/observations/`, { ...scope, expected_revision, quantity, note }, keyHeaders(key))).data,
  export: async (scope: StockCountScope, draft: Id, export_revision: string, before?: number) =>
    (await apiClient.get<Blob>(`${countRoot}${draft}/export/`, {
      params: { ...scope, export_revision, before }, responseType: "blob",
    })).data,
};

export const stockApi = {
  context: async (business: Id, signal?: AbortSignal) => (await apiClient.get<StockContext>(root + "context/", { params: { business }, signal })).data,
  preparedDemand: async (business: Id, branch: Id, days: number, after: Id, signal?: AbortSignal) =>
    (await apiClient.get<StockPreparedDemand>(root + "prepared-demand/", { params: { business, branch, days, after }, signal })).data,
  list: async (business: Id, branch: Id, search: string, category: string, after: number, signal?: AbortSignal, label?: string) =>
    (await apiClient.get<StockPage<StockMaterial>>(root, { params: { business, branch, search, category, after, label }, signal })).data,
  receiptByBarcode: async (business: Id, branch: Id, barcode: string, after: number, signal?: AbortSignal) =>
    (await apiClient.get<StockPage<StockMaterial>>(root, { params: { business, branch, barcode, after }, signal })).data,
  receiptDraftCatalog: async (business: Id, branch: Id, ids: Id[], signal?: AbortSignal) => {
    const params = new URLSearchParams({ business: String(business), branch: String(branch) });
    ids.forEach(id => params.append("material_ids", String(id)));
    return (await apiClient.get<StockPage<StockMaterial> & { state?: "erp_authoritative" }>(root, { params, signal })).data;
  },
  materialLabel: async (scope: StockCountScope, signal?: AbortSignal) =>
    (await apiClient.get<{ code: string | null }>(`${root}${scope.material}/label/`, {
      params: { business: scope.business, branch: scope.branch }, signal,
    })).data,
  issueMaterialLabel: async (scope: StockCountScope) =>
    (await apiClient.post<{ code: string }>(`${root}${scope.material}/label/`, {
      business: scope.business, branch: scope.branch,
    })).data,
  receiptMatchCatalog: async (business: Id, branch: Id, search: string, after: number, signal?: AbortSignal) =>
    (await apiClient.get<StockPage<Pick<StockMaterial, "id" | "name" | "sku" | "unit">>>(root, {
      params: { business, branch, purpose: "receipt_match", search, after }, signal,
    })).data,
  add: async (business: Id, branch: Id, material: Pick<StockMaterial, "name" | "sku" | "barcode" | "category" | "unit"> & {
    initial?: string; first_receipt_quantity?: string; requires_receipt_lot?: boolean;
  }, key: string) => (await apiClient.post<{ id: Id; receipt_id?: Id }>(root, { business, branch, ...material }, keyHeaders(key))).data,
  savePurchasePackaging: async (scope: StockCountScope, body: { expected_revision: number; units_per_package: string | null }, key: string) =>
    (await apiClient.post<StockPurchasePackaging>(`${root}${scope.material}/purchase-packaging/`,
      { business: scope.business, branch: scope.branch, ...body }, keyHeaders(key))).data,
  saveBranchLimits: async (scope: StockCountScope, body: Omit<StockBranchLimits, "revision"> & { expected_revision: number }, key: string) =>
    (await apiClient.post<StockBranchLimits>(`${root}${scope.material}/branch-limits/`,
      { business: scope.business, branch: scope.branch, ...body }, keyHeaders(key))).data,
  simulatePurchase: async (scope: StockCountScope, assumptions: StockPurchaseAssumptions) =>
    (await apiClient.post<StockPurchaseSimulation>(`${root}${scope.material}/purchase-simulation/`,
      { business: scope.business, branch: scope.branch, ...assumptions })).data,
  excessStock: async ({ business, branch, material }: StockCountScope, after: Id,
    selection?: StockExcessSelection, signal?: AbortSignal) =>
    (await apiClient.get<StockExcess>(`${root}${material}/excess-stock/`,
      { params: { business, branch, after, ...selection }, signal })).data,
  excessStockBatch: async ({ business, branch, material }: StockCountScope, after: Id,
    lines: StockExcessSelection[]) =>
    (await apiClient.post<StockExcess>(`${root}${material}/excess-stock/`, { business, branch, after, lines })).data,
  materialKits: async (scope: { business: Id; branch: Id; service?: Id }, before?: number, signal?: AbortSignal) =>
    (await apiClient.get<StockPage<StockKitVersion> & { available: boolean }>(`${root}material-kits/`,
      { params: { ...scope, before }, signal })).data,
  saveMaterialKit: async (scope: { business: Id; branch: Id; service: Id },
    body: { name: string; expected_revision: number; lines: { material: Id; quantity: string }[] }, key: string) =>
    (await apiClient.post<StockKitIdentity>(`${root}material-kits/`, { ...scope, ...body }, keyHeaders(key))).data,
  saveManufacturer: async (scope: StockCountScope, values: Omit<StockManufacturerDetails, "revision"> & { expected_revision: number }, key: string) =>
    (await apiClient.post<StockManufacturerDetails>(`${root}${scope.material}/manufacturer/`,
      { business: scope.business, branch: scope.branch, ...values }, keyHeaders(key))).data,
  saveGTIN: async (scope: StockCountScope, values: { number: string; expected_revision: number }, key: string) =>
    (await apiClient.post<StockGTINDetails>(`${root}${scope.material}/gtin/`,
      { business: scope.business, branch: scope.branch, ...values }, keyHeaders(key))).data,
  saveStorageInstruction: async (scope: StockCountScope, values: Omit<StockStorageInstruction, "revision"> & { expected_revision: number }, key: string) =>
    (await apiClient.post<StockStorageInstruction>(`${root}${scope.material}/storage-instruction/`,
      { business: scope.business, branch: scope.branch, ...values }, keyHeaders(key))).data,
  history: async (business: Id, branch: Id, material: Id, filters: { before?: number; receipt?: Id; movement?: Id;
    purchase_prices?: boolean; usage_from?: string; usage_through?: string }, signal?: AbortSignal) =>
    (await apiClient.get<StockPage<StockMovement>>(`${root}${material}/history/`, { params: { business, branch, ...filters }, signal })).data,
  countLots: async (business: Id, branch: Id, material: Id, after: number, signal?: AbortSignal) =>
    (await apiClient.get<StockPage<StockLot & { receipt_id: Id }>>(`${root}${material}/lots/`, { params: { business, branch, after }, signal })).data,
  expiry: async (business: Id, branch: Id, window: number, state: ExpiryState | "", price: LotPriceState | "",
    supplier: "missing" | "", after: number, signal?: AbortSignal, restricted?: boolean, lotMissing?: boolean) =>
    (await apiClient.get<ExpiryReport>(`${root}expiry/`, {
      params: { business, branch, window, state, price, supplier, after, restricted, lot_missing: lotMissing }, signal,
    })).data,
  exportExpiry: async (business: Id, branch: Id, window: number, state: ExpiryState | "", price: LotPriceState | "",
    supplier: "missing" | "", revision: string, restricted?: boolean, lotMissing?: boolean) =>
    (await apiClient.get<Blob>(`${root}expiry/`, {
      params: { business, branch, window, state, price, supplier, restricted, lot_missing: lotMissing,
        export_revision: revision }, responseType: "blob",
    })).data,
  move: async (business: Id, branch: Id, kind: StockKind, lines: StockLine[], reason: string, key: string) =>
    (await apiClient.post<{ items: StockMovement[] }>(`${root}movements/`, { business, branch, kind, lines, reason }, keyHeaders(key))).data,
  clarifyExpiry: async (scope: StockCountScope, data: { receipt: Id; expires_on: string; reason: string }, key: string) =>
    (await apiClient.post(`${root}${scope.material}/receipt-expiry/`,
      { business: scope.business, branch: scope.branch, ...data }, keyHeaders(key))).data,
  clarifyLotCode: async (scope: StockCountScope, data: { receipt: Id; lot_code: string; reason: string }, key: string) =>
    (await apiClient.post(`${root}${scope.material}/receipt-lot-code/`,
      { business: scope.business, branch: scope.branch, ...data }, keyHeaders(key))).data,
  clarifySupplier: async (scope: StockCountScope, data: { receipt: Id; supplier_name: string; reason: string }, key: string) =>
    (await apiClient.post(`${root}${scope.material}/receipt-supplier/`,
      { business: scope.business, branch: scope.branch, ...data }, keyHeaders(key))).data,
  previewReceiptMetadata: async (business: Id, branch: Id, data: StockReceiptBatchInput) =>
    (await apiClient.post<StockReceiptBatchPreview>(`${root}${receiptBatchRoutes[data.field]}-preview/`,
      { business, branch, ...receiptBatchPayload(data) })).data,
  confirmReceiptMetadata: async (business: Id, branch: Id, data: StockReceiptBatchInput & { confirmation: string }, key: string) =>
    (await apiClient.post(`${root}${receiptBatchRoutes[data.field]}-confirm/`,
      { business, branch, ...receiptBatchPayload(data), confirmation: data.confirmation }, keyHeaders(key))).data,
  recordReceiptOpening: async (scope: StockCountScope, data: {
    receipt: Id; opened_on: string; usable_through: string; source: string; whole_receipt_confirmed: boolean;
  }, key: string) => (await apiClient.post<{ receipt_id: Id; receipt_opening: StockReceiptOpening; expires_on: string }>(
    `${root}${scope.material}/receipt-opening/`, { business: scope.business, branch: scope.branch, ...data }, keyHeaders(key))).data,
  visit: async (business: Id, appointment: Id, before?: number, signal?: AbortSignal) =>
    (await apiClient.get<StockPage<StockMovement> & { can_consume: boolean; can_return?: boolean }>(`${root}visit/${appointment}/`, { params: { business, before }, signal })).data,
  returnSources: async (business: Id, appointment: Id, movement: Id, signal?: AbortSignal) =>
    (await apiClient.get<{ items: ReturnSource[] }>(`${root}visit/${appointment}/return/`, { params: { business, movement }, signal })).data,
  returnMaterial: async (business: Id, appointment: Id, data: StockReturn, key: string) =>
    (await apiClient.post<StockMovement>(`${root}visit/${appointment}/return/`, { business, ...data }, keyHeaders(key))).data,
  available: async (business: Id, appointment: Id, search: string, after: number, signal?: AbortSignal) =>
    (await apiClient.get<StockPage<StockMaterial>>(`${root}visit/${appointment}/catalog/`, { params: { business, search, after }, signal })).data,
  visitReceiptLots: async (business: Id, appointment: Id, material: Id, after: number, signal?: AbortSignal) =>
    (await apiClient.get<StockPage<VisitReceiptLot>>(`${root}visit/${appointment}/receipt-lots/`, { params: { business, material, after }, signal })).data,
  consume: async (business: Id, appointment: Id, lines: StockLine[], key: string, preparationToken?: string) =>
    (await apiClient.post(`${root}visit/${appointment}/`, {
      business, lines, ...(preparationToken ? { preparation_token: preparationToken } : {}),
    }, keyHeaders(key))).data,
};
