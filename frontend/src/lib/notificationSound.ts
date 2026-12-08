import { useSyncExternalStore } from "react";
import soundUrl from "../assets/notification-sound.mp3?url&no-inline";
import type { Id, Notification } from "../types";

const changeEvent = "platforma:notification-sound";
let context: AudioContext | null = null;
let decodedSound: Promise<AudioBuffer> | null = null;

function preferenceKey(userId: Id) {
  return `platforma:notification-sound:${userId}`;
}

function subscribe(listener: () => void) {
  window.addEventListener(changeEvent, listener);
  window.addEventListener("storage", listener);
  return () => {
    window.removeEventListener(changeEvent, listener);
    window.removeEventListener("storage", listener);
  };
}

export function useNotificationSoundPreference(userId?: Id) {
  return useSyncExternalStore(subscribe, () => {
    try { return Boolean(userId && localStorage.getItem(preferenceKey(userId)) === "on"); }
    catch { return false; }
  }, () => false);
}

export function setNotificationSoundPreference(userId: Id, enabled: boolean) {
  localStorage.setItem(preferenceKey(userId), enabled ? "on" : "off");
  window.dispatchEvent(new Event(changeEvent));
}

function loadSound(audio: AudioContext) {
  return decodedSound ??= fetch(soundUrl)
    .then(response => {
      if (!response.ok) throw new Error("Notification audio failed to load");
      return response.arrayBuffer();
    })
    .then(data => audio.decodeAudioData(data))
    .catch(error => {
      decodedSound = null;
      throw error;
    });
}

export async function unlockNotificationSound() {
  if (!context || context.state === "closed") context = new AudioContext();
  const audio = context;
  if (audio.state !== "running") await audio.resume();
  if (audio.state !== "running") return false;
  await loadSound(audio);
  return audio.state === "running";
}

export async function playNotificationSound(canPlay = () => true) {
  const audio = context;
  if (!audio || audio.state !== "running") return false;
  const buffer = await loadSound(audio);
  if (!canPlay() || audio.state !== "running") return false;
  const source = audio.createBufferSource();
  source.buffer = buffer;
  source.connect(audio.destination);
  source.onended = () => source.disconnect();
  source.start();
  return true;
}

export async function playNotificationArrivalBatch(key: string, items: Notification[], canPlay: () => boolean) {
  const play = async () => {
    if (!canPlay()) return;
    const played: unknown = JSON.parse(localStorage.getItem(key) || "[]");
    if (!Array.isArray(played)) return;
    const known = new Set(played);
    const fresh = items.filter(item => !known.has(String(item.id)));
    if (!fresh.length || !await playNotificationSound(canPlay)) return;
    localStorage.setItem(key, JSON.stringify([...played, ...fresh.map(item => String(item.id))].slice(-200)));
  };
  try {
    // Keep the tab lock through playback startup so another tab can see the receipt.
    if (navigator.locks) await navigator.locks.request(key, play);
    else await play();
  } catch { /* Audio and storage restrictions must not interrupt receipt. */ }
}
