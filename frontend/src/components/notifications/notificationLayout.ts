import { createContext } from "react";

export const notificationGroups = ["connection", "session", "recovery", "undo", "notifications", "messages", "arrivals"] as const;
export type NotificationGroup = typeof notificationGroups[number];
export type NoticePlacement = { visible: boolean; offset: number; contentHeight: number };
type Entry = { node: HTMLElement; update: (value: NoticePlacement) => void; placement: NoticePlacement };
export const NotificationLayoutContext = createContext<ReturnType<typeof createNotificationLayout> | null>(null);

function groupOf(node: HTMLElement): NotificationGroup {
  return (node.closest<HTMLElement>("[data-notification-group]")?.dataset.notificationGroup as NotificationGroup | undefined) ?? "notifications";
}

export function createNotificationLayout(stack: HTMLElement) {
  const entries = new Map<HTMLElement, Entry>();
  let observer: ResizeObserver | undefined;
  let frame = 0;
  function layout() {
    // Reserve every slot until an exit finishes, including simultaneous exits.
    if (Array.from(entries.values()).some(entry => entry.placement.visible && entry.node.querySelector("[data-leaving]"))) return;
    const available = stack.clientHeight;
    const mobile = window.matchMedia("(max-width: 760px)").matches;
    const contentHeight = Math.max(48, Math.min(240, available - 52));
    // Personal cards persist. Operation feedback and system notices must still
    // be reachable when the personal queue is full. Within each group, keep
    // the existing order regardless of pointer, focus or pending buttons.
    const ordered = Array.from(entries.values(), entry => ({ entry, group: groupOf(entry.node) }))
      .sort((a, b) => notificationGroups.indexOf(a.group) - notificationGroups.indexOf(b.group)
        || Number(a.entry.node.dataset.order || 0) - Number(b.entry.node.dataset.order || 0));
    let used = 0;
    let ordinary = 0;
    for (const { entry, group } of ordered) {
      const isOrdinary = group === "notifications" || group === "arrivals";
      const height = entry.node.offsetHeight;
      const visible = height > 0 && used + height <= available + 1 && (!isOrdinary || ordinary < (mobile ? 1 : 4));
      const offset = used;
      const next = { visible, offset, contentHeight };
      if (visible) {
        used += height + 8;
        if (isOrdinary) ordinary++;
      }
      if (visible !== entry.placement.visible || offset !== entry.placement.offset || contentHeight !== entry.placement.contentHeight) {
        entry.placement = next;
        entry.update(next);
      }
    }
  }
  function schedule() {
    cancelAnimationFrame(frame);
    frame = requestAnimationFrame(layout);
  }
  return {
    start() {
      observer = new ResizeObserver(schedule);
      observer.observe(stack);
      for (const node of entries.keys()) observer.observe(node);
      schedule();
      return () => {
        observer?.disconnect(); observer = undefined; cancelAnimationFrame(frame);
      };
    },
    register(node: HTMLElement, update: Entry["update"]) {
      entries.set(node, { node, update, placement: { visible: false, offset: 0, contentHeight: 240 } });
      observer?.observe(node);
      layout();
      return () => { observer?.unobserve(node); entries.delete(node); schedule(); };
    },
  };
}
