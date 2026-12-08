import { useCallback, useEffect, useRef, useState } from "react";
import { LoaderCircle, Square, Volume2 } from "lucide-react";
import { aiConversationsApi } from "../../api/aiConversations";
import { useNotification } from "../../components/notifications/NotificationProvider";
import { useI18n } from "../../lib/i18n";
import type { Id } from "../../types";

let stopActiveSpeech: (() => void) | undefined;

export function FormyCloudSpeak({ conversation, turn }: { conversation: string; turn: Id }) {
  const { t } = useI18n();
  const notify = useNotification();
  const [state, setState] = useState<"idle" | "loading" | "playing">("idle");
  const pending = useRef<AbortController | null>(null);
  const playing = useRef<HTMLAudioElement | null>(null);
  const url = useRef<string | null>(null);

  const stop = useCallback((updateState = true) => {
    if (stopActiveSpeech === stop) stopActiveSpeech = undefined;
    pending.current?.abort();
    pending.current = null;
    const audio = playing.current;
    playing.current = null;
    audio?.pause();
    if (updateState) setState("idle");
  }, []);

  useEffect(() => () => {
    stop(false);
    if (url.current) URL.revokeObjectURL(url.current);
    url.current = null;
  }, [stop]);

  async function toggle() {
    if (pending.current || playing.current) {
      stop();
      return;
    }

    stopActiveSpeech?.();
    stopActiveSpeech = stop;
    const controller = new AbortController();
    pending.current = controller;
    setState("loading");
    let audio: HTMLAudioElement | null = null;
    try {
      if (!url.current) {
        const wav = await aiConversationsApi.speak(conversation, turn, controller.signal);
        if (controller.signal.aborted) return;
        url.current = URL.createObjectURL(wav);
      }
      audio = new Audio(url.current);
      playing.current = audio;
      const thisPlayback = audio;
      function finish(error: boolean) {
        if (playing.current !== thisPlayback) return;
        stop();
        if (error) notify({ message: t("voice.speakUnavailable"), tone: "danger" });
      }
      audio.onended = () => finish(false);
      audio.onerror = () => finish(true);
      await audio.play();
      if (playing.current === audio) setState("playing");
    } catch {
      if (!controller.signal.aborted && (!audio || playing.current === audio)) {
        stop();
        notify({ message: t("voice.speakUnavailable"), tone: "danger" });
      }
    } finally {
      if (pending.current === controller) pending.current = null;
    }
  }

  const label = t(state === "idle" ? "voice.speakAnswer" : "voice.stopSpeaking");
  const Icon = state === "loading" ? LoaderCircle : state === "playing" ? Square : Volume2;
  return <button type="button" className="formy-speak-icon platforma-focus-ring" aria-label={label} title={label}
    aria-busy={state === "loading"} onClick={() => { void toggle(); }}>
    <Icon size={15} className={state === "loading" ? "motion-safe:animate-spin" : undefined} aria-hidden="true" />
  </button>;
}
