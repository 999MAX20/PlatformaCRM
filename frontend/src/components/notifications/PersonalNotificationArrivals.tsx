import { useQuery, useQueryClient } from "@tanstack/react-query";
import { useEffect, useRef, useState } from "react";
import { useNavigate } from "react-router";
import { notificationsApi } from "../../api/notifications";
import { subscribePersonalEvents } from "../../api/announcementEvents";
import { normalizeAppError } from "../../api/appError";
import { collectArrivals, reconcileArrivalQueue } from "../../lib/notificationArrivals";
import { useNotificationCardsPreference } from "../../lib/notificationCards";
import { invalidateNotificationReceipts } from "../../lib/notificationCache";
import { playNotificationArrivalBatch, unlockNotificationSound, useNotificationSoundPreference } from "../../lib/notificationSound";
import { realtimeIntervals } from "../../lib/realtime";
import type { Id, Notification } from "../../types";
import { NotificationInspector } from "../../features/notifications/NotificationInspector";
import { NotificationPortal } from "./NotificationHost";
import { PersonalArrivalCard } from "./PersonalArrivalCard";

// Parent keys this component by account + business. Baselines never cross scopes.
export function PersonalNotificationArrivals({ userId, businessId }: { userId: Id; businessId: Id }) {
  const cache = useQueryClient();
  const navigate = useNavigate();
  const seen = useRef<Set<string> | null>(null);
  const [queue, setQueue] = useState<Notification[]>([]);
  const [selected, setSelected] = useState<Id | null>(null);
  const cardsEnabled = useNotificationCardsPreference(userId, businessId);
  const soundEnabled = useNotificationSoundPreference(userId);
  const snapshot = useQuery({
    queryKey: ["notifications", "arrivals", businessId, userId],
    queryFn: ({ signal }) => notificationsApi.personalSnapshot(businessId, signal),
    refetchInterval: realtimeIntervals.notificationsMs,
    refetchOnWindowFocus: "always", refetchOnMount: "always", retry: false,
  });
  useEffect(() => subscribePersonalEvents(businessId, {
    invalidate: () => invalidateNotificationReceipts(cache),
    forbidden: async () => { setQueue([]); setSelected(null); await invalidateNotificationReceipts(cache); },
  }), [businessId, cache]);
  useEffect(() => {
    if (!soundEnabled) return;
    const unlock = () => { void unlockNotificationSound().catch(() => undefined); };
    window.addEventListener("pointerdown", unlock); window.addEventListener("keydown", unlock);
    return () => { window.removeEventListener("pointerdown", unlock); window.removeEventListener("keydown", unlock); };
  }, [soundEnabled]);
  useEffect(() => {
    if (!cardsEnabled) setQueue([]);
  }, [cardsEnabled]);
  useEffect(() => {
    if (snapshot.isError && ["permission", "authentication"].includes(normalizeAppError(snapshot.error).category)) {
      setQueue([]); setSelected(null);
    }
  }, [snapshot.isError, snapshot.error]);
  useEffect(() => {
    if (!snapshot.isFetchedAfterMount || !snapshot.data || snapshot.isError) return;
    const { seen: next, fresh } = collectArrivals(seen.current, snapshot.data);
    seen.current = next;
    setQueue(previous => cardsEnabled ? reconcileArrivalQueue(previous, fresh, snapshot.data) : []);
    if (fresh.length) {
      void cache.invalidateQueries({ queryKey: ["notifications-summary"] });
      void cache.invalidateQueries({ queryKey: ["notifications"], predicate: query => query.queryKey[1] !== "arrivals" });
    }
    if (!fresh.length || !soundEnabled) return;
    const key = `platforma:notification-sound-seen:${userId}:${businessId}`;
    let cancelled = false;
    void playNotificationArrivalBatch(key, fresh, () => !cancelled);
    return () => { cancelled = true; };
  }, [snapshot.data, snapshot.isFetchedAfterMount, snapshot.isError, cardsEnabled, soundEnabled, userId, businessId, cache]);
  function dismiss(id: Id) { setQueue(items => items.filter(item => item.id !== id)); }
  function open(item: Notification) {
    dismiss(item.id);
    if (item.kind === "announcement" || !item.action_url) { setSelected(item.id); return; }
    // A failed read receipt must not prevent opening the actual work item.
    void notificationsApi.markRead(item.id, businessId).then(() => invalidateNotificationReceipts(cache)).catch(() => undefined);
    const url = item.action_url.startsWith("/app/") ? item.action_url : `/app${item.action_url}`;
    navigate(url);
  }
  return <>
    <NotificationPortal group="arrivals">{cardsEnabled && queue.map(item =>
      <PersonalArrivalCard key={item.id} item={item} onDismiss={() => dismiss(item.id)} onOpen={() => open(item)} />)}</NotificationPortal>
    {selected ? <NotificationInspector key={selected} id={selected} business={businessId} onClose={() => setSelected(null)} /> : null}
  </>;
}
