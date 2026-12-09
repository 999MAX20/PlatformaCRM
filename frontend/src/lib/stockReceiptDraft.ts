import type { StockLine } from "../api/stock";

const prefix = "platforma:stock-receipt:v1:";

export const receiptRetryWindow = 60 * 60 * 1000;

export type StockReceiptDraft = {
  key: string;
  line: StockLine;
  reason: string;
  firstSentAt: number | null;
};

export function receiptDraftSlot(session: string, business: number, branch: number, material: number) {
  return `${prefix}${session}:${business}:${branch}:${material}`;
}

export function readReceiptDraft(slot: string | null, material: number, canAddDetails: boolean, canAddCost: boolean, canAddSupplier = false) {
  if (!slot) return null;
  try {
    const draft: StockReceiptDraft | null = JSON.parse(sessionStorage.getItem(slot) ?? "null");
    if (draft === null) return null;
    const details = draft.line?.receipt_details;
    const validDetails = details === undefined || (details !== null && typeof details === "object" &&
      Object.entries(details).every(([field, value]) => ["lot_code", "expires_on", "unit_cost", "supplier_name"].includes(field) && typeof value === "string"));
    if (draft.line?.material !== material || typeof draft.line.quantity !== "string" || !draft.line.quantity ||
        (draft.line.units_per_package !== undefined && typeof draft.line.units_per_package !== "string") ||
        !Number.isSafeInteger(draft.line.revision) || typeof draft.reason !== "string" || draft.line.lot_removals !== undefined ||
        typeof draft.key !== "string" || !draft.key ||
        (draft.firstSentAt !== null && !Number.isFinite(draft.firstSentAt)) ||
        !validDetails || (details && (!canAddDetails || (!canAddCost && details.unit_cost !== undefined) ||
                                     (!canAddSupplier && details.supplier_name !== undefined)))) {
      sessionStorage.removeItem(slot);
      return null;
    }
    return draft;
  } catch {
    return null;
  }
}

export function writeReceiptDraft(slot: string | null, draft: StockReceiptDraft | null) {
  if (!slot) return false;
  try {
    if (draft) sessionStorage.setItem(slot, JSON.stringify(draft));
    else sessionStorage.removeItem(slot);
    return true;
  } catch {
    return false;
  }
}

export function clearStockReceiptDrafts() {
  try {
    const keys = Array.from({ length: sessionStorage.length }, (_, index) => sessionStorage.key(index));
    for (const key of keys) if (key?.startsWith(prefix)) sessionStorage.removeItem(key);
  } catch {
    // Restricted storage must not prevent terminating the session.
  }
}
