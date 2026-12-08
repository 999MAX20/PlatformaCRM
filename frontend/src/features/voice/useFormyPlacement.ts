import { useLayoutEffect, useRef, type RefObject } from "react";

function overlapsHorizontally(area: DOMRect, notice: DOMRect) {
  const gap = 8;
  return area.left < notice.right + gap && area.right + gap > notice.left;
}

function setDirection(element: HTMLElement) {
  const { top, height } = element.querySelector(".formy-pet")?.getBoundingClientRect() ?? element.getBoundingClientRect();
  const headerBottom = parseFloat(element.style.getPropertyValue("--formy-safe-top")) || 0;
  const bottom = parseFloat(element.style.getPropertyValue("--formy-safe-bottom")) || 24;
  const below = window.innerHeight - bottom - top - height;
  const quick = element.querySelector<HTMLElement>(".formy-dock-quick");
  const panel = element.querySelector<HTMLElement>(".formy-dock-panel:not([hidden])");
  const scroll = panel?.querySelector<HTMLElement>(".formy-chat-scroll");
  const replies = scroll?.querySelector<HTMLElement>(".formy-live-result");
  const panelHeight = (panel?.offsetHeight ?? 0) - (scroll?.offsetHeight ?? 0) + (replies?.offsetHeight ?? 0);
  const needed = quick?.offsetHeight ?? Math.min(panelHeight + 4, 364);
  const above = String(below + 1 < needed && top - headerBottom > below);
  if (element.dataset.above !== above) element.dataset.above = above;
}

export function useFormyPlacement(dock: RefObject<HTMLElement | null>, anchor?: { x: number; y: number }, drawer = false, open = false) {
  const floating = anchor !== undefined;
  const refit = useRef<(() => void) | null>(null);
  useLayoutEffect(() => {
    const element = dock.current;
    if (!element) return;
    const viewport = window.visualViewport;
    const notices = document.querySelector<HTMLElement>(".platforma-notification-viewport");
    const header = document.querySelector<HTMLElement>("[data-app-header]");
    const rail = document.querySelector<HTMLElement>('[data-testid="desktop-sidebar"]');
    let frame = 0;
    const measure = () => {
      const height = viewport?.height ?? window.innerHeight;
      const keyboard = Math.max(0, window.innerHeight - height - (viewport?.offsetTop ?? 0));
      const desktop = window.matchMedia("(min-width: 1024px)").matches;
      const bottom = keyboard + (keyboard > 100 ? 12 : desktop ? 24 : 88);
      if (!floating) {
        element.style.setProperty("--formy-bottom", `${bottom}px`);
        return;
      }
      let noticeBottom = 0;
      const dockBounds = element.getBoundingClientRect();
      const compactBounds = !drawer && open
        ? element.querySelector(".formy-dock-panel:not([hidden])")?.getBoundingClientRect()
        : undefined;
      const slots = notices && !notices.inert ? notices.querySelectorAll<HTMLElement>(".platforma-notification-slot:not([data-queued])") : [];
      for (const slot of slots) {
        if (!slot.getClientRects().length || !slot.querySelector(".platforma-notification-card:not([data-leaving])")) continue;
        const bounds = slot.getBoundingClientRect();
        if (drawer || overlapsHorizontally(dockBounds, bounds) || (compactBounds && overlapsHorizontally(compactBounds, bounds))) {
          noticeBottom = Math.max(noticeBottom, window.innerHeight - bounds.top + 12);
        }
      }
      const headerBottom = Math.max(header?.getBoundingClientRect().bottom ?? 0, viewport?.offsetTop ?? 0);
      element.style.setProperty("--formy-safe-top", `${headerBottom + 8}px`);
      element.style.setProperty("--formy-safe-left", `${Math.max(rail?.getBoundingClientRect().right ?? 0, 0) + 8}px`);
      element.style.setProperty("--formy-safe-bottom", `${Math.max(bottom, noticeBottom)}px`);
      element.style.setProperty("--formy-drawer-safe-top", `${headerBottom}px`);
      element.style.setProperty("--formy-drawer-safe-bottom", `${Math.max(keyboard, noticeBottom)}px`);
      if (!drawer) setDirection(element);
    };
    const fit = () => {
      window.cancelAnimationFrame(frame);
      frame = window.requestAnimationFrame(measure);
    };
    refit.current = fit;
    const resize = new ResizeObserver(fit);
    const observeLayout = () => {
      resize.disconnect();
      if (header) resize.observe(header);
      if (rail) resize.observe(rail);
      if (floating && !drawer) {
        element.querySelectorAll(".formy-dock-panel, .formy-dock-quick").forEach(node => resize.observe(node));
      }
      notices?.querySelectorAll(".platforma-notification-card").forEach(node => resize.observe(node));
      fit();
    };
    const observer = new MutationObserver(observeLayout);
    if (notices) observer.observe(notices, { childList: true, subtree: true, attributes: true, attributeFilter: ["style", "data-queued", "data-leaving"] });
    observeLayout();
    measure();
    window.addEventListener("resize", fit);
    viewport?.addEventListener("resize", fit);
    viewport?.addEventListener("scroll", fit);
    return () => {
      refit.current = null;
      window.cancelAnimationFrame(frame); observer.disconnect(); resize.disconnect();
      window.removeEventListener("resize", fit);
      viewport?.removeEventListener("resize", fit); viewport?.removeEventListener("scroll", fit);
    };
  }, [drawer, dock, floating, open]);
  useLayoutEffect(() => {
    if (!drawer && floating) refit.current?.();
  }, [drawer, floating, anchor?.x, anchor?.y]);
}
