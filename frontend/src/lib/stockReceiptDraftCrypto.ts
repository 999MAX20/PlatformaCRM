const database = "platforma-stock-receipt-keys";
const sessions = "sessions";

export type ReceiptCiphertext = { version: 2; iv: string; data: string };

function openKeys(): Promise<IDBDatabase> {
  return new Promise((resolve, reject) => {
    const request = indexedDB.open(database, 1);
    request.onupgradeneeded = () => request.result.createObjectStore(sessions);
    request.onsuccess = () => resolve(request.result);
    request.onerror = () => reject(request.error);
  });
}

async function sessionKey(session: string, createWith?: CryptoKey, current = () => true) {
  const db = await openKeys();
  try {
    return await new Promise<CryptoKey | undefined>((resolve, reject) => {
      const transaction = db.transaction(sessions, createWith ? "readwrite" : "readonly");
      const store = transaction.objectStore(sessions);
      const request = store.get(session);
      let key: CryptoKey | undefined;
      request.onsuccess = () => {
        if (!current()) return;
        key = request.result as CryptoKey | undefined;
        if (!key && createWith) {
          store.add(createWith, session);
          key = createWith;
        }
      };
      transaction.onabort = () => reject(transaction.error);
      transaction.oncomplete = () => resolve(key);
    });
  } finally {
    db.close();
  }
}

function encode(bytes: Uint8Array) {
  return btoa(Array.from(bytes, byte => String.fromCharCode(byte)).join(""));
}

function decode(value: string) {
  return Uint8Array.from(atob(value), character => character.charCodeAt(0));
}

function cipherParams(slot: string, iv: Uint8Array<ArrayBuffer>): AesGcmParams {
  return { name: "AES-GCM", iv, additionalData: new TextEncoder().encode(slot) };
}

export async function sealReceiptDraft(session: string, slot: string, serialized: string, current: () => boolean): Promise<ReceiptCiphertext> {
  const key = await sessionKey(session, undefined, current) ?? await sessionKey(session,
    await crypto.subtle.generateKey({ name: "AES-GCM", length: 256 }, false, ["encrypt", "decrypt"]), current);
  if (!key || !current()) throw new Error("Receipt draft session ended");
  const iv = crypto.getRandomValues(new Uint8Array(12));
  const data = await crypto.subtle.encrypt(cipherParams(slot, iv), key, new TextEncoder().encode(serialized));
  return { version: 2, iv: encode(iv), data: encode(new Uint8Array(data)) };
}

export async function openReceiptDraft(session: string, slot: string, envelope: ReceiptCiphertext) {
  const key = await sessionKey(session);
  const iv = decode(envelope.iv);
  if (!key || iv.length !== 12) throw new Error("Receipt draft cannot be unlocked");
  const data = await crypto.subtle.decrypt(cipherParams(slot, iv), key, decode(envelope.data));
  return new TextDecoder().decode(data);
}

export async function removeReceiptDraftKey(session: string) {
  const db = await openKeys();
  try {
    await new Promise<void>((resolve, reject) => {
      const transaction = db.transaction(sessions, "readwrite");
      transaction.objectStore(sessions).delete(session);
      transaction.onabort = () => reject(transaction.error);
      transaction.oncomplete = () => resolve();
    });
  } finally {
    db.close();
  }
}
