from django.conf import settings
from django.db import models

from apps.businesses.models import Business, TimeStampedModel
from apps.clients.models import Client
from apps.crm.models import Deal
from apps.leads.models import Lead
from apps.scheduling.models import Appointment


class Task(TimeStampedModel):
    class Priorities(models.TextChoices):
        LOW = "low", "Low"
        NORMAL = "normal", "Normal"
        HIGH = "high", "High"
        URGENT = "urgent", "Urgent"

    class Statuses(models.TextChoices):
        OPEN = "open", "Open"
        IN_PROGRESS = "in_progress", "In progress"
        WAITING = "waiting", "Waiting"
        DONE = "done", "Done"
        CANCELLED = "cancelled", "Cancelled"

    business = models.ForeignKey(Business, on_delete=models.CASCADE, related_name="tasks")
    title = models.CharField(max_length=255)
    description = models.TextField(blank=True)
    client = models.ForeignKey(Client, on_delete=models.SET_NULL, null=True, blank=True, related_name="tasks")
    lead = models.ForeignKey(Lead, on_delete=models.SET_NULL, null=True, blank=True, related_name="tasks")
    deal = models.ForeignKey(Deal, on_delete=models.SET_NULL, null=True, blank=True, related_name="tasks")
    appointment = models.ForeignKey(Appointment, on_delete=models.SET_NULL, null=True, blank=True, related_name="tasks")
    conversation = models.ForeignKey("bots.BotConversation", on_delete=models.SET_NULL, null=True, blank=True, related_name="tasks")
    parent_task = models.ForeignKey("self", on_delete=models.SET_NULL, null=True, blank=True, related_name="subtasks")
    assignee = models.ForeignKey(settings.AUTH_USER_MODEL, on_delete=models.SET_NULL, null=True, blank=True, related_name="tasks")
    created_by = models.ForeignKey(settings.AUTH_USER_MODEL, on_delete=models.SET_NULL, null=True, blank=True, related_name="created_tasks")
    watchers = models.ManyToManyField(settings.AUTH_USER_MODEL, blank=True, related_name="watched_tasks")
    due_at = models.DateTimeField(null=True, blank=True)
    reminder_at = models.DateTimeField(null=True, blank=True)
    snoozed_until = models.DateTimeField(null=True, blank=True)
    waiting_reason = models.TextField(blank=True)
    waiting_until = models.DateTimeField(null=True, blank=True)
    specialist = models.ForeignKey("scheduling.Resource", on_delete=models.SET_NULL, null=True, blank=True, related_name="context_tasks")
    priority = models.CharField(max_length=32, choices=Priorities.choices, default=Priorities.NORMAL)
    status = models.CharField(max_length=32, choices=Statuses.choices, default=Statuses.OPEN)
    recurrence_rule = models.CharField(max_length=255, blank=True)
    completed_at = models.DateTimeField(null=True, blank=True)
    completed_by = models.ForeignKey(settings.AUTH_USER_MODEL, on_delete=models.SET_NULL, null=True, blank=True, related_name="completed_tasks")
    cancelled_at = models.DateTimeField(null=True, blank=True)
    cancelled_by = models.ForeignKey(settings.AUTH_USER_MODEL, on_delete=models.SET_NULL, null=True, blank=True, related_name="cancelled_tasks")
    cancel_reason = models.TextField(blank=True)
    is_archived = models.BooleanField(default=False)
    archived_at = models.DateTimeField(null=True, blank=True)
    archived_by = models.ForeignKey(
        settings.AUTH_USER_MODEL,
        on_delete=models.SET_NULL,
        null=True,
        blank=True,
        related_name="archived_tasks",
    )
    archive_reason = models.TextField(blank=True)

    class Meta:
        ordering = ["status", "due_at", "-created_at"]
        indexes = [
            models.Index(fields=["reminder_at"], name="tasks_due_reminder_idx"),
            models.Index(fields=["business", "status", "due_at"]),
            models.Index(fields=["business", "is_archived", "updated_at"]),
            models.Index(fields=["business", "assignee", "due_at"]),
            models.Index(fields=["business", "priority", "due_at"]),
            models.Index(fields=["business", "due_at", "updated_at"]),
            models.Index(fields=["business", "updated_at"]),
            models.Index(fields=["assignee", "status", "due_at"]),
            models.Index(fields=["appointment", "status"]),
            models.Index(fields=["conversation", "status"]),
            models.Index(fields=["business", "assignee", "status", "snoozed_until"]),
        ]

    def __str__(self):
        return self.title


class TaskReminderDelivery(models.Model):
    """Internal receipt; independent from editable task fields and API writes."""

    task = models.ForeignKey(Task, on_delete=models.CASCADE, related_name="reminder_deliveries")
    reminder_at = models.DateTimeField()
    created_at = models.DateTimeField(auto_now_add=True)

    class Meta:
        constraints = [
            models.UniqueConstraint(fields=["task", "reminder_at"], name="unique_task_reminder_delivery"),
        ]


class TaskEscalationReceipt(models.Model):
    task = models.ForeignKey(Task, on_delete=models.CASCADE)
    due_at = models.DateTimeField()
    level = models.CharField(max_length=8)

    class Meta:
        constraints = [
            models.UniqueConstraint(fields=["task", "due_at", "level"], name="unique_task_due_escalation"),
        ]


class TaskComment(models.Model):
    task = models.ForeignKey(Task, on_delete=models.CASCADE, related_name="comments")
    author = models.ForeignKey(settings.AUTH_USER_MODEL, on_delete=models.SET_NULL, null=True, blank=True, related_name="task_comments")
    text = models.TextField()
    created_at = models.DateTimeField(auto_now_add=True)

    class Meta:
        ordering = ["created_at"]
        indexes = [
            models.Index(fields=["task", "created_at"]),
        ]

    def __str__(self):
        return self.text[:80]
