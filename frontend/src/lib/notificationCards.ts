import { useSyncExternalStore } from "react";
import type { Id } from "../types";

const changeEvent = "platforma:notification-cards";
const sessionPreferences = new Map<string, boolean>();
const key = (user: Id, business: Id) => `platforma:notification-cards:${user}:${business}`;
function subscribe(listener: () => void) {
  const stored = (event: StorageEvent) => { if (event.key) sessionPreferences.delete(event.key); else sessionPreferences.clear(); listener(); };
  window.addEventListener(changeEvent, listener);
  window.addEventListener("storage", stored);
  return () => { window.removeEventListener(changeEvent, listener); window.removeEventListener("storage", stored); };
}
export function useNotificationCardsPreference(user?: Id, business?: Id) {
  return useSyncExternalStore(subscribe, () => {
    if (user && business && sessionPreferences.has(key(user, business))) return sessionPreferences.get(key(user, business))!;
    try { return Boolean(user && business && localStorage.getItem(key(user, business)) !== "off"); }
    catch { return true; }
  }, () => false);
}
export function setNotificationCardsPreference(user: Id, business: Id, enabled: boolean) {
  sessionPreferences.set(key(user, business), enabled);
  try { localStorage.setItem(key(user, business), enabled ? "on" : "off"); }
  catch { /* Restricted storage still allows a session-only preference. */ }
  window.dispatchEvent(new Event(changeEvent));
}
