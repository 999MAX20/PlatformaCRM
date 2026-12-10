export const receiptDraftPrefix = "platforma:stock-receipt:v1:";
export let receiptDraftGeneration = 0;

export function clearStockReceiptDrafts(session?: string) {
  receiptDraftGeneration += 1;
  try {
    const keys = Array.from({ length: sessionStorage.length }, (_, index) => sessionStorage.key(index));
    for (const key of keys) if (key?.startsWith(receiptDraftPrefix)) sessionStorage.removeItem(key);
  } catch {
    // Restricted storage must not prevent terminating the session.
  }
  if (session) void import("./stockReceiptDraftCrypto").then(module => module.removeReceiptDraftKey(session)).catch(() => {});
}
