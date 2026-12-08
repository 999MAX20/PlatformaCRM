"""Safe card identities, set by producers at the transition, not inferred from text."""

CARD_EVENTS = frozenset(('visit-created', 'visit-confirmed', 'visit-rescheduled', 'visit-cancelled', 'visit-completed', 'visit-no-show', 'visit-confirmation', 'visit-reminder', 'visit-thank-you', 'patient-confirmed', 'patient-cancelled', 'patient-reschedule', 'patient-unclear', 'reception-new', 'reception-onsite', 'reception-claimed', 'reception-contact', 'reception-no-answer', 'reception-transferred', 'reception-linked', 'reception-booked', 'reception-declined', 'reception-expired', 'reception-cancelled', 'reception-reopened', 'reception-overdue', 'participation-invited', 'participation-accepted', 'participation-declined', 'participation-withdrawn', 'participation-ended', 'assistant-invited', 'message-new', 'message-human', 'message-ai', 'task-created', 'task-assigned', 'task-reassigned', 'task-claimed', 'task-started', 'task-done', 'task-cancelled', 'task-reopened', 'task-restored', 'task-snoozed', 'task-today', 'task-tomorrow', 'task-waiting', 'task-resumed', 'task-reminder', 'task-waiting-due', 'task-escalated', 'task-escalation-critical', 'announcement-published', 'announcement-ack'))


def card_event_code(notification):
    if notification.channel != "system":
        return ""
    if notification.kind == "announcement":
        # Every published announcement already supports explicit acknowledgement.
        return "announcement-ack" if notification.priority in ("high", "urgent") else "announcement-published"
    return notification.event_code if notification.event_code in CARD_EVENTS and not notification.event_code.startswith("announcement-") else ""
