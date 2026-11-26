from unittest.mock import patch

from django.test import TestCase, override_settings
from django.utils import timezone

from apps.ai_core import tests_voice_direct as fixtures
from apps.ai_core.conversation_state import cancel_turn, start_turn
from apps.ai_core.conversation_actions import confirm_turn
from apps.ai_core.tool_registry import tool_call_fingerprint
from apps.ai_core.services import process_ai_job
from apps.ai_core.tests_conversation_execution import action_route, create_plan, create_step
from apps.ai_core.tests_voice_schedule import confirm_prepared_creation
from apps.notifications.models import Notification
from apps.tasks.models import Task, TaskReminderDelivery
from apps.tasks.reminders import enqueue_due_task_reminders


@override_settings(AI_PROVIDER="mock", AI_ENABLED=True, VOICE_INPUT_ENABLED=True, AI_QUEUE_LIVE_REQUESTS=False)
class VoiceReminderIntegrationTests(TestCase):
    setUp = fixtures.VoiceDirectTests.setUp

    def prepare(self):
        self.reminder_at = (timezone.now() + timezone.timedelta(days=1)).replace(microsecond=0)
        message = f"Напомни мне {self.reminder_at.isoformat()} позвонить поставщику"
        turn, job = start_turn(conversation_id=self.thread.pk, user=self.owner,
            message=message, idempotency_key="reminder", context={"execution": "direct"})
        with patch("apps.ai_core.services.generate_text", side_effect=[
            action_route(create_step(request=message)),
            create_plan(title="Позвонить поставщику", reminder_at=self.reminder_at.isoformat()),
        ]):
            process_ai_job(job.pk)
        turn.refresh_from_db()
        return turn

    def test_reviewed_reminder_reaches_existing_dispatcher_once(self):
        turn = self.prepare()
        self.assertEqual(turn.status, "awaiting_confirmation", turn.error_code)
        self.assertFalse(Task.objects.exists())
        self.assertFalse(TaskReminderDelivery.objects.exists())
        actions = [{"id": log.pk, "fingerprint": tool_call_fingerprint(log)}
                   for log in turn.tool_calls.filter(status="suggested")]
        self.assertEqual(confirm_prepared_creation(turn, self.owner).status, "completed")
        task = Task.objects.get(business=self.business)
        self.assertEqual(task.assignee_id, self.owner.pk)
        self.assertEqual(task.reminder_at, self.reminder_at)
        self.assertEqual(enqueue_due_task_reminders(now=self.reminder_at - timezone.timedelta(seconds=1)), 0)
        existing = Notification.objects.filter(business=self.business).count()
        self.assertEqual(enqueue_due_task_reminders(now=self.reminder_at), 1)
        self.assertEqual(enqueue_due_task_reminders(now=self.reminder_at), 0)
        self.assertEqual(Notification.objects.filter(business=self.business).count(), existing + 1)
        self.assertEqual(TaskReminderDelivery.objects.filter(task=task, reminder_at=self.reminder_at).count(), 1)
        replay, _ = confirm_turn(conversation_id=turn.conversation_id, turn_id=turn.pk,
            user=self.owner, actions=actions, expected_revision=turn.sequence)
        self.assertEqual(replay.status, "completed")
        self.assertEqual(Task.objects.count(), 1)
        self.assertEqual(enqueue_due_task_reminders(now=self.reminder_at), 0)

    def test_discarded_reminder_creates_no_task_or_delivery(self):
        turn = self.prepare()
        self.assertEqual(turn.status, "awaiting_confirmation", turn.error_code)
        cancel_turn(conversation_id=self.thread.pk, turn_id=turn.pk, user=self.owner)
        self.assertEqual(enqueue_due_task_reminders(now=self.reminder_at), 0)
        self.assertFalse(Task.objects.exists())
        self.assertFalse(TaskReminderDelivery.objects.exists())
