import { Bell, CalendarDays, CheckCheck, Megaphone, MessageSquare, UserRound, Users, X } from "lucide-react";
import { useLayoutEffect, useRef } from "react";
import { useI18n } from "../../lib/i18n";
import type { Notification } from "../../types";
import { notificationPresentation } from "../../lib/notificationPresentation";
import { Button } from "../ui/Button";
import { NotificationPresence, restoreNoticeFocus } from "./NotificationHost";

const icons: Record<string, typeof Bell> = { appointments: CalendarDays, reception: Bell, participation: Users,
  assistant: UserRound, messages: MessageSquare, tasks: CheckCheck, announcements: Megaphone };

export function PersonalArrivalCard({ item, onDismiss, onOpen }: {
  item: Notification;
  onDismiss: () => void;
  onOpen: () => void;
}) {
  const { t } = useI18n();
  const card = useRef<HTMLDivElement>(null);
  const opener = useRef(document.activeElement instanceof HTMLElement
    && document.activeElement !== document.body && document.activeElement !== document.documentElement
    ? document.activeElement : null);
  const important = item.priority === "high" || item.priority === "urgent";
  useLayoutEffect(() => {
    const node = card.current;
    return () => restoreNoticeFocus(node, opener.current);
  }, []);
  const content = notificationPresentation(item, t);
  const category = content.group === "ai_alerts" ? "aiAlerts" : content.group;
  const Icon = icons[content.group] || Bell;
  return <NotificationPresence><div ref={card} data-testid="personal-arrival-card"
    className="platforma-arrival" role="status" aria-live="polite" aria-atomic="true"
    data-event={item.event_code || undefined}>
    <div className="platforma-arrival-top">
      <span className="platforma-arrival-icon"><Icon size={16} aria-hidden="true" /></span>
      <div className="platforma-arrival-meta">
        <span className="platforma-arrival-category">{t(`notification.category.${category}`)}</span>
        {important ? <span className="platforma-arrival-important">{t("notification.card.important")}</span> : null}
      </div>
    </div>
    <button type="button" className="platforma-arrival-close platforma-focus-ring" aria-label={t("common.close")}
      onClick={() => { restoreNoticeFocus(card.current, opener.current); onDismiss(); }}><X size={18} aria-hidden="true" /></button>
    <p className="platforma-arrival-title">{content.title}</p>
    <p className="platforma-arrival-body">{content.body}</p>
    <div className="platforma-arrival-actions">
      <Button variant="outline" size="sm" className="platforma-arrival-action" onClick={onOpen}>{content.action}</Button>
    </div>
  </div></NotificationPresence>;
}
