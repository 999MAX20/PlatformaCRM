"""Deliver overdue assigned dental tasks to their originating employee."""
import logging
from datetime import timedelta

from django.db import DatabaseError, transaction
from django.db.models import Exists, F, OuterRef, Q
from django.utils import timezone

from apps.businesses.access import Resources
from apps.businesses.models import BusinessCapability, BusinessMember
from apps.core.crm_read_scope import readable_queryset
from apps.notifications.models import Notification
from apps.notifications.routing import filter_notification_recipients
from apps.tasks.escalation import TASK_ESCALATION_CRITICAL_MINUTES, TASK_ESCALATION_ESCALATE_MINUTES, task_overdue_escalation
from apps.tasks.models import Task, TaskEscalationReceipt

logger = logging.getLogger(__name__)


def _due(now):
    critical = Q(priority=Task.Priorities.URGENT) | Q(due_at__lte=now - timedelta(minutes=TASK_ESCALATION_CRITICAL_MINUTES))
    escalate = Q(priority=Task.Priorities.HIGH) | Q(due_at__lte=now - timedelta(minutes=TASK_ESCALATION_ESCALATE_MINUTES))
    disabled = BusinessCapability.objects.filter(business_id=OuterRef("business_id"), module_key="tasks", is_enabled=False)
    receipts = TaskEscalationReceipt.objects.filter(task_id=OuterRef("pk"), due_at=OuterRef("due_at"))
    member = BusinessMember.objects.filter(business_id=OuterRef("business_id"), user_id=OuterRef("created_by_id"), is_active=True)
    return (Task.objects.filter(business__business_type="dentistry", is_archived=False, due_at__lt=now,
                                created_by__is_active=True, assignee_id__isnull=False)
            .filter(Q(created_by_id=F("business__owner_id")) | Exists(member))
            .exclude(Q(assignee_id=F("created_by_id")) | Q(status__in=[Task.Statuses.DONE, Task.Statuses.CANCELLED]))
            .filter(Q(snoozed_until__isnull=True) | Q(snoozed_until__lte=now))
            .filter(~Exists(disabled), ~Exists(receipts.filter(level="critical")))
            .filter(critical | (escalate & ~Exists(receipts.filter(level="escalate")))))


@transaction.atomic
def _deliver(task_id, now):
    task = _due(now).select_for_update(of=("self",)).filter(pk=task_id).first()
    if task is None:
        return False
    author = task.created_by
    level = task_overdue_escalation(task, now=now)["escalation_level"]
    _, claimed = TaskEscalationReceipt.objects.get_or_create(task=task, due_at=task.due_at, level=level)
    if not claimed:
        return False
    # Use the same row visibility as the personal feed, including branch constraints.
    visible = readable_queryset(Task.objects.filter(pk=task_id), actor=author, business=task.business,
                                resource=Resources.TASKS).exists()
    opted_in = filter_notification_recipients(business=task.business, users=[author],
        category=Notification.Categories.TASKS, priority=Notification.Priorities.NORMAL)
    if not visible or not opted_in:
        return False
    critical = level == "critical"
    Notification.objects.create(business=task.business, recipient=author, text="",
        channel=Notification.Channels.SYSTEM, category=Notification.Categories.TASKS, status=Notification.Statuses.SENT,
        event_code="task-escalation-critical" if critical else "task-escalated",
        priority=Notification.Priorities.HIGH if critical else Notification.Priorities.NORMAL,
        send_at=now, delivered_at=now, action_url=f"/app/tasks?task={task.pk}")
    return True


def enqueue_due_task_escalations(*, limit=100, now=None):
    now = now or timezone.now()
    ids = list(_due(now).order_by("due_at", "pk").values_list("pk", flat=True)[:limit])
    delivered = 0
    for task_id in ids:
        try:
            delivered += _deliver(task_id, now)
        except DatabaseError:
            logger.exception("tasks.escalation_delivery_failed", extra={"task_pk": task_id})
    return delivered
