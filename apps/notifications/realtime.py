"""Best-effort invalidation only: the database/API remain the source of truth."""
import logging
from functools import partial

from django.conf import settings
from django.db import transaction
from redis import Redis, RedisError

logger = logging.getLogger(__name__)


def announcement_channel(business_id):
    return f"{settings.NOTIFICATION_EVENTS_NAMESPACE}:announcements:{int(business_id)}"


def inbox_channel(business_id):
    return f"{settings.NOTIFICATION_EVENTS_NAMESPACE}:inbox:{int(business_id)}"


def personal_channel(business_id, user_id):
    return f"{settings.NOTIFICATION_EVENTS_NAMESPACE}:personal:{int(business_id)}:{int(user_id)}"


def notify_personal_change(business_id, user_id, *, using="default"):
    if settings.NOTIFICATION_EVENTS_ENABLED:
        transaction.on_commit(partial(_publish_event, personal_channel(business_id, user_id), "changed",
            business_id=business_id, failure="personal_invalidation_unavailable"), using=using)


def _publish_event(channel, event, *, business_id, failure):
    try:
        with Redis.from_url(settings.NOTIFICATION_EVENTS_REDIS_URL,
                            socket_connect_timeout=0.5, socket_timeout=0.5) as client:
            client.publish(channel, event)
    except (RedisError, OSError):
        # Never log a connection URL, credentials or receipt contents. A broker
        # outage must not turn a committed receipt into a failed user command.
        logger.warning(failure, extra={"business_id": business_id})


def _publish(business_id):
    _publish_event(announcement_channel(business_id), "changed", business_id=business_id,
                   failure="announcement_invalidation_unavailable")


def notify_announcement_change(business_id):
    if settings.NOTIFICATION_EVENTS_ENABLED:
        transaction.on_commit(partial(_publish, int(business_id)))


def notify_inbox_change(business_id, conversation_id):
    if settings.INBOX_EVENTS_ENABLED:
        transaction.on_commit(partial(_publish_event, inbox_channel(business_id), int(conversation_id),
            business_id=business_id, failure="inbox_invalidation_unavailable"))
