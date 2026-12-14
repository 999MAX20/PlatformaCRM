import { useEffect, useId, useLayoutEffect, useRef, useState } from "react";
import type { CSSProperties, PointerEvent as ReactPointerEvent } from "react";
import { createPortal } from "react-dom";
import { useQuery } from "@tanstack/react-query";
import { useLocation } from "react-router";
import { MessageCircle, Mic, X } from "lucide-react";
import { speechApi } from "../../api/speech";
import { useI18n } from "../../lib/i18n";
import { ErrorState } from "../../components/ui/StateViews";
import { Button } from "../../components/ui/Button";
import type { Id } from "../../types";
import { VoicePanel, type FormyActivity } from "./VoicePanel";
import { FormyDrawerMascot } from "./FormyDrawerMascot";
import { formyWorkspaceCopy } from "./formyWorkspace";
import { useFormyPlacement } from "./useFormyPlacement";
import { prepareVoiceAudio, type VoiceAudio } from "./audio";
import type { voiceCardContext } from "./context";
import { currentGuideDialog } from "./pageGuideContext";
import "./formy-floating.css";

type Mode = "chat" | "voice";
type Position = { x: number; y: number };

const activityLabels = {
  recording: "voice.listening",
  transcribing: "voice.transcribing",
  working: "voice.formyThinking",
  failed: "voice.mascotFailed",
  review: "voice.mascotReview",
  clarify: "voice.mascotClarify",
  ready: "voice.mascotReady",
} as const;

function savedPosition(key: string): Position {
  try {
    const position = JSON.parse(localStorage.getItem(key) || "null");
    if (position && Number.isFinite(position.x) && Number.isFinite(position.y)) return position;
  } catch { /* Position storage is optional. */ }
  return { x: window.innerWidth - 176, y: window.innerHeight * .54 };
}

function viewportPosition(x: number, y: number): Position {
  return {
    x: Math.max(8, Math.min(x, window.innerWidth - 160)),
    y: Math.max(8, Math.min(y, window.innerHeight)),
  };
}

export function FloatingFormy({ dockId, userId, businessId, currentEntity, currentBranch, onDismiss }: {
  dockId: string; userId: Id; businessId: Id; currentEntity?: ReturnType<typeof voiceCardContext>; currentBranch?: number;
  onDismiss?: () => void;
}) {
  const { t, language } = useI18n();
  const { key: locationKey } = useLocation();
  const id = useId();
  const [portalHost] = useState(() => document.createElement("div"));
  const [mode, setMode] = useState<Mode | null>(null);
  const [expanded, setExpanded] = useState(false);
  const docked = Boolean(mode && expanded);

  useLayoutEffect(() => () => portalHost.remove(), [portalHost]);
  useLayoutEffect(() => {
    let watched: HTMLElement | undefined;
    const resize = new ResizeObserver(attach);
    function attach() {
      const dialog = currentGuideDialog();
      if (watched !== dialog) {
        resize.disconnect();
        if (dialog) resize.observe(dialog);
        watched = dialog;
      }
      // Keep the existing modal focus scope for field help when there is a
      // separate strip of space. Otherwise keep the conversation mounted but hidden.
      const space = dialog ? Math.floor(document.documentElement.clientWidth - dialog.getBoundingClientRect().right - 12) : 0;
      const alongside = docked && dialog && space >= 256 && !dialog.closest(".formy-follow-up-backdrop");
      const parent = alongside && dialog ? dialog : document.body;
      portalHost.hidden = Boolean(dialog && !alongside);
      if (alongside) portalHost.style.setProperty("--formy-beside-dialog", space + "px");
      else portalHost.style.removeProperty("--formy-beside-dialog");
      if (portalHost.parentElement !== parent) parent.append(portalHost);
    }
    attach();
    const observer = new MutationObserver(attach);
    observer.observe(document.body, { childList: true });
    window.addEventListener("resize", attach);
    return () => { observer.disconnect(); resize.disconnect(); window.removeEventListener("resize", attach); };
  }, [portalHost, docked]);
  const [loaded, setLoaded] = useState(false);
  const [keyboard, setKeyboard] = useState(false);
  const [voiceRequest, setVoiceRequest] = useState<{ scope: string; checking: boolean } | null>(null);
  const voiceRequested = voiceRequest?.scope === locationKey;
  const checkingSpeech = voiceRequested && voiceRequest.checking;
  const pendingVoice = useRef<VoiceAudio | undefined>(undefined);
  const positionKey = `formy-position:v1:${userId}:${businessId}`;
  const [position, setPosition] = useState(() => savedPosition(positionKey));
  const [activity, setActivity] = useState<FormyActivity | null>(null);
  const [seenResult, setSeenResult] = useState("");
  const [drawerReply, setDrawerReply] = useState("");
  const requestedTarget = useRef<string | undefined>(undefined);
  const dock = useRef<HTMLDivElement>(null);
  const pet = useRef<HTMLButtonElement>(null);
  const art = useRef<HTMLSpanElement>(null);
  const panel = useRef<HTMLElement>(null);
  const compactByChoice = useRef(false);
  useFormyPlacement(dock, position, docked, Boolean(mode));
  const drag = useRef<{ x: number; y: number; start: Position; next?: Position } | null>(null);
  const ignoreClick = useRef(false);

  const status = useQuery({ queryKey: ["voice-status", userId, businessId], queryFn: () => speechApi.status(businessId),
    enabled: loaded, networkMode: "always", retry: false });
  function takeVoiceAudio() {
    const input = pendingVoice.current;
    pendingVoice.current = undefined;
    setVoiceRequest(null);
    return input;
  }
  function cancelVoiceRequest() { takeVoiceAudio()?.close(); }
  useLayoutEffect(() => {
    setVoiceRequest(current => current?.scope === locationKey ? current : null);
    return () => {
      pendingVoice.current?.close();
      pendingVoice.current = undefined;
    };
  }, [locationKey]);
  useEffect(() => {
    if (voiceRequested && !checkingSpeech && status.isError) cancelVoiceRequest();
  }, [voiceRequested, checkingSpeech, status.isError]);
  function requestVoice() {
    // Resume inside the click, before checking readiness or mounting the recorder.
    pendingVoice.current?.close();
    const knownBatch = status.data?.ready && !status.data.realtime_ready;
    pendingVoice.current = prepareVoiceAudio(knownBatch ? undefined : 16000);
    const request = { scope: locationKey, checking: true };
    setVoiceRequest(request);
    void status.refetch({ cancelRefetch: false }).then(() => {
      setVoiceRequest(current => current === request ? { ...request, checking: false } : current);
    });
  }
  function show(next: Mode, target?: string) {
    requestedTarget.current = target;
    setLoaded(true);
    if (next === "voice") {
      setExpanded(false);
      requestVoice();
    } else cancelVoiceRequest();
    setMode(next);
    window.dispatchEvent(new CustomEvent("formy-open", { detail: dockId }));
  }
  function collapse() {
    cancelVoiceRequest();
    setMode(null);
  }
  function closeWithFocus() {
    collapse();
    requestAnimationFrame(() => pet.current?.focus({ preventScroll: true }));
  }
  function focusComposer() {
    requestAnimationFrame(() => {
      const input = panel.current?.querySelector<HTMLElement>("textarea, .formy-live-controls button, .formy-live-composer button");
      (input ?? pet.current)?.focus({ preventScroll: true });
    });
  }
  function minimize() {
    compactByChoice.current = true;
    setExpanded(false);
    focusComposer();
  }
  function expand() {
    compactByChoice.current = false;
    setExpanded(true);
    focusComposer();
  }
  useEffect(() => {
    const markKeyboard = (event: KeyboardEvent) => { if (event.key === "Tab") setKeyboard(true); };
    const markPointer = () => setKeyboard(false);
    document.addEventListener("keydown", markKeyboard, true);
    document.addEventListener("pointerdown", markPointer, true);
    return () => {
      document.removeEventListener("keydown", markKeyboard, true);
      document.removeEventListener("pointerdown", markPointer, true);
    };
  }, []);
  useEffect(() => {
    if (mode !== "chat") return;
    const frame = requestAnimationFrame(() => {
      const target = requestedTarget.current;
      requestedTarget.current = undefined;
      const result = target ? panel.current?.querySelector<HTMLElement>(`[data-formy-activity-target="${CSS.escape(target)}"]`) : null;
      if (result) {
        result.scrollIntoView({ block: "nearest" });
        result.focus({ preventScroll: true });
      } else {
        panel.current?.querySelector("textarea")?.focus({ preventScroll: true });
      }
    });
    return () => cancelAnimationFrame(frame);
  }, [mode, status.data]);
  const readyTarget = activity?.kind === "ready" ? activity.target : "";
  useEffect(() => {
    if (!mode || !readyTarget || readyTarget === seenResult) return;
    if (docked) setDrawerReply(readyTarget);
    setSeenResult(readyTarget);
  }, [mode, docked, readyTarget, seenResult]);
  useEffect(() => {
    if (!drawerReply) return;
    const timer = window.setTimeout(() => setDrawerReply(""), 720);
    return () => window.clearTimeout(timer);
  }, [drawerReply]);
  const notice = activity && (activity.kind !== "ready" || activity.target !== seenResult) ? activity : null;
  const pose = activity?.kind === "recording" ? "listening"
    : activity?.kind === "working" || activity?.kind === "transcribing" ? "thinking"
      : notice?.kind === "ready" || (docked && drawerReply && readyTarget === drawerReply) ? "ready" : undefined;
  useEffect(() => {
    function outside(event: PointerEvent) {
      if (!(event.target instanceof Element) || dock.current?.contains(event.target) || docked) return;
      if (document.querySelector(".formy-follow-up-backdrop")) return;
      if (!event.target.closest(".platforma-notification-viewport")) collapse();
    }
    function another(event: Event) {
      if ((event as CustomEvent<string>).detail !== dockId) collapse();
    }
    document.addEventListener("pointerdown", outside);
    window.addEventListener("formy-open", another);
    return () => {
      document.removeEventListener("pointerdown", outside);
      window.removeEventListener("formy-open", another);
    };
  }, [dockId, docked]);
  useEffect(() => {
    const image = art.current;
    const anchor = pet.current;
    if (!image || !anchor || pose || mode) return;
    let head = 0, goal = 0, wait = 0, step = 0;
    const reduced = window.matchMedia("(prefers-reduced-motion: reduce)");
    function advance() {
      head += Math.sign(goal - head);
      image!.dataset.head = String(head);
      if (head !== goal) step = window.setTimeout(advance, 65);
    }
    function aim(next: number) {
      if (next === goal) return;
      goal = next;
      window.clearTimeout(wait);
      window.clearTimeout(step);
      wait = window.setTimeout(advance, next ? 160 : 45);
    }
    function reset() {
      image!.style.removeProperty("--eye-x");
      image!.style.removeProperty("--eye-y");
      aim(0);
    }
    function track(event: PointerEvent) {
      if (event.pointerType !== "mouse" || drag.current || reduced.matches) return;
      const box = anchor!.getBoundingClientRect();
      const dx = event.clientX - box.left - box.width / 2;
      const dy = event.clientY - box.top - box.height / 2;
      if (Math.hypot(dx, dy) > 300) { reset(); return; }
      const offset = (distance: number) => Math.max(-5, Math.min(5, distance / 25)) + "px";
      image!.style.setProperty("--eye-x", offset(dx));
      image!.style.setProperty("--eye-y", offset(dy));
      aim(Math.abs(dx) > 48 && Math.abs(dx) > Math.abs(dy) * .72 ? Math.sign(dx) * 2 : 0);
    }
    document.addEventListener("pointermove", track);
    document.documentElement.addEventListener("pointerleave", reset);
    window.addEventListener("blur", reset);
    return () => {
      document.removeEventListener("pointermove", track);
      document.documentElement.removeEventListener("pointerleave", reset);
      window.removeEventListener("blur", reset);
      window.clearTimeout(wait);
      window.clearTimeout(step);
      image.dataset.head = "0";
      image.style.removeProperty("--eye-x");
      image.style.removeProperty("--eye-y");
    };
  }, [mode, pose]);
  function visiblePosition() {
    const bounds = dock.current?.getBoundingClientRect();
    return bounds ? { x: bounds.left, y: bounds.top } : position;
  }
  function beginDrag(event: ReactPointerEvent<HTMLButtonElement>) {
    if (event.button !== 0) return;
    ignoreClick.current = false;
    drag.current = { x: event.clientX, y: event.clientY, start: visiblePosition() };
    event.currentTarget.setPointerCapture(event.pointerId);
  }
  function moveDrag(event: ReactPointerEvent<HTMLButtonElement>) {
    const cursor = drag.current;
    if (!cursor) return;
    const dx = event.clientX - cursor.x, dy = event.clientY - cursor.y;
    if (!cursor.next && Math.hypot(dx, dy) < 5) return;
    cursor.next = viewportPosition(cursor.start.x + dx, cursor.start.y + dy);
    setPosition(cursor.next);
  }
  function rememberPosition(next: Position) {
    setPosition(next);
    try { localStorage.setItem(positionKey, JSON.stringify(next)); } catch { /* Position storage is optional. */ }
  }
  function endDrag() {
    const next = drag.current?.next;
    ignoreClick.current = Boolean(next);
    if (next) rememberPosition(next);
    drag.current = null;
  }
  return createPortal(
    <div id={dockId} ref={dock} className="formy-dock" data-mode={mode ?? undefined} data-placement={docked ? "drawer" : "anchor"} data-keyboard={keyboard}
      data-activity={activity?.kind}
      style={{ "--formy-x": position.x + "px", "--formy-y": position.y + "px" } as CSSProperties}
      onKeyDown={event => {
        if (event.defaultPrevented || !event.currentTarget.contains(event.target as Node)) return;
        if (event.key !== "Escape" || (!mode && !onDismiss)) return;
        event.preventDefault(); event.stopPropagation();
        if (mode) closeWithFocus();
        else onDismiss?.();
      }}>
      <button ref={pet} type="button" className="formy-pet platforma-focus-ring" aria-label={t("voice.formy")} aria-expanded={Boolean(mode)} aria-controls={id}
        aria-hidden={docked || undefined} tabIndex={docked ? -1 : undefined}
        onPointerDown={beginDrag} onPointerMove={moveDrag} onPointerUp={endDrag} onPointerCancel={endDrag} onLostPointerCapture={() => { if (drag.current) endDrag(); }}
        onPointerEnter={event => {
          if (event.pointerType === "mouse" && !mode && !pose && !window.matchMedia("(prefers-reduced-motion: reduce)").matches) {
            art.current?.animate([{ translate: "0 0" }, { translate: "0 -8px" }, { translate: "0 0" }], { duration: 380, easing: "ease-out" });
          }
        }}
        onClick={event => {
          if (ignoreClick.current && event.detail) return;
          if (!mode) show("chat", notice?.target);
          else panel.current?.querySelector("textarea")?.focus({ preventScroll: true });
        }}
        onKeyDown={event => {
          const shifts: Record<string, [number, number]> = { ArrowLeft: [-16, 0], ArrowRight: [16, 0], ArrowUp: [0, -16], ArrowDown: [0, 16] };
          const shift = shifts[event.key];
          if (shift) {
            event.preventDefault();
            const visible = visiblePosition();
            rememberPosition(viewportPosition(visible.x + shift[0], visible.y + shift[1]));
          }
        }}><span ref={art} aria-hidden="true" className="formy-dock-art" data-head="0" data-pose={pose}><span className="formy-dock-eyes" /></span></button>
      {onDismiss && !docked && <Button type="button" size="icon" variant="ghost" className="formy-dock-close"
        aria-label={t("common.close")} title={t("common.close")} onClick={onDismiss}><X size={17} aria-hidden="true" /></Button>}
      <span className="sr-only" role="status">{!mode && notice ? t(activityLabels[notice.kind]) : ""}</span>
      {!mode && <div className="formy-dock-quick">
        {notice && <button type="button" className="formy-dock-status platforma-focus-ring"
          onClick={() => show("chat", notice.target)}><span aria-hidden="true" />{t(activityLabels[notice.kind])}</button>}
        <div className="formy-dock-toolbar" role="group" aria-label={t("voice.formy")}>
          <Button size="icon" variant="ghost" aria-label={formyWorkspaceCopy[language].textChat} title={formyWorkspaceCopy[language].textChat}
            onClick={() => { setExpanded(false); compactByChoice.current = false; show("chat"); }}><MessageCircle size={18} aria-hidden="true" /></Button>
          <Button size="icon" variant="ghost" aria-label={t("voice.record")} title={t("voice.record")} onClick={() => show("voice")}><Mic size={18} aria-hidden="true" /></Button>
        </div>
      </div>}
      <section ref={panel} className="formy-dock-panel" id={id} role="dialog" aria-modal="false"
        aria-label={t("voice.formy")} hidden={!mode}>
        {loaded && <div className="formy-dock-content" hidden={!mode}>
          {status.error && !status.isFetching && <div className="formy-voice-notice">
            <ErrorState inFlow error={status.error} title={t("voice.speechStatusFailed")} message={t("voice.unavailable")} action={<Button
              onClick={() => { if (mode === "voice") requestVoice(); else void status.refetch(); }}
            >{t("common.retry")}</Button>} />
          </div>}
          <VoicePanel userId={userId} status={status.data ?? { business: businessId }} currentEntity={currentEntity} currentBranch={currentBranch}
            floating={{ active: Boolean(mode), docked, showMicrophone: mode === "voice" || docked, voiceRequested,
              checkingSpeech, speechStatusFailed: status.isError, takeVoiceAudio, requestVoice, cancelVoiceRequest,
              onClose: closeWithFocus, onMinimize: minimize, onExpand: expand,
              onSend: () => { if (!compactByChoice.current) setExpanded(true); }, onActivity: setActivity }} />
        </div>}
      </section>
      {docked && <FormyDrawerMascot panel={panel} pose={pose} />}
    </div>,
    portalHost,
  );
}
