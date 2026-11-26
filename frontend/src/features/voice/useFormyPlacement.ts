import { useEffect, type RefObject } from "react";

export function useFormyPlacement(panel: RefObject<HTMLElement | null>, open: boolean) {
  useEffect(() => {
    if (!open) return;
    const viewport = window.visualViewport;
    const notices = document.querySelector<HTMLElement>(".platforma-notification-viewport");
    let frame = 0;
    const fit = () => {
      window.cancelAnimationFrame(frame);
      frame = window.requestAnimationFrame(() => {
        const height = viewport?.height ?? window.innerHeight;
        const keyboard = Math.max(0, window.innerHeight - height - (viewport?.offsetTop ?? 0));
        const desktop = window.matchMedia("(min-width: 1024px)").matches;
        let bottom = keyboard + (keyboard > 100 ? 12 : desktop ? 24 : 88);
        for (const slot of notices?.querySelectorAll<HTMLElement>(".platforma-notification-slot:not([data-queued])") || []) {
          if (!slot.getClientRects().length || !slot.querySelector(".platforma-notification-card:not([data-leaving])")) continue;
          bottom = Math.max(bottom, window.innerHeight - slot.getBoundingClientRect().top + 12);
        }
        panel.current?.style.setProperty("--formy-bottom", `${bottom}px`);
        panel.current?.style.setProperty("--formy-height", `${Math.max(140, Math.min(640, height - (bottom - keyboard) - 64))}px`);
      });
    };
    const resize = new ResizeObserver(fit);
    const observer = new MutationObserver(() => {
      resize.disconnect();
      notices?.querySelectorAll(".platforma-notification-card").forEach(node => resize.observe(node));
      fit();
    });
    if (notices) observer.observe(notices, { childList: true, subtree: true, attributes: true, attributeFilter: ["style", "data-queued", "data-leaving"] });
    fit();
    window.addEventListener("resize", fit);
    viewport?.addEventListener("resize", fit);
    viewport?.addEventListener("scroll", fit);
    return () => {
      window.cancelAnimationFrame(frame); observer.disconnect(); resize.disconnect();
      window.removeEventListener("resize", fit);
      viewport?.removeEventListener("resize", fit); viewport?.removeEventListener("scroll", fit);
    };
  }, [open, panel]);
}
