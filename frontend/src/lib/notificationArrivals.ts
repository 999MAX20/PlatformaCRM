import type { Notification } from "../types";

/** IDs, rather than a count or timestamp, preserve simultaneous and delayed events. */
export function collectArrivals(seen: Set<string> | null, items: Notification[]) {
  const fresh = seen ? items.filter(item => !item.read_at && !seen.has(String(item.id))) : [];
  const next = new Set(seen || []);
  for (const item of items) next.add(String(item.id));
  return { seen: next, fresh };
}

export function reconcileArrivalQueue(queue: Notification[], fresh: Notification[], snapshot: Notification[]) {
  const unread = new Map(snapshot.filter(item => !item.read_at).map(item => [String(item.id), item]));
  return [...new Map([...queue, ...fresh].map(item => [String(item.id), item])).keys()]
    .flatMap(id => unread.has(id) ? [unread.get(id)!] : []);
}
