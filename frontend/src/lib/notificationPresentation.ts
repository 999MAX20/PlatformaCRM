import type { Notification } from "../types";

type Translate = (key: string, params?: Record<string, string>) => string;
export const cardEventGroups = {
  "visit-created": "appointments",
  "visit-confirmed": "appointments",
  "visit-rescheduled": "appointments",
  "visit-cancelled": "appointments",
  "visit-completed": "appointments",
  "visit-no-show": "appointments",
  "visit-confirmation": "appointments",
  "visit-reminder": "appointments",
  "visit-thank-you": "appointments",
  "patient-confirmed": "appointments",
  "patient-cancelled": "appointments",
  "patient-reschedule": "appointments",
  "patient-unclear": "appointments",
  "reception-new": "reception",
  "reception-onsite": "reception",
  "reception-claimed": "reception",
  "reception-contact": "reception",
  "reception-no-answer": "reception",
  "reception-transferred": "reception",
  "reception-linked": "reception",
  "reception-booked": "reception",
  "reception-declined": "reception",
  "reception-expired": "reception",
  "reception-cancelled": "reception",
  "reception-reopened": "reception",
  "reception-overdue": "reception",
  "participation-invited": "participation",
  "participation-accepted": "participation",
  "participation-declined": "participation",
  "participation-withdrawn": "participation",
  "participation-ended": "participation",
  "assistant-invited": "assistant",
  "message-new": "messages",
  "message-human": "messages",
  "message-ai": "messages",
  "task-created": "tasks",
  "task-assigned": "tasks",
  "task-reassigned": "tasks",
  "task-claimed": "tasks",
  "task-started": "tasks",
  "task-done": "tasks",
  "task-cancelled": "tasks",
  "task-reopened": "tasks",
  "task-restored": "tasks",
  "task-snoozed": "tasks",
  "task-today": "tasks",
  "task-tomorrow": "tasks",
  "task-waiting": "tasks",
  "task-resumed": "tasks",
  "task-reminder": "tasks",
  "task-waiting-due": "tasks",
  "task-escalated": "tasks",
  "task-escalation-critical": "tasks",
  "announcement-published": "announcements",
  "announcement-ack": "announcements"
} as const;

export function notificationEventGroup(item: Notification) {
  const code = item.event_code;
  return code && Object.prototype.hasOwnProperty.call(cardEventGroups, code) ? cardEventGroups[code as keyof typeof cardEventGroups] : undefined;
}

export function notificationPresentation(item: Notification, t: Translate) {
  const group = notificationEventGroup(item);
  if (group) {
    const prefix = `notification.card.${item.event_code}`;
    let action = item.action_url || item.kind === "announcement" ? t(`${prefix}.action`) : t("notification.openArrival");
    // A reply can lead to its follow-up task; clinicians open reception results in the patient workspace.
    // Match the authorized destination instead of promising a different screen.
    if (group === "appointments" && /^\/(?:app\/)?tasks\?/.test(item.action_url)) action = t("notification.card.task-created.action");
    if (group === "reception" && /^\/app\/(?:clients|patients)\/\d+/.test(item.action_url)) action = t("notification.card.patient.action");
    return { group, title: t(`${prefix}.title`), body: t(`${prefix}.body`),
      action, typed: true };
  }
  // Old rows have no transition identity. Never guess from current state or echo a private snapshot.
  return { group: item.kind === "announcement" ? "announcements" : item.category,
    title: t("notification.card.fallback.title"),
    body: item.message_key?.startsWith("notification.service.") ? t(item.message_key) : t("notification.card.fallback.body"),
    action: t("notification.openArrival"), typed: false };
}
