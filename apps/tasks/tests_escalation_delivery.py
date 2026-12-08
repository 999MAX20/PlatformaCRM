from datetime import timedelta
from unittest.mock import patch

from django.db import DatabaseError
from django.test import TestCase
from django.utils import timezone
from rest_framework.test import APIClient

from apps.accounts.models import User
from apps.businesses.models import BusinessCapability, BusinessMember, BusinessRole, RolePermission
from apps.businesses.profiles import create_profiled_business
from apps.notifications.models import Notification, NotificationPreference
from apps.notifications.tasks import process_due_notifications_task
from apps.tasks.escalation_delivery import enqueue_due_task_escalations
from apps.tasks.models import Task, TaskEscalationReceipt


class TaskEscalationDeliveryTests(TestCase):
    def setUp(self):
        self.author = User.objects.create_user(username="escalation-author", email="escalation-author@example.test")
        self.assignee = User.objects.create_user(username="escalation-assignee", email="escalation-assignee@example.test")
        self.clinic = create_profiled_business(owner=self.author, business_type="dentistry", name="Synthetic clinic", slug="dental-escalation")
        BusinessMember.objects.create(business=self.clinic, user=self.assignee, role="operator")
        self.due = timezone.now() - timedelta(days=2)
        self.task = self.delegate("Open task")

    def delegate(self, title, **overrides):
        return Task.objects.create(**{"business": self.clinic, "created_by": self.author, "assignee": self.assignee,
            "title": title, "due_at": self.due, **overrides})

    def test_thresholds_idempotence_and_notification_points_to_task(self):
        self.assertEqual(enqueue_due_task_escalations(now=self.due + timedelta(minutes=59)), 0)
        at = self.due + timedelta(hours=1)
        with patch("django.utils.timezone.now", return_value=at):
            self.assertEqual(process_due_notifications_task.run()["escalations_delivered"], 1)
            self.assertEqual(process_due_notifications_task.run()["escalations_delivered"], 0)
        self.assertEqual(enqueue_due_task_escalations(now=self.due + timedelta(days=1)), 1)
        self.assertEqual(enqueue_due_task_escalations(now=self.due + timedelta(days=1, minutes=1)), 0)
        self.task.refresh_from_db()
        self.assertEqual((self.task.status, self.task.assignee_id), (Task.Statuses.OPEN, self.assignee.pk))
        api = APIClient()
        api.force_authenticate(self.author)
        response = api.get("/api/notifications/", {"business": self.clinic.pk})
        self.assertEqual(response.status_code, 200)
        self.assertEqual({item["event_code"] for item in response.data["results"]}, {"task-escalated", "task-escalation-critical"})
        for item in response.data["results"]:
            self.assertEqual(item["action_url"], f"/app/tasks?task={self.task.pk}")
            self.assertEqual(item["text"], "")
        api.force_authenticate(self.assignee)
        self.assertEqual(api.get("/api/notifications/", {"business": self.clinic.pk}).data["results"], [])
        replacement = self.due + timedelta(days=3)
        Task.objects.filter(pk=self.task.pk).update(due_at=replacement)
        self.assertEqual(enqueue_due_task_escalations(now=replacement + timedelta(hours=1)), 1)

    def test_inactive_closed_muted_and_out_of_scope_do_not_receive_delivery(self):
        now = self.due + timedelta(minutes=1)
        Task.objects.filter(pk=self.task.pk).update(status=Task.Statuses.DONE)
        self.delegate("Archived", is_archived=True, priority=Task.Priorities.URGENT)
        self.delegate("Postponed", snoozed_until=now + timedelta(minutes=1), priority=Task.Priorities.URGENT)
        outsider = User.objects.create_user(username="another-workspace", email="another-workspace@example.test")
        self.delegate("Other workspace", created_by=outsider, priority=Task.Priorities.URGENT)
        reader = User.objects.create_user(username="denied-reader", email="denied-reader@example.test")
        role = BusinessRole.objects.create(business=self.clinic, name="Task display denied")
        BusinessMember.objects.create(business=self.clinic, user=reader, role="operator", business_role=role)
        RolePermission.objects.create(business_role=role, resource="tasks", action="view", scope="none", is_allowed=False)
        self.delegate("No viewing rights", created_by=reader, priority=Task.Priorities.URGENT)
        self.delegate("Self task", assignee=self.author, priority=Task.Priorities.URGENT)
        NotificationPreference.objects.create(business=self.clinic, user=self.author, category="tasks", in_app_enabled=False)
        self.delegate("Muted", priority=Task.Priorities.URGENT)
        self.assertEqual(enqueue_due_task_escalations(now=now), 0)
        self.assertFalse(Notification.objects.exists())
        BusinessCapability.objects.update_or_create(business=self.clinic, module_key="tasks", defaults={"is_enabled": False})
        upcoming = self.delegate("Disabled module", priority=Task.Priorities.URGENT)
        self.assertEqual(enqueue_due_task_escalations(now=now), 0)
        self.assertFalse(TaskEscalationReceipt.objects.filter(task=upcoming).exists())

    def test_retry_rolls_back_receipt_and_continues_other_tasks(self):
        second = self.delegate("Second task", priority=Task.Priorities.HIGH)
        create = Notification.objects.create

        def fail_one_task(**values):
            if values["action_url"].endswith(f"={self.task.pk}"):
                raise DatabaseError("Synthetic insert failure")
            return create(**values)

        at = self.due + timedelta(hours=1)
        with patch.object(Notification.objects, "create", side_effect=fail_one_task), self.assertLogs("apps.tasks.escalation_delivery", "ERROR"):
            self.assertEqual(enqueue_due_task_escalations(now=at), 1)
        self.assertEqual(list(TaskEscalationReceipt.objects.values_list("task_id", flat=True)), [second.pk])
        self.assertEqual(enqueue_due_task_escalations(now=at), 1)
