import { lazy, Suspense, useEffect, useId, useRef, useState } from "react";
import { createPortal } from "react-dom";
import { useLocation } from "react-router";
import { X } from "lucide-react";
import { Button } from "../../components/ui/Button";
import { LoadingState } from "../../components/ui/StateViews";
import { useAuth } from "../auth/AuthProvider";
import { useActiveBusiness } from "../../hooks/useBusiness";
import { canOpenFormy } from "../../lib/permissions";
import { useI18n } from "../../lib/i18n";
import { useVoicePreferences } from "./useVoicePreferences";
import type { Id } from "../../types";
import { voiceBranchContext, voiceCardContext } from "./context";
import "./formy.css";

const FloatingFormy = lazy(() => import("./FloatingFormy").then(module => ({ default: module.FloatingFormy })));
const FormyWindowContent = lazy(() => import("./FormyWindowContent").then(module => ({ default: module.FormyWindowContent })));
export function VoiceAssistantTrigger({ currentEntity, label, initialConversation, floating }: { currentEntity?: ReturnType<typeof voiceCardContext>; label?: string; initialConversation?: string; floating?: boolean } = {}) {
  const { user } = useAuth(); const { business } = useActiveBusiness(); const location = useLocation();
  if (!user || !business || !canOpenFormy(user, business)) return null;
  const reference = currentEntity || voiceCardContext(location.pathname, location.search);
  const card = JSON.stringify(reference);
  const branch = voiceBranchContext(location.pathname, location.search);
  const scope = floating ? "floating" : `${location.pathname}:${card}:${branch}:${initialConversation ?? "resume"}`;
  return <ScopedTrigger key={`${user.id}:${business.id}:${scope}`} userId={user.id} businessId={business.id} currentEntity={reference} currentBranch={branch} label={label} initialConversation={initialConversation} floating={floating} />;
}
function ScopedTrigger({ userId, businessId, currentEntity, currentBranch, label, initialConversation, floating }: { userId: Id; businessId: Id; currentEntity?: ReturnType<typeof voiceCardContext>; currentBranch?: number; label?: string; initialConversation?: string; floating?: boolean }) {
  const panelId = useId();
  const { pathname } = useLocation();
  const { t } = useI18n(); const { preferences } = useVoicePreferences(userId); const [open, setOpen] = useState(false);
  const button = useRef<HTMLButtonElement>(null);
  const closeButton = useRef<HTMLButtonElement>(null);
  const panel = useRef<HTMLElement>(null);
  const [portalRoot, setPortalRoot] = useState<HTMLElement | null>(null);
  const close = () => { setOpen(false); button.current?.focus(); };
  useEffect(() => {
    if (floating && pathname === "/app/voice/history") setOpen(false);
  }, [floating, pathname]);
  useEffect(() => {
    const anotherOpened = (event: Event) => { if ((event as CustomEvent<string>).detail !== panelId) setOpen(false); };
    window.addEventListener("formy-open", anotherOpened);
    return () => window.removeEventListener("formy-open", anotherOpened);
  }, [panelId]);
  useEffect(() => {
    if (!open) return;
    closeButton.current?.focus({ preventScroll: true });
  }, [open]);
  if (!preferences.visible && !label) return null;
  return <><Button ref={button} variant={label ? "primary" : "ghost"} size={label ? "md" : "icon"} className="min-h-11 min-w-11" aria-label={label || t("voice.formy")} title={label || t("voice.formy")} data-formy-launcher={floating || undefined} aria-expanded={open} aria-controls={open ? panelId : undefined}
    onClick={() => {
      if (open) { close(); return; }
      if (!floating) setPortalRoot(button.current?.closest<HTMLElement>('[role="dialog"][aria-modal="true"]') || document.body);
      window.dispatchEvent(new CustomEvent("formy-open", { detail: panelId })); setOpen(true);
    }}><span className="formy-launcher-mark" aria-hidden="true" />{label}</Button>
    {open && floating && <Suspense fallback={null}><FloatingFormy dockId={panelId} userId={userId} businessId={businessId} currentEntity={currentEntity} currentBranch={currentBranch} onDismiss={close} /></Suspense>}
    {open && !floating && portalRoot && createPortal(<aside ref={panel} id={panelId} role="dialog" aria-modal="false" aria-label={t("voice.formy")}
      className="formy-window flex flex-col overflow-hidden rounded-card border border-platforma-border bg-surface-card shadow-premium"
      onKeyDown={event => { if (event.key === "Escape" && !event.defaultPrevented) { event.preventDefault(); event.stopPropagation(); close(); } }}>
      <header className="flex min-h-14 shrink-0 items-center justify-between gap-3 border-b border-platforma-border px-4"><h2 className="text-base font-semibold">{t("voice.formy")}</h2>
        <Button ref={closeButton} size="icon" variant="ghost" className="min-h-11 min-w-11" aria-label={t("common.close")} onClick={close}><X size={18} aria-hidden="true" /></Button></header>
      <div className="min-h-0 overflow-y-auto overscroll-contain px-4 py-3">
      <Suspense fallback={<LoadingState />}><FormyWindowContent panel={panel} userId={userId} businessId={businessId} currentEntity={currentEntity} currentBranch={currentBranch} initialConversation={initialConversation} /></Suspense>
      </div>
    </aside>, portalRoot)}</>;
}
