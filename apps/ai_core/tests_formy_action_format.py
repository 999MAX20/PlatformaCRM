from datetime import datetime, timedelta, timezone
from unittest.mock import patch

from django.test import TestCase, override_settings

from apps.ai_core.models import ApprovalRequest
from apps.ai_core.tests_conversation_execution import action_route, create_plan, create_step, output
from apps.ai_core import tests_voice_schedule as schedule_fixtures
from apps.branches.configuration import save_assignment, save_offer
from apps.branches.models import ScheduleDay
from apps.branches.services import create_branch
from apps.clients.models import Client
from apps.scheduling.models import Appointment
from apps.tasks.models import Task


@override_settings(AI_PROVIDER="mock", AI_ENABLED=True, VOICE_INPUT_ENABLED=True, AI_QUEUE_LIVE_REQUESTS=False)
class FormyActionFormatTests(TestCase):
    setUp = schedule_fixtures.VoiceScheduleConversationTests.setUp
    draft = schedule_fixtures.VoiceScheduleConversationTests.draft
    visit = schedule_fixtures.VoiceScheduleConversationTests.visit

    def ask(self, message, key, *answers, status=200, **extra):
        self.api.force_authenticate(self.owner)
        request = {"message": message, "idempotency_key": key, "origin": "voice", "execution": "direct", **extra}
        with patch("apps.ai_core.services.generate_text", side_effect=answers) as model:
            response = self.api.post(f"/api/ai/conversations/{self.thread.pk}/turns/", request, format="json")
        self.assertEqual(response.status_code, status, response.data)
        self.assertEqual(model.call_count, len(answers))
        return response.data

    def confirm(self, reply):
        response = self.api.post(f"/api/ai/conversations/{self.thread.pk}/turns/{reply['id']}/confirm/", {
            "expected_revision": reply["sequence"], "actions": [{"id": item["id"], "fingerprint": item["fingerprint"]}
                for item in reply["actions"]],
        }, format="json")
        self.assertEqual(response.status_code, 200, response.data)
        self.assertEqual(response.data["status"], "completed", response.data)

    def booking_question(self):
        first = create_branch(business=self.business, actor=self.owner, name="Северный")
        south = create_branch(business=self.business, actor=self.owner, name="Южный")
        save_offer(branch=south, actor=self.owner, service_id=self.service.pk, duration_minutes=30, price_from=100)
        save_assignment(branch=south, actor=self.owner, resource_id=self.resource.pk, service_ids=[self.service.pk])
        for resource in (None, self.resource):
            ScheduleDay.objects.create(business=self.business, branch=south, resource=resource, date="2030-11-07",
                intervals=[{"start": "09:00", "end": "18:00"}])
        patient = Client.objects.create(business=self.business, full_name="Иван Иванов")
        turn = self.ask("Запиши Ивана Иванова 7 ноября 2030 в полдень, Consultation, Anna", "visit",
            action_route(create_step("appointments")), output(self.draft(visits=[{**self.draft()["visits"][0], "time_text": "полдень"}])))
        self.assertEqual(turn["status"], "clarifying")
        self.assertEqual([option["label"] for option in turn["clarification"]["options"]], [first.name, south.name])
        self.assertEqual(turn["clarification"]["summary"]["client_id"], patient.pk)
        self.assertEqual(turn["clarification"]["summary"]["when"], "12:00 07.11.2030")
        return turn, south, patient

    def test_short_branch_answer_survives_wrong_number_without_a_new_model_call(self):
        original, south, patient = self.booking_question()
        repeat = self.ask("#99999", "wrong-choice")
        self.assertEqual(repeat["clarification"], original["clarification"])
        stale = {"turn": original["id"], "option": 1}
        self.ask(south.name, "stale-choice", clarification_choice=stale, status=409)
        turn = self.ask("Южный", "branch")
        self.assertEqual(turn["status"], "awaiting_confirmation", turn)
        self.assertEqual(turn["actions"][0]["input_json"]["preview"]["client_id"], patient.pk)
        self.assertFalse(Appointment.objects.exists())
        self.assertFalse(ApprovalRequest.objects.exists())
        self.confirm(turn)
        self.confirm(turn)
        self.assertEqual(Appointment.objects.get().branch_id, south.pk)
        self.assertEqual(Appointment.objects.get().client_id, patient.pk)

    def test_choice_must_be_the_exact_current_option(self):
        original, south, _ = self.booking_question()
        self.ask("Hidden branch", "changed-label", clarification_choice={"turn": original["id"], "option": 1}, status=409)
        self.ask(south.name, "wrong-index", clarification_choice={"turn": original["id"], "option": 0}, status=409)
        turn = self.ask(south.name, "button", clarification_choice={"turn": original["id"], "option": 1})
        self.assertEqual(turn["status"], "awaiting_confirmation", turn)
        self.assertFalse(Appointment.objects.exists())
        cancelled = self.api.post(f"/api/ai/conversations/{self.thread.pk}/turns/{turn['id']}/cancel/", {}, format="json")
        self.assertEqual(cancelled.data["status"], "cancelled")
        self.assertFalse(Appointment.objects.exists())
        self.assertFalse(ApprovalRequest.objects.exists())

    def test_task_create_and_deadline_for_that_task_are_separate_reviews(self):
        title = "Перезвонить учебному пациенту"
        new = self.ask(f"Создай задачу «{title}»", "task", action_route(create_step()), create_plan(title=title))
        self.assertEqual(new["status"], "awaiting_confirmation")
        self.assertFalse(Task.objects.exists())
        self.confirm(new)
        task = Task.objects.get()
        step = {**create_step(), "operation": "update", "target_id": task.pk}
        first = self.ask("Поставь срок этой задачи", "deadline-question", action_route(step),
                         output({"tool": None, "question": "На какое время поставить срок?"}))
        self.assertEqual(first["status"], "clarifying")
        self.assertEqual(first["clarification"]["question"], "На какое время поставить срок?")
        due = "2030-11-08T11:00:00+00:00"
        proposal = self.ask("08.11.2030 11:00", "deadline", output({"tool": "crm_update", "arguments": {
            "entity": "tasks", "entity_id": task.pk, "values": {"due_at": due}}, "question": ""}))
        self.assertEqual(proposal["status"], "awaiting_confirmation")
        self.assertEqual(proposal["actions"][0]["input_json"]["before"]["title"], title)
        task.refresh_from_db()
        self.assertIsNone(task.due_at)
        self.confirm(proposal)
        self.confirm(proposal)
        self.assertEqual(Task.objects.get().due_at, datetime.fromisoformat(due))

    def test_deadline_request_cannot_execute_an_unrelated_model_note(self):
        task = Task.objects.create(business=self.business, title="Учебная задача")
        step = {**create_step(), "operation": "update", "target_id": task.pk}
        turn = self.ask("Поставь срок этой задачи", "wrong-plan", action_route(step), output({"tool": "crm_update",
            "arguments": {"entity": "tasks", "entity_id": task.pk, "values": {"description": "Незаданное описание"}},
            "question": ""}), current_entity={"entity": "tasks", "id": task.pk})
        self.assertEqual(turn["status"], "clarifying", turn)
        self.assertEqual(turn["actions"], [])
        task.refresh_from_db()
        self.assertFalse(task.description)
        self.assertFalse(ApprovalRequest.objects.exists())

    def test_move_retains_the_selected_visit_until_review(self):
        patient = Client.objects.create(business=self.business, full_name="Учебный пациент")
        start = datetime(2030, 11, 7, 12, tzinfo=timezone.utc)
        visit = Appointment.objects.create(business=self.business, client=patient, resource=self.resource,
            service=self.service, start_at=start, end_at=start + timedelta(minutes=30), status="confirmed")
        step = {**create_step("appointments"), "operation": "transition", "target_id": visit.pk}
        focus = {"entity": "appointments", "id": visit.pk}
        first = self.ask("Перенеси этот приём на 8 ноября 2030", "move-question", action_route(step),
            output({"tool": None, "question": "На какое время перенести приём?"}), current_entity=focus)
        self.assertEqual(first["status"], "clarifying")
        turn = self.ask("15:00", "move", output({"tool": "crm_transition", "arguments": {"entity": "appointments",
            "entity_id": visit.pk, "action": "reschedule", "values": {"date": "2030-11-08", "time": "15:00",
                "time_text": "15:00", "time_basis": "business"}}, "question": ""}))
        self.assertEqual(turn["status"], "awaiting_confirmation")
        self.assertEqual(Appointment.objects.get().start_at, start)
        self.confirm(turn)
        self.confirm(turn)
        self.assertEqual(Appointment.objects.get().start_at, datetime(2030, 11, 8, 15, tzinfo=timezone.utc))
