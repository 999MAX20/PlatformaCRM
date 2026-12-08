"""Current-access projection for personal Formy notifications."""
from uuid import UUID

from rest_framework.exceptions import PermissionDenied

from apps.ai_core.formy_inbox_schedule import CHAT_PATH, EVENT_CODE, assert_inbox_schedule_access
from apps.ai_core.models import AgentConversation
from apps.core.domain_errors import ModuleDisabled
from apps.notifications.models import Notification


def _thread_id(notification):
    prefix = f"{CHAT_PATH}?conversation="
    if not notification.action_url.startswith(prefix):
        return None
    try:
        thread_id = UUID(notification.action_url.removeprefix(prefix))
    except ValueError:
        return None
    return thread_id if thread_id == notification.publication_key else None


class FormyNotificationSource:
    related_paths = ()

    @staticmethod
    def filter_ids(*, actor, business, notification_ids):
        candidates = list(Notification.objects.filter(pk__in=notification_ids, event_code=EVENT_CODE))
        claimed = {item.pk for item in candidates}
        if not claimed:
            return claimed, set()
        try:
            assert_inbox_schedule_access(business, actor)
        except (PermissionDenied, ModuleDisabled):
            return claimed, set()
        candidates = {item.pk: _thread_id(item) for item in candidates if item.business_id == business.pk
                      and item.recipient_id == actor.pk and item.channel == "system" and item.kind == "work"}
        visible = set(AgentConversation.objects.filter(pk__in=[pk for pk in candidates.values() if pk is not None],
            business=business, owner=actor, kind="voice", is_archived=False).values_list("pk", flat=True))
        return claimed, {pk for pk, thread_id in candidates.items() if thread_id in visible}

    @staticmethod
    def presentation(notification):
        if notification.event_code != EVENT_CODE:
            return None
        thread_id = _thread_id(notification)
        return {"message_key": "voice.inboxSchedule.ready",
                "action_url": f"{CHAT_PATH}?conversation={thread_id}" if thread_id else ""}
