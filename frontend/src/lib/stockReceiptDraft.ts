import type { StockLine } from "../api/stock";
import { openReceiptDraft, sealReceiptDraft, type ReceiptCiphertext } from "./stockReceiptDraftCrypto";
import { receiptDraftGeneration, receiptDraftPrefix } from "./stockReceiptDraftSession";

export const receiptRetryWindow = 60 * 60 * 1000;

export type StockReceiptDraft = {
  key: string;
  line: StockLine;
  reason: string;
  firstSentAt: number | null;
  needsRefresh?: boolean;
};

function draftBranchPrefix(session: string, business: number, branch: number) {
  return `${receiptDraftPrefix}${session}:${business}:${branch}:`;
}

export function receiptDraftSlot(session: string, business: number, branch: number, material: number) {
  return draftBranchPrefix(session, business, branch) + material;
}

export function receiptDraftMaterialIds(session: string, business: number, branch: number) {
  const prefix = draftBranchPrefix(session, business, branch);
  try {
    const keys = Array.from({ length: sessionStorage.length }, (_, index) => sessionStorage.key(index));
    return keys.filter((key): key is string => key !== null && key.startsWith(prefix))
      .map(key => key.slice(prefix.length))
      .filter(id => /^[1-9]\d*$/.test(id) && Number.isSafeInteger(Number(id)))
      .map(Number)
      .sort((first, second) => first - second);
  } catch {
    return [];
  }
}

function sessionFor(slot: string) {
  return slot.slice(receiptDraftPrefix.length).split(":").slice(0, -3).join(":");
}

export async function readReceiptDraft(slot: string, material: number, canAddDetails: boolean, canAddCost: boolean, canAddSupplier = false) {
  const savedGeneration = receiptDraftGeneration;
  let raw: string | null;
  try {
    raw = sessionStorage.getItem(slot);
  } catch {
    return null;
  }
  if (raw === null) return null;
  const payload: (StockReceiptDraft & { version?: undefined }) | ReceiptCiphertext | null = JSON.parse(raw);
  if (!payload) return null;
  let draft: StockReceiptDraft;
  if (payload.version === 2) {
    draft = JSON.parse(await openReceiptDraft(sessionFor(slot), slot, payload));
  } else {
    draft = payload;
  }
  if (savedGeneration !== receiptDraftGeneration) return null;
  const details = draft.line?.receipt_details;
  const validDetails = details === undefined || (details !== null && typeof details === "object" &&
    Object.entries(details).every(([field, value]) => ["lot_code", "expires_on", "unit_cost", "supplier_name"].includes(field) && typeof value === "string"));
  if (draft.line?.material !== material || typeof draft.line.quantity !== "string" || !draft.line.quantity ||
      (draft.line.units_per_package !== undefined && typeof draft.line.units_per_package !== "string") ||
      !Number.isSafeInteger(draft.line.revision) || typeof draft.reason !== "string" || draft.line.lot_removals !== undefined ||
      typeof draft.key !== "string" || !draft.key ||
      (draft.firstSentAt !== null && !Number.isFinite(draft.firstSentAt)) ||
      (draft.needsRefresh !== undefined && typeof draft.needsRefresh !== "boolean") ||
      !validDetails || (details && (!canAddDetails || (!canAddCost && details.unit_cost !== undefined) ||
                                   (!canAddSupplier && details.supplier_name !== undefined)))) {
    if (sessionStorage.getItem(slot) === raw) sessionStorage.removeItem(slot);
    return null;
  }
  const stored = payload.version === 2 || await writeReceiptDraft(slot, draft, raw);
  if (savedGeneration !== receiptDraftGeneration) return null;
  if (!stored) {
    try {
      if (sessionStorage.getItem(slot) === raw) sessionStorage.removeItem(slot);
    } catch {
      // The form can still display the recovered draft without sending it.
    }
  }
  return { draft, stored };
}

export async function writeReceiptDraft(slot: string | null, draft: StockReceiptDraft | null, expectedRaw?: string) {
  if (!slot) return false;
  try {
    if (draft) {
      const savedGeneration = receiptDraftGeneration;
      const current = () => savedGeneration === receiptDraftGeneration;
      const sealed = await sealReceiptDraft(sessionFor(slot), slot, JSON.stringify(draft), current);
      if (!current() || (expectedRaw !== undefined && sessionStorage.getItem(slot) !== expectedRaw)) return false;
      sessionStorage.setItem(slot, JSON.stringify(sealed));
    } else sessionStorage.removeItem(slot);
    return true;
  } catch {
    return false;
  }
}
