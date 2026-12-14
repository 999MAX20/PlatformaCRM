from unittest.mock import patch

from django.test import TestCase, override_settings
from django.utils import timezone
from rest_framework.exceptions import PermissionDenied

from apps.ai_core.conversation_state import cancel_turn, start_turn
from apps.ai_core.services import process_ai_job
from apps.ai_core.tests_conversation_execution import action_route, create_step, output
from apps.ai_core import tests_voice_task_transitions as transitions
from apps.tasks.models import Task


@override_settings(AI_PROVIDER="mock", AI_ENABLED=True, VOICE_INPUT_ENABLED=True, AI_QUEUE_LIVE_REQUESTS=False)
class VoiceTaskUpdateTests(TestCase):
    setUp = transitions.VoiceTaskTransitionTests.setUp
    confirm = transitions.VoiceTaskTransitionTests.confirm
    limited_actor = transitions.VoiceTaskTransitionTests.limited_actor

    def prepare(self, values, *, message=None, query="", question=""):
        message = message or f"Update task #{self.task.pk}"
        step = {**create_step(), "operation": "update", "target_id": self.task.pk,
                "query": query, "request": message}
        proposal = output({"tool": None if question else "crm_update", "arguments": {} if question else {
            "entity": "tasks", "entity_id": self.task.pk, "values": values}, "question": question})
        turn, job = start_turn(conversation_id=self.thread.pk, user=self.owner, message=message,
            idempotency_key="task-update", context={"execution": "direct"})
        with patch("apps.ai_core.services.generate_text", side_effect=[action_route(step), proposal]):
            process_ai_job(job.pk)
        turn.refresh_from_db()
        return turn

    def test_deadline_and_reminder_require_review_then_save_once(self):
        due = (timezone.now() + timezone.timedelta(days=3)).replace(microsecond=0)
        reminder = due - timezone.timedelta(hours=1)
        turn = self.prepare({"due_at": due.isoformat(), "reminder_at": reminder.isoformat()})
        self.assertEqual(turn.status, "awaiting_confirmation", turn.error_code)
        log = turn.tool_calls.get()
        self.assertEqual(log.input_json["before"]["title"], self.task.title)
        self.task.refresh_from_db()
        self.assertIsNone(self.task.due_at)
        self.assertIsNone(self.task.reminder_at)
        self.assertEqual(self.confirm(turn).status, "completed")
        self.task.refresh_from_db()
        self.assertEqual(self.task.due_at, due)
        self.assertEqual(self.task.reminder_at, reminder)
        updated_at = self.task.updated_at
        self.confirm(turn)
        self.task.refresh_from_db()
        self.assertEqual(self.task.updated_at, updated_at)
        self.assertEqual(self.task.status, "open")
        self.assertIsNone(self.task.completed_at)

    def test_title_and_priority_preserve_unrequested_data(self):
        self.task.description = "Keep this description"
        self.task.save(update_fields=["description"])
        turn = self.prepare({"title": "Call supplier tomorrow", "priority": "high"})
        self.assertEqual(turn.status, "awaiting_confirmation", turn.error_code)
        self.assertEqual(self.confirm(turn).status, "completed")
        self.task.refresh_from_db()
        self.assertEqual(self.task.title, "Call supplier tomorrow")
        self.assertEqual(self.task.priority, "high")
        self.assertEqual(self.task.description, "Keep this description")
        from apps.core.models import AuditLog
        self.assertTrue(AuditLog.objects.filter(business=self.business, entity_type="Task",
            entity_id=str(self.task.pk), metadata__kind="task_details_update",
            metadata__fields__priority__to="high").exists())

    def test_clear_dates_is_reviewed_and_keeps_other_fields(self):
        self.task.due_at = timezone.now() + timezone.timedelta(days=1)
        self.task.reminder_at = self.task.due_at
        self.task.save(update_fields=["due_at", "reminder_at"])
        turn = self.prepare({"due_at": None, "reminder_at": None})
        self.assertEqual(turn.status, "awaiting_confirmation", turn.error_code)
        self.assertEqual(self.confirm(turn).status, "completed")
        self.task.refresh_from_db()
        self.assertIsNone(self.task.due_at)
        self.assertIsNone(self.task.reminder_at)
        self.assertEqual(self.task.title, "Call supplier")

    def test_discard_does_not_change_task(self):
        turn = self.prepare({"title": "Unwanted title"})
        self.assertEqual(turn.status, "awaiting_confirmation", turn.error_code)
        cancel_turn(conversation_id=self.thread.pk, turn_id=turn.pk, user=self.owner)
        self.task.refresh_from_db()
        self.assertEqual(self.task.title, "Call supplier")

    def test_update_permission_denied(self):
        self.limited_actor(update=False)
        turn = self.prepare({"title": "Denied"})
        self.assertNotEqual(turn.status, "awaiting_confirmation")
        self.assertFalse(turn.tool_calls.exists())
        self.task.refresh_from_db()
        self.assertEqual(self.task.title, "Call supplier")

    def test_approval_permission_denied(self):
        self.limited_actor(approve=False)
        turn = self.prepare({"title": "Denied"})
        self.assertEqual(turn.status, "awaiting_confirmation", turn.error_code)
        with self.assertRaises(PermissionDenied):
            self.confirm(turn)
        self.task.refresh_from_db()
        self.assertEqual(self.task.title, "Call supplier")

    def test_foreign_task_cannot_be_changed(self):
        self.task = Task.objects.create(business=self.other_business, title="Foreign")
        turn = self.prepare({"title": "Denied"})
        self.assertNotEqual(turn.status, "awaiting_confirmation")
        self.assertFalse(turn.tool_calls.exists())
        self.task.refresh_from_db()
        self.assertEqual(self.task.title, "Foreign")

    def test_stale_review_preserves_external_change(self):
        turn = self.prepare({"title": "Proposed"})
        self.assertEqual(turn.status, "awaiting_confirmation", turn.error_code)
        self.task.description = "Changed by another employee"
        self.task.save(update_fields=["description", "updated_at"])
        self.assertEqual(self.confirm(turn).status, "failed")
        self.task.refresh_from_db()
        self.assertEqual(self.task.title, "Call supplier")
        self.assertEqual(self.task.description, "Changed by another employee")

    def test_ambiguous_name_asks_without_write(self):
        Task.objects.create(business=self.business, title=self.task.title)
        turn = self.prepare({"title": "Proposed"}, message="Update Call supplier", query="Call supplier")
        self.assertEqual(turn.status, "clarifying", turn.error_code)
        self.assertFalse(turn.tool_calls.exists())
        self.assertEqual(Task.objects.filter(title="Call supplier").count(), 2)

    def test_missing_value_can_clarify_without_write(self):
        turn = self.prepare({}, question="What deadline should I use?")
        self.assertEqual(turn.status, "clarifying", turn.error_code)
        self.assertFalse(turn.tool_calls.exists())
        self.task.refresh_from_db()
        self.assertIsNone(self.task.due_at)

    def test_invalid_date_does_not_prepare(self):
        turn = self.prepare({"due_at": "not-a-date"})
        self.assertNotEqual(turn.status, "awaiting_confirmation")
        self.assertFalse(turn.tool_calls.exists())
        self.task.refresh_from_db()
        self.assertIsNone(self.task.due_at)

    def test_domain_update_and_audit_failure_roll_back(self):
        from apps.tasks.services import update_task_details
        turn = self.prepare({"title": "Proposed"})
        self.assertEqual(turn.status, "awaiting_confirmation", turn.error_code)
        with (patch("apps.tasks.services.update_task_details", wraps=update_task_details) as update,
              patch("apps.ai_core.conversation_actions.audit_ai_tool_execution", side_effect=RuntimeError("rollback"))):
            with self.assertRaises(RuntimeError):
                self.confirm(turn)
            update.assert_called_once()
        self.task.refresh_from_db()
        self.assertEqual(self.task.title, "Call supplier")

    def test_description_requires_exact_consent_even_in_direct_mode(self):
        from apps.ai_core.models import ApprovalRequest
        turn = self.prepare({"description": "Add supplier email"})
        self.assertEqual(turn.status, "awaiting_confirmation", turn.error_code)
        self.task.refresh_from_db()
        self.assertEqual(self.task.description, "")
        self.assertFalse(ApprovalRequest.objects.exists())
        self.confirm(turn)
        self.confirm(turn)
        self.task.refresh_from_db()
        self.assertEqual(self.task.description, "Add supplier email")
        self.assertEqual(ApprovalRequest.objects.count(), 1)

    def test_explicit_refusal_and_example_block_a_bad_plan(self):
        from apps.ai_core.models import ApprovalRequest
        turn = self.prepare({"description": "Просит связаться вечером"},
                            message="Не меняй описание этой задачи. Только предложи текст «Просит связаться вечером»")
        self.assertEqual(turn.status, "completed", turn.error_code)
        self.assertIn("Изменений нет", turn.response)
        self.assertIn("Просит связаться вечером", turn.response)
        self.assertFalse(turn.tool_calls.exists())
        self.assertFalse(ApprovalRequest.objects.exists())
        self.task.refresh_from_db()
        self.assertEqual(self.task.description, "")

    def test_proposal_revalidates_scope_even_for_old_turns(self):
        from apps.ai_core.voice_policy import validate_voice_proposal
        context = {"origin": "voice"}
        payload = {"entity": "tasks", "values": {"due_at": None}}
        message = "Не меняй название, только перенеси срок на завтра"
        validate_voice_proposal(context, "crm_update", payload, message=message)
        with self.assertRaises(PermissionDenied):
            validate_voice_proposal(context, "crm_update", {**payload, "values": {"title": "Wrong"}}, message=message)
        for phrase in ("Не меняй описание", "Тек мәтінді ұсын", "Сипаттамасын өзгертпе", "Don't edit this task"):
            with self.subTest(phrase=phrase), self.assertRaises(PermissionDenied):
                validate_voice_proposal(context, "crm_update", payload, message=phrase)

    def test_protected_and_unrelated_fields_remain_unavailable(self):
        from apps.ai_core.voice_policy import validate_voice_proposal
        for values in ({}, {"status": "done"}, {"assignee": self.owner.pk}, {"client": None},
                       {"title": "Renamed", "is_archived": True}):
            with self.subTest(values=values), self.assertRaises(PermissionDenied):
                validate_voice_proposal({"origin": "voice"}, "crm_update",
                    {"entity": "tasks", "values": values})

    def test_completed_task_is_not_reopened_by_edit(self):
        self.task.status = "done"
        self.task.completed_at = timezone.now()
        self.task.save(update_fields=["status", "completed_at"])
        turn = self.prepare({"title": "Proposed"})
        if turn.status == "awaiting_confirmation":
            turn = self.confirm(turn)
        self.assertNotEqual(turn.status, "completed")
        self.task.refresh_from_db()
        self.assertEqual(self.task.title, "Call supplier")
        self.assertEqual(self.task.status, "done")
