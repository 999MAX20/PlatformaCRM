import { createContext, useContext, useLayoutEffect, useState, type ReactNode } from "react";
import { createPortal } from "react-dom";
import { NotificationCard } from "./NotificationCard";
import { createNotificationLayout, notificationGroups, NotificationLayoutContext, type NotificationGroup } from "./notificationLayout";

const HostContext = createContext<Record<NotificationGroup, HTMLElement> | null>(null);
const ConnectionNoticeContext = createContext({ unavailable: false, setUnavailable: (_value: boolean) => {} });

export function useConnectionNoticeState() {
  return useContext(ConnectionNoticeContext);
}

export function useNotificationHost() {
  return useContext(HostContext);
}

export function NotificationHost({ children }: { children: ReactNode }) {
  const [unavailable, setUnavailable] = useState(false);
  const [host] = useState(() => {
    const root = document.createElement("div");
    root.className = "platforma-notification-viewport";
    const stack = document.createElement("div");
    stack.className = "platforma-notification-host";
    stack.dataset.testid = "notification-host";
    root.append(stack);
    const groups = {} as Record<NotificationGroup, HTMLElement>;
    for (const group of notificationGroups) {
      const node = document.createElement("div");
      node.className = "platforma-notification-group";
      node.dataset.notificationGroup = group;
      stack.append(node);
      groups[group] = node;
    }
    return { root, groups, layout: createNotificationLayout(stack) };
  });

  useLayoutEffect(() => {
    const stopLayout = host.layout.start();
    let navigation: HTMLElement | null = null;
    let actions: HTMLElement | null = null;
    const resize = new ResizeObserver(position);
    function updateClearance() {
      const navClearance = navigation?.getClientRects().length
        ? Math.max(0, window.innerHeight - navigation.getBoundingClientRect().top) : 0;
      const bounds = navClearance ? actions?.getBoundingClientRect() : undefined;
      const actionClearance = bounds && bounds.bottom > 0 ? Math.max(0, window.innerHeight - Math.max(0, bounds.top)) : 0;
      host.root.style.setProperty("--notification-nav-clearance", `${Math.max(navClearance, actionClearance)}px`);
    }
    function position() {
      const dialogs = Array.from(document.querySelectorAll<HTMLElement>('[role="dialog"][aria-modal="true"]'));
      const parent = dialogs.filter(node => node.getClientRects().length && node.dataset.testid !== "notification-details").at(-1) || document.body;
      // Move the stable portal container, preserving mounted actions and timers.
      if (host.root.parentElement !== parent) parent.append(host.root);
      host.root.inert = dialogs.some(node => node.dataset.testid === "notification-details" && node.getClientRects().length);
      const nav = document.querySelector<HTMLElement>('[data-testid="bottom-mobile-menu-trigger"]')?.closest("nav") || null;
      if (nav !== navigation) {
        if (navigation) resize.unobserve(navigation);
        navigation = nav;
        if (nav) resize.observe(nav);
      }
      const protectedActions = parent === document.body
        ? document.querySelector<HTMLElement>("[data-mobile-notification-clearance]") : null;
      if (protectedActions !== actions) {
        if (actions) resize.unobserve(actions);
        actions = protectedActions;
        if (actions) resize.observe(actions);
      }
      updateClearance();
    }
    position();
    const observer = new MutationObserver(position);
    observer.observe(document.body, { childList: true, subtree: true });
    window.addEventListener("resize", position);
    window.addEventListener("scroll", updateClearance, { capture: true, passive: true });
    return () => {
      observer.disconnect();
      resize.disconnect();
      stopLayout();
      window.removeEventListener("resize", position);
      window.removeEventListener("scroll", updateClearance, true);
      host.root.remove();
    };
  }, [host]);

  return <HostContext.Provider value={host.groups}><NotificationLayoutContext.Provider value={host.layout}><ConnectionNoticeContext.Provider value={{ unavailable, setUnavailable }}>{children}</ConnectionNoticeContext.Provider></NotificationLayoutContext.Provider></HostContext.Provider>;
}

export function NotificationPortal({ group, children }: { group: NotificationGroup; children: ReactNode }) {
  const host = useContext(HostContext);
  return host ? createPortal(children, host[group]) : <>{children}</>;
}

export function NotificationPresence({ children, onReadyChange }: { children: ReactNode; onReadyChange?: (ready: boolean) => void }) {
  const [retained, setRetained] = useState(children);
  useLayoutEffect(() => {
    if (children) {
      setRetained(children);
      return;
    }
  }, [children]);
  if (!children && !retained) return null;
  return <NotificationCard leaving={!children} onReadyChange={onReadyChange} onExited={() => setRetained(null)}>{children || retained}</NotificationCard>;
}

export function restoreNoticeFocus(card: HTMLElement | null, opener: HTMLElement | null) {
  if (!card?.contains(document.activeElement)) return;
  const dialog = Array.from(document.querySelectorAll<HTMLElement>('[role="dialog"][aria-modal="true"]'))
    .filter(node => node.getClientRects().length).at(-1);
  const available = (node: HTMLElement | null): node is HTMLElement => Boolean(node?.isConnected
    && node.getClientRects().length && !node.matches('[disabled], [aria-disabled="true"]')
    && !node.closest('[inert], [hidden], [aria-hidden="true"]') && !card.contains(node));
  if (available(opener) && (!dialog || dialog.contains(opener))) {
    opener.focus({ preventScroll: true });
    return;
  }
  const target = Array.from((dialog || document).querySelectorAll<HTMLElement>(
    'button:not([disabled]), a[href], input:not([disabled]), [tabindex="0"]',
  )).find(node => available(node) && !node.closest('[data-testid="notification-host"]'));
  (target || dialog)?.focus({ preventScroll: true });
}
