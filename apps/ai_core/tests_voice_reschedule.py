from datetime import datetime, timedelta, timezone
import json
from types import SimpleNamespace
from unittest.mock import patch

from django.test import SimpleTestCase, TestCase, override_settings

from apps.ai_core import tests_voice_schedule as scheduling
from apps.ai_core.crm_planner import plan_response_contract
from apps.ai_core.models import ApprovalRequest
from apps.ai_core.tests_conversation_execution import action_route, create_step, output
from apps.ai_core.voice_reschedule import resolve_reschedule
from apps.clients.models import Client
from apps.scheduling.models import Appointment


def timing(**changes):
    return {"date": "2030-11-07", "time": "15:00", "time_text": "15:00", "time_basis": "business", **changes}


class VoiceRescheduleClockTests(SimpleTestCase):
    def resolve(self, values, message, zone="Asia/Qyzylorda", memory=None):
        return resolve_reschedule(values, message=message, business=SimpleNamespace(timezone=zone),
                                  memory=memory, target_id=42)["start_at"]

    def test_voice_planner_shows_reschedule_with_required_values(self):
        contract = plan_response_contract("appointments", SimpleNamespace(pk=42), {"crm_transition"}, voice_appointment=True)
        shapes = json.loads(contract.split("descriptions are not literal field values): ", 1)[1])
        move, = [shape["arguments"] for shape in shapes if shape["arguments"]["action"] == "reschedule"]
        self.assertEqual(set(move["values"]), {"date", "time", "time_text", "time_basis"})
        other, = [shape["arguments"] for shape in shapes if shape["arguments"]["action"] != "reschedule"]
        self.assertNotIn("reschedule", other["action"])
        self.assertEqual(other["values"], {})

    def test_employee_local_clock_in_three_languages(self):
        for phrase in ("три часа дня", "түстен кейінгі сағат үш ке", "three in the afternoon", "15:00"):
            with self.subTest(phrase=phrase):
                self.assertEqual(self.resolve(timing(time_text=phrase), f"2030-11-07 {phrase}"), "2030-11-07T15:00:00+05:00")

    def test_explicit_utc_preserves_instant(self):
        self.assertEqual(self.resolve(timing(time_text="15:00 по UTC", time_basis="utc"),
                                      "Перенеси на 2030-11-07 в 15:00 по UTC"), "2030-11-07T15:00:00+00:00")

    def test_clarify_when_evidence_is_missing_ambiguous_or_disagrees(self):
        for values, message in (
            ({"start_at": "2030-11-07T15:00:00Z"}, "Перенеси на 15:00"),
            (timing(time="10:00", time_text="три часа дня"), "Перенеси на три часа дня"),
            (timing(time_text="три"), "Перенеси на три"),
            (timing(time_text="3:00"), "Перенеси на 13:00"),
            (timing(time_basis="utc"), "Перенеси на 15:00"),
            (timing(time="03:00", time_text="3:00"), "Move to 3:00 pm"),
            (timing(), "Перенеси не в 15:00, а в 16:00"),
            (timing(), "Перенеси на 15:00 +03:00"),
            (timing(), "Перенеси на 15:00 UTC"),
        ):
            with self.subTest(values=values, message=message), self.assertRaises(ValueError):
                self.resolve(values, message)

    def test_nonexistent_and_ambiguous_local_time_require_clarification(self):
        for day, hour in (("2030-03-10", "02:30"), ("2030-11-03", "01:30")):
            with self.subTest(day=day), self.assertRaises(ValueError):
                self.resolve(timing(date=day, time=hour, time_text=hour), f"Move to {day} at {hour}", "America/New_York")

    def test_date_only_answer_preserves_time_for_the_same_pending_appointment(self):
        step = {"entity": "appointments", "operation": "transition", "target_id": 42}
        memory = {"pending": {"state": "superseded", "question": "Which date?", "turn_id": 1, "plan": {"steps": [step]}},
                  "messages": [{"source_id": "TURN-1", "text": "Move to 15:00"}]}
        self.assertEqual(self.resolve(timing(), "07.11.2030", memory=memory), "2030-11-07T15:00:00+05:00")
        with self.assertRaises(ValueError):
            self.resolve(timing(), "08.11.2030", memory=memory)
        with self.assertRaises(ValueError):
            self.resolve(timing(), "Move to 16:00", memory=memory)
        step["target_id"] = 17
        with self.assertRaises(ValueError):
            self.resolve(timing(), "07.11.2030", memory=memory)


@override_settings(AI_PROVIDER="mock", AI_ENABLED=True, VOICE_INPUT_ENABLED=True, AI_QUEUE_LIVE_REQUESTS=False)
class VoiceRescheduleEndpointTests(TestCase):
    visit = scheduling.VoiceScheduleConversationTests.visit

    def setUp(self):
        scheduling.VoiceScheduleConversationTests.setUp(self)
        self.business.timezone = "Asia/Qyzylorda"
        self.business.save(update_fields=["timezone"])
        self.start = datetime(2030, 11, 7, 7, tzinfo=timezone.utc)
        patient = Client.objects.create(business=self.business, full_name="Synthetic patient")
        self.appointment = Appointment.objects.create(business=self.business, client=patient, resource=self.resource,
            service=self.service, start_at=self.start, end_at=self.start + timedelta(minutes=30), status="confirmed")
        self.api.force_authenticate(self.owner)

    def test_explicit_selected_visit_confirmation_is_reviewed_and_replayed_once(self):
        from apps.ai_core.conversation_actions import confirm_turn
        from apps.ai_core.models import AgentTurn
        from apps.ai_core.tool_registry import tool_call_fingerprint
        from apps.activities.models import ActivityEvent
        from apps.activities.taxonomy import ActivityEvents

        self.appointment.status = "created"
        self.appointment.save(update_fields=["status"])
        root = f"/api/ai/conversations/{self.thread.pk}/turns/"
        with patch("apps.ai_core.conversation_preparation.route_turn") as route:
            response = self.api.post(root, {"message": "Подтверди этот приём", "idempotency_key": "confirm-visit",
                "origin": "voice", "execution": "direct", "current_entity": {"entity": "appointments", "id": self.appointment.pk}}, format="json")
            route.assert_not_called()
        self.assertEqual(response.status_code, 200, response.data)
        turn = AgentTurn.objects.get(pk=response.data["id"])
        self.assertEqual(turn.status, "awaiting_confirmation", response.data)
        log = turn.tool_calls.get()
        self.assertEqual(log.input_json["action"], "confirm")
        self.appointment.refresh_from_db()
        self.assertEqual(self.appointment.status, "created")
        arguments = dict(conversation_id=self.thread.pk, turn_id=turn.pk, user=self.owner,
            expected_revision=turn.sequence, actions=[{"id": log.pk, "fingerprint": tool_call_fingerprint(log)}])
        self.assertEqual(confirm_turn(**arguments)[0].status, "completed")
        self.assertEqual(confirm_turn(**arguments)[0].status, "completed")
        self.appointment.refresh_from_db()
        self.assertEqual(self.appointment.status, "confirmed")
        self.assertEqual(ActivityEvent.objects.filter(business=self.business, entity_type="Appointment",
            entity_id=str(self.appointment.pk), event_type=ActivityEvents.APPOINTMENT_CONFIRMED).count(), 1)

    def test_explicit_visit_confirmation_requires_selected_context(self):
        response = self.api.post(f"/api/ai/conversations/{self.thread.pk}/turns/", {
            "message": "Confirm this appointment", "idempotency_key": "no-context",
        }, format="json")
        self.assertEqual(response.status_code, 200, response.data)
        self.assertEqual(response.data["status"], "clarifying")
        self.assertEqual(response.data["actions"], [])

    def test_wrong_provider_iso_and_wrong_interpreted_hour_never_reach_review(self):
        message = "Перенеси эту запись 7 ноября 2030 на три часа дня"
        step = {**create_step("appointments", request=message), "operation": "transition", "target_id": self.appointment.pk}
        for key, values in (("old-zone", {"start_at": "2030-11-07T15:00:00Z"}),
                            ("wrong-hour", timing(time="10:00", time_text="три часа дня"))):
            proposal = {"tool": "crm_transition", "arguments": {"entity": "appointments", "entity_id": self.appointment.pk,
                        "action": "reschedule", "values": values}, "question": ""}
            with self.subTest(key=key), patch("apps.ai_core.services.generate_text", side_effect=[action_route(step), output(proposal)]):
                response = self.api.post(f"/api/ai/conversations/{self.thread.pk}/turns/", {
                    "message": message, "idempotency_key": key, "origin": "voice", "execution": "direct",
                    "current_entity": {"entity": "appointments", "id": self.appointment.pk},
                }, format="json")
                self.assertEqual(response.status_code, 200, response.data)
                self.assertEqual(response.data["status"], "clarifying", response.data)
                self.assertEqual(response.data["actions"], [])
                self.appointment.refresh_from_db()
                self.assertEqual(self.appointment.start_at, self.start)
                self.assertFalse(ApprovalRequest.objects.exists())
