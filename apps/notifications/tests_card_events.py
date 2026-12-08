from types import SimpleNamespace

from django.db import transaction
from django.test import TestCase
from rest_framework.test import APIClient

from apps.notifications.card_events import CARD_EVENTS, card_event_code
from apps.notifications.models import Notification
from apps.notifications.serializers import NotificationSerializer
from apps.notifications.tests_personal_services import PersonalNotificationFixtures
from apps.tasks.models import Task
from apps.tasks.services import create_task_notification


class CardEventTests(PersonalNotificationFixtures, TestCase):
    def setUp(self):
        super().setUp()
        self.api = APIClient()
        self.api.force_authenticate(self.staff)

    def detail(self, notice, business=None):
        return self.api.get(f"/api/notifications/{notice.pk}/?business={(business or self.business).pk}")

    def test_all_event_identities_are_safe_and_external_channels_are_not_cards(self):
        self.assertEqual(len(CARD_EVENTS), 55)
        for code in CARD_EVENTS - {"announcement-published", "announcement-ack"}:
            with self.subTest(code=code):
                item = SimpleNamespace(channel="system", kind="work", event_code=code)
                self.assertEqual(card_event_code(item), code)
                item.channel = "whatsapp"
                self.assertEqual(card_event_code(item), "")

    def test_typed_work_hides_historical_text_and_keeps_current_access_boundary(self):
        task = Task.objects.create(business=self.business, title="Private title", assignee=self.staff)
        notice = create_task_notification(task, "Private details", event_code="task-assigned")[0]
        response = self.detail(notice)
        self.assertEqual(response.status_code, 200)
        self.assertEqual(response.data["event_code"], "task-assigned")
        self.assertEqual(response.data["text"], "")
        self.assertEqual(response.data["message_key"], "notification.work.tasks")
        self.assertEqual(response.data["action_url"], f"/app/tasks?task={task.pk}")
        self.api.force_authenticate(self.peer)
        self.assertEqual(self.detail(notice).status_code, 404)
        self.api.force_authenticate(self.staff)
        self.assertEqual(self.detail(notice, self.foreign).status_code, 403)
        task.assignee = self.peer
        task.save(update_fields=["assignee"])
        self.assertEqual(self.detail(notice).status_code, 404)

    def test_legacy_unknown_and_announcement_spoof_do_not_guess_a_transition(self):
        task = Task.objects.create(business=self.business, title="Visible", assignee=self.staff)
        for code in ("", "private-patient-text", "announcement-ack"):
            notice = self.work(event_code=code, action_url=f"/app/tasks?task={task.pk}")
            self.assertEqual(self.detail(notice).data["event_code"], "")

    def test_public_api_cannot_set_event_identity(self):
        serializer = NotificationSerializer(data={"business": self.business.pk, "channel": "email",
            "text": "Synthetic", "send_at": "2027-01-01T00:00:00Z", "event_code": "task-assigned"})
        self.assertFalse(serializer.is_valid())
        self.assertIn("event_code", serializer.errors["fields"])

    def test_rollback_leaves_no_card_or_receipt(self):
        task = Task.objects.create(business=self.business, title="Synthetic", assignee=self.staff)
        with self.assertRaises(RuntimeError):
            with transaction.atomic():
                create_task_notification(task, "Synthetic", event_code="task-created")
                raise RuntimeError("rollback")
        self.assertFalse(Notification.objects.filter(event_code="task-created").exists())

    def test_announcement_copy_uses_existing_priority_and_ack_is_separate(self):
        for priority, code in (("normal", "announcement-published"), ("high", "announcement-ack")):
            notice = self.publish(priority=priority)
            response = self.detail(notice)
            self.assertEqual(response.data["event_code"], code)
            self.assertIsNone(response.data["acknowledged_at"])
