"""Personal scheduled Inbox summaries over the existing private Formy runtime."""
from datetime import datetime, time, timedelta
from uuid import NAMESPACE_URL, uuid5

from django.db import transaction
from django.utils import timezone
from rest_framework.exceptions import PermissionDenied

from apps.ai_core.agent_runtime import VOICE_RUNTIME, bind_agent
from apps.ai_core.conversation_access import memory_access_fingerprint, voice_access
from apps.ai_core.models import AgentConversation, AgentTurn, FormyInboxSchedule
from apps.ai_core.voice_inbox_attention import clinic_facts_available, prepare_inbox_morning
from apps.ai_core.workflows import assert_workflow_enabled, workflow_fingerprint
from apps.businesses.access import Actions, Resources, assert_can
from apps.businesses.capabilities import assert_resource_enabled
from apps.core.domain_errors import ModuleDisabled
from apps.notifications.models import Notification
from apps.notifications.personal_selectors import personal_business
from apps.scheduling.availability import business_zone

DEFAULT_LOCAL_TIME = time(9)
EVENT_CODE = "formy-inbox-morning"
CHAT_PATH = "/app/voice/history"


def assert_inbox_schedule_access(business, user):
    personal_business(actor=user, business_id=business.pk)
    if not user.is_merchant_user or not clinic_facts_available(business):
        raise PermissionDenied()
    voice_access(business=business, user=user)
    with bind_agent(VOICE_RUNTIME):
        assert_workflow_enabled(business, "employee")
    assert_resource_enabled(business, Resources.CONVERSATIONS)
    assert_can(user, business, Resources.CONVERSATIONS, Actions.VIEW)


def _report_time(day, local_time, zone):
    return datetime.combine(day, local_time, tzinfo=zone)


def schedule_payload(business, user, schedule=None):
    schedule = schedule or FormyInboxSchedule.objects.filter(business=business, user=user).first()
    return {"enabled": bool(schedule and schedule.next_run_at),
            "local_time": (schedule.local_time if schedule else DEFAULT_LOCAL_TIME).strftime("%H:%M"),
            "timezone": str(business_zone(business))}


@transaction.atomic
def set_inbox_schedule(business, user, *, enabled, local_time, now=None):
    assert_inbox_schedule_access(business, user)
    schedule, _ = FormyInboxSchedule.objects.select_for_update().get_or_create(
        business=business, user=user, defaults={"local_time": local_time})
    if enabled and (schedule.next_run_at is None or local_time != schedule.local_time):
        now = now or timezone.now()
        zone = business_zone(business)
        today = now.astimezone(zone).date()
        due = _report_time(today, local_time, zone)
        schedule.next_run_at = due if due >= now else _report_time(today + timedelta(days=1), local_time, zone)
    if not enabled:
        schedule.next_run_at = None
    schedule.local_time = local_time
    schedule.save(update_fields=["local_time", "next_run_at", "updated_at"])
    return schedule_payload(business, user, schedule)


def _publish_morning(schedule, report_day, now):
    business, user = schedule.business, schedule.user
    key = uuid5(NAMESPACE_URL, f"platformacrm:formy-inbox:{business.pk}:{user.pk}:{report_day.isoformat()}")
    if AgentConversation.objects.filter(pk=key).exists():
        return False
    try:
        assert_inbox_schedule_access(business, user)
        language = getattr(getattr(user, "preferences", None), "language", "ru")
        with bind_agent(VOICE_RUNTIME):
            brief = prepare_inbox_morning(business, user, language, report_day)
            runtime = workflow_fingerprint(business, "employee")
    except (PermissionDenied, ModuleDisabled):
        return False

    thread = AgentConversation.objects.create(pk=key, business=business, owner=user,
        kind=AgentConversation.Kinds.VOICE, title=brief["title"], revision=1)
    AgentTurn.objects.create(conversation=thread, sequence=1, idempotency_key=str(key), request_hash=key.hex,
        message="", status=AgentTurn.Statuses.COMPLETED, completed_at=now,
        context_json={"scheduled_inbox": report_day.isoformat()},
        access_fingerprint=memory_access_fingerprint(business=business, agent=None, user=user), runtime_fingerprint=runtime)
    Notification.objects.create(business=business, recipient=user, category=Notification.Categories.MESSAGES,
        event_code=EVENT_CODE, text="", channel=Notification.Channels.SYSTEM,
        status=Notification.Statuses.SENT, send_at=now, delivered_at=now,
        action_url=f"{CHAT_PATH}?conversation={key}", publication_key=key)
    return True


@transaction.atomic
def _deliver_due_schedule(pk, now):
    schedule = FormyInboxSchedule.objects.select_for_update().filter(pk=pk, next_run_at__lte=now).first()
    if schedule is None:
        return False
    zone = business_zone(schedule.business)
    today = now.astimezone(zone).date()
    due = _report_time(today, schedule.local_time, zone)
    published = False
    if now >= due:
        published = _publish_morning(schedule, today - timedelta(days=1), now)
        due = _report_time(today + timedelta(days=1), schedule.local_time, zone)
    schedule.next_run_at = due
    schedule.save(update_fields=["next_run_at", "updated_at"])
    return published


def deliver_due_inbox_summaries(*, now=None, limit=100):
    now = now or timezone.now()
    due = list(FormyInboxSchedule.objects.filter(next_run_at__lte=now)
               .order_by("next_run_at", "pk").values_list("pk", flat=True)[:limit])
    return sum(_deliver_due_schedule(pk, now) for pk in due)
