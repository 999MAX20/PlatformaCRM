from datetime import datetime, timedelta
from unittest.mock import patch
from zoneinfo import ZoneInfo

from django.test import SimpleTestCase, TestCase, override_settings
from rest_framework.throttling import ScopedRateThrottle

from apps.ai_core import tests_voice_schedule as scheduling
from apps.ai_core.tests_conversation_execution import action_route, create_step, create_plan, output
from apps.ai_core.conversation_actions import confirm_turn
from apps.ai_core.tool_registry import tool_call_fingerprint
from apps.clients.models import Client
from apps.scheduling.models import Appointment
from apps.tasks.models import Task


TASKS = {
    "ru": "Создай задачу позвонить в учебную клинику на седьмое ноября две тысячи тридцатого года на полдень. Напомни в одиннадцать утра.",
    "kk": "Оқу клиникасына қоңырау шалу деген тапсырма жаса. екі мың отызыншы жылдың жетінші қарашасында түскі сағат он екіге қой. Таңғы сағат он бірде еске сал.",
    "en": "Create a task to call the training clinic on November seventh, twenty thirty at noon. Remind me at eleven that morning.",
}
MOVES = {
    "ru": "Перенеси эту запись на седьмое ноября две тысячи тридцатого года на три часа дня.",
    "kk": "Осы жазбаны екі мың отызыншы жылдың жетінші қарашасында түстен кейінгі сағат үш ке ауыстыр.",
    "en": "Reschedule this appointment to three in the afternoon on November seventh, twenty thirty.",
}
MOVE_CLOCKS = {"ru": "три часа дня", "kk": "түстен кейінгі сағат үш ке", "en": "three in the afternoon"}


@override_settings(AI_PROVIDER="mock", AI_ENABLED=True, VOICE_INPUT_ENABLED=True, AI_QUEUE_LIVE_REQUESTS=False)
class VoiceLiveRegressionTests(TestCase):
    visit = scheduling.VoiceScheduleConversationTests.visit

    def setUp(self):
        scheduling.VoiceScheduleConversationTests.setUp(self)
        # Transaction rollback reuses the owner ID but does not reset DRF's cache.
        key = ScopedRateThrottle.cache_format % {"scope": "ai_assistant", "ident": self.owner.pk}
        ScopedRateThrottle.cache.delete(key)
        self.addCleanup(ScopedRateThrottle.cache.delete, key)
        self.business.timezone = "Asia/Qyzylorda"
        self.business.save(update_fields=["timezone"])
        self.person = Client.objects.create(business=self.business, full_name="Alex Example")
        self.api.force_authenticate(self.owner)
        self.when = datetime(2030, 11, 7, 12, tzinfo=ZoneInfo(self.business.timezone))

    def post(self, message, replies, current=None, key="live-replay"):
        body = {"message": message, "idempotency_key": key, "origin": "voice", "execution": "direct"}
        if current:
            body["current_entity"] = current
        with patch("apps.ai_core.services.generate_text", side_effect=replies):
            response = self.api.post(f"/api/ai/conversations/{self.thread.pk}/turns/", body, format="json")
        self.assertEqual(response.status_code, 200, response.data)
        return self.thread.turns.latest("sequence")

    def confirm(self, turn):
        actions = [{"id": log.pk, "fingerprint": tool_call_fingerprint(log)} for log in turn.tool_calls.all()]
        for _ in range(2):
            result, _ = confirm_turn(conversation_id=self.thread.pk, turn_id=turn.pk, user=self.owner,
                actions=actions, expected_revision=turn.sequence)
            self.assertEqual(result.status, "completed", result.error_code)

    def task(self, lang):
        year = 2026 if lang == "kk" else 2030
        turn = self.post(TASKS[lang], [action_route(create_step(request=TASKS[lang])),
            create_plan(title="Call training clinic", client=self.person.pk, assignee=self.owner.pk,
                due_at=f"{year}-11-07T12:00:00+05:00", reminder_at=f"{year}-11-07T11:00:00+05:00")])
        self.assertEqual(turn.status, "awaiting_confirmation", turn.response)
        values = turn.tool_calls.get().input_json["values"]
        self.assertIsNone(values.get("client"))
        self.assertEqual(datetime.fromisoformat(values["due_at"]), self.when)
        self.assertEqual(datetime.fromisoformat(values["reminder_at"]), self.when - timedelta(hours=1))
        self.assertFalse(Task.objects.exists())
        self.confirm(turn)
        task = Task.objects.get()
        self.assertIsNone(task.client_id)
        self.assertEqual(task.due_at, self.when)
        self.assertEqual(task.reminder_at, self.when - timedelta(hours=1))

    def move(self, lang):
        appointment = Appointment.objects.create(business=self.business, client=self.person,
            resource=self.resource, service=self.service, start_at=self.when,
            end_at=self.when + timedelta(minutes=30), status="confirmed")
        before = Appointment.objects.values().get(pk=appointment.pk)
        step = {**create_step("appointments", request=MOVES[lang]), "operation": "transition",
            "target_id": None if lang == "kk" else appointment.pk,
            "query": MOVES[lang] if lang == "ru" else str(appointment.pk)}
        turn = self.post(MOVES[lang], [action_route(step), output({"tool": "crm_transition",
            "arguments": {"entity": "appointments", "entity_id": appointment.pk, "action": "reschedule",
                "values": {"date": "2030-11-07", "time": "15:00", "time_text": MOVE_CLOCKS[lang],
                           "time_basis": "business", "resource": self.resource.pk}}, "question": ""})],
            {"entity": "appointments", "id": appointment.pk})
        self.assertEqual(turn.status, "awaiting_confirmation", turn.response)
        self.assertEqual(Appointment.objects.values().get(pk=appointment.pk), before)
        self.confirm(turn)
        appointment.refresh_from_db()
        self.assertEqual(appointment.start_at, self.when.replace(hour=15))
        self.assertEqual(Appointment.objects.count(), 1)

    def test_ru_task(self): self.task("ru")
    def test_kk_task(self): self.task("kk")
    def test_en_task(self): self.task("en")
    def test_ru_move(self): self.move("ru")
    def test_kk_move(self): self.move("kk")
    def test_en_move(self): self.move("en")

    def test_explicit_client_id_is_preserved(self):
        message = f"Create task Call for client #{self.person.pk}"
        turn = self.post(message, [action_route(create_step(request=message)), create_plan(title="Call", client=self.person.pk)])
        self.assertEqual(turn.status, "awaiting_confirmation", turn.response)
        self.confirm(turn)
        self.assertEqual(Task.objects.get().client_id, self.person.pk)

    def test_named_client_and_relative_deadline_are_preserved(self):
        from django.utils import timezone
        due = (timezone.now() + timedelta(days=1)).replace(microsecond=0)
        message = "Create task Call Alex Example tomorrow"
        turn = self.post(message, [action_route(create_step(request=message)),
            create_plan(title="Call Alex Example", client=self.person.pk, due_at=due.isoformat())])
        self.assertEqual(turn.status, "awaiting_confirmation", turn.response)
        self.confirm(turn)
        task = Task.objects.get()
        self.assertEqual(task.client_id, self.person.pk)
        self.assertEqual(task.due_at, due)

    def test_selected_client_pronoun_preserves_requested_link(self):
        message = "Create a Call task for this client"
        turn = self.post(message, [action_route(create_step(request=message)), create_plan(title="Call", client=self.person.pk)],
            {"entity": "clients", "id": self.person.pk})
        self.assertEqual(turn.status, "awaiting_confirmation", turn.response)
        self.confirm(turn)
        self.assertEqual(Task.objects.get().client_id, self.person.pk)

    def pending_client_task(self):
        message = f"Create task for client #{self.person.pk}"
        turn = self.post(message, [action_route(create_step(request=message)),
            output({"tool": None, "arguments": {}, "question": "What task?"})], key="question")
        self.assertEqual(turn.status, "clarifying")
        self.assertFalse(Task.objects.exists())

    def test_explicit_client_survives_title_clarification(self):
        self.pending_client_task()
        turn = self.post("Call", [create_plan(title="Call", client=self.person.pk)])
        self.assertEqual(turn.status, "awaiting_confirmation", turn.response)
        self.assertFalse(Task.objects.exists())
        self.confirm(turn)
        self.assertEqual(Task.objects.get().client_id, self.person.pk)

    def test_new_task_does_not_inherit_pending_client(self):
        self.pending_client_task()
        message = "Create a new task Call supplier"
        turn = self.post(message, [action_route(create_step(request=message)),
            create_plan(title="Call supplier", client=self.person.pk)])
        self.assertEqual(turn.status, "awaiting_confirmation", turn.response)
        self.confirm(turn)
        self.assertIsNone(Task.objects.get().client_id)

    def test_foreign_selected_appointment_denied_before_model(self):
        from apps.services.models import Service
        person = Client.objects.create(business=self.other_business, full_name="Foreign")
        service = Service.objects.create(business=self.other_business, name="Foreign service")
        foreign = Appointment.objects.create(business=self.other_business, client=person, service=service, start_at=self.when,
            end_at=self.when + timedelta(minutes=30), status="confirmed")
        with patch("apps.ai_core.services.generate_text") as provider:
            response = self.api.post(f"/api/ai/conversations/{self.thread.pk}/turns/", {
                "message": MOVES["en"], "idempotency_key": "foreign", "origin": "voice", "execution": "direct",
                "current_entity": {"entity": "appointments", "id": foreign.pk}}, format="json")
        self.assertEqual(response.status_code, 403)
        provider.assert_not_called()
        self.assertFalse(self.thread.turns.exists())

    def test_no_selected_card_does_not_trust_model_target(self):
        appointment = Appointment.objects.create(business=self.business, client=self.person,
            resource=self.resource, service=self.service, start_at=self.when,
            end_at=self.when + timedelta(minutes=30), status="confirmed")
        step = {**create_step("appointments", request=MOVES["en"]), "operation": "transition",
            "target_id": appointment.pk, "query": str(appointment.pk)}
        turn = self.post(MOVES["en"], [action_route(step)])
        self.assertEqual(turn.status, "clarifying")
        self.assertFalse(turn.tool_calls.exists())
        appointment.refresh_from_db()
        self.assertEqual(appointment.start_at, self.when)

    def test_explicit_other_id_outranks_selected_card(self):
        rows = [Appointment.objects.create(business=self.business, client=self.person, service=self.service,
            resource=self.resource, start_at=self.when + timedelta(hours=offset),
            end_at=self.when + timedelta(hours=offset, minutes=30), status="confirmed") for offset in (0, 1)]
        message = f"Reschedule appointment #{rows[1].pk} to November 7 2030 at 15:00"
        step = {**create_step("appointments", request=message), "operation": "transition",
            "target_id": rows[0].pk, "query": str(rows[0].pk)}
        turn = self.post(message, [action_route(step), output({"tool": "crm_transition", "arguments": {
            "entity": "appointments", "entity_id": rows[1].pk, "action": "reschedule",
            "values": {"date": "2030-11-07", "time": "15:00", "time_text": "15:00",
                       "time_basis": "business", "resource": self.resource.pk}}, "question": ""})],
            {"entity": "appointments", "id": rows[0].pk})
        self.assertEqual(turn.status, "awaiting_confirmation", turn.response)
        self.confirm(turn)
        for row in rows:
            row.refresh_from_db()
        self.assertEqual(rows[0].start_at, self.when)
        self.assertEqual(rows[1].start_at, self.when.replace(hour=15))


class TaskYearGroundingTests(SimpleTestCase):
    def test_explicit_kazakh_year_preserves_wall_time_from_utc_model_dates(self):
        from types import SimpleNamespace
        from apps.ai_core.task_plan_grounding import explicit_task_year, preserve_task_year
        values = {"due_at": "2026-11-07T07:00:00Z", "reminder_at": "2026-11-07T06:00:00Z"}
        preserve_task_year(values, explicit_task_year(TASKS["kk"]), SimpleNamespace(timezone="Asia/Qyzylorda"))
        self.assertEqual(values, {"due_at": "2030-11-07T12:00:00+05:00", "reminder_at": "2030-11-07T11:00:00+05:00"})

    def test_relative_ambiguous_and_cross_year_dates_are_not_rewritten(self):
        from types import SimpleNamespace
        from apps.ai_core.task_plan_grounding import explicit_task_year, preserve_task_year
        self.assertIsNone(explicit_task_year("Ертең сағат он екіге тапсырма жаса"))
        self.assertIsNone(explicit_task_year("2030 жылдың жетінші қарашасында немесе 2031 жылдың жетінші қарашасында"))
        self.assertEqual(explicit_task_year("екі мың отыз бірінші жылдың жетінші қарашасында"), 2031)
        self.assertIsNone(explicit_task_year("2030 жылғы есепті ертең дайында"))
        self.assertIsNone(explicit_task_year('«2030 жылдың жетінші қарашасында» атты есепті дайында'))
        values = {"due_at": "2031-01-01T01:00:00+05:00", "reminder_at": "2030-12-31T23:00:00+05:00"}
        before = dict(values)
        preserve_task_year(values, 2031, SimpleNamespace(timezone="Asia/Qyzylorda"))
        self.assertEqual(values, before)

    def test_invalid_date_type_is_rejected_without_attribute_error(self):
        from types import SimpleNamespace
        from apps.ai_core.task_plan_grounding import preserve_task_year
        with self.assertRaises(ValueError):
            preserve_task_year({"due_at": 2030}, 2030, SimpleNamespace(timezone="Asia/Qyzylorda"))
