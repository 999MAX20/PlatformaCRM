import { useLayoutEffect, useRef, type ReactNode } from "react";
import { NotificationCard } from "../notifications/NotificationCard";
import { NotificationPortal, restoreNoticeFocus, useNotificationHost } from "../notifications/NotificationHost";

/** Recovery belongs to the mounted view, so leaving it removes its callbacks. */
export function RecoveryNotice({ children }: { children: ReactNode }) {
  const host = useNotificationHost();
  const card = useRef<HTMLDivElement>(null);
  const opener = useRef(document.activeElement instanceof HTMLElement ? document.activeElement : null);
  useLayoutEffect(() => {
    const node = card.current;
    return () => restoreNoticeFocus(node, opener.current);
  }, []);
  const content = <div ref={card}>{children}</div>;
  return host
    ? <NotificationPortal group="recovery"><NotificationCard>{content}</NotificationCard></NotificationPortal>
    : <div className="fixed bottom-4 right-4 z-50 max-h-[calc(100dvh-2rem)] w-[calc(100%-2rem)] max-w-[380px] overflow-y-auto sm:bottom-6 sm:right-6">{content}</div>;
}
