import json
from datetime import datetime, timedelta
from types import SimpleNamespace
from unittest.mock import patch
from zoneinfo import ZoneInfo

from django.test import SimpleTestCase, TestCase, override_settings
from rest_framework.exceptions import PermissionDenied

from apps.ai_core import tests_voice_direct as fixtures
from apps.ai_core.agent_runtime import bind_thread
from apps.ai_core.ai_client import AIClientError
from apps.ai_core.conversation_access import create_voice_conversation
from apps.ai_core.conversation_router import parse_route
from apps.ai_core.conversation_state import start_turn
from apps.ai_core.schedule_answer import today_schedule_answer
from apps.ai_core.services import process_ai_job
from apps.ai_core.tests_conversation_execution import output
from apps.branches.models import Branch
from apps.clients.models import Client
from apps.scheduling.models import Appointment, Resource
from apps.services.models import Service


ROUTE = {"intent": "answer", "question": "", "steps": [], "period": None,
         "read": {"entity": "appointments", "query": "", "schedule": "today"}}


class TodayRouteTests(SimpleTestCase):
    def test_today_schedule_has_bounded_read_route(self):
        route = {"intent": "answer", "question": "", "steps": [], "period": None,
                 "read": {"entity": "appointments", "query": "", "schedule": "today"}}
        result = parse_route(json.dumps(route), {"available_records": {}, "fresh_references": []})
        self.assertEqual(result["read"], route["read"])

    def test_schedule_cannot_smuggle_other_filters(self):
        for read in ({"schedule": "tomorrow"}, {"entity": "clients"}, {"query": "other"}, {"archive": "all"}):
            with self.subTest(read=read), self.assertRaises(AIClientError):
                parse_route(json.dumps({**ROUTE, "read": {**ROUTE["read"], **read}}),
                            {"available_records": {}, "fresh_references": []})


@override_settings(AI_PROVIDER="mock", AI_ENABLED=True, VOICE_INPUT_ENABLED=True, AI_QUEUE_LIVE_REQUESTS=False)
class TodayScheduleTests(TestCase):
    def setUp(self):
        fixtures.VoiceDirectTests.setUp(self)
        self.business.timezone = "Asia/Qyzylorda"
        self.business.save(update_fields=["timezone"])
        self.now = datetime(2026, 11, 26, 20, 30, tzinfo=ZoneInfo("UTC"))
        self.day = datetime(2026, 11, 27, tzinfo=ZoneInfo("Asia/Qyzylorda"))
        self.client = Client.objects.create(business=self.business, full_name="Visible client")
        self.service = Service.objects.create(business=self.business, name="Consultation", duration_minutes=30, price_from=100)
        self.resource = Resource.objects.create(business=self.business, name="Anna", resource_type="staff", linked_user=self.owner)
        self.branch = Branch.objects.create(business=self.business, name="North")

    def appointment(self, hour=10, **values):
        start = self.day + timedelta(hours=hour)
        return Appointment.objects.create(**{"business": self.business, "client": self.client,
            "service": self.service, "resource": self.resource, "branch": self.branch,
            "start_at": start, "end_at": start + timedelta(minutes=30), **values})

    def answer(self, *, branch=None, language="ru"):
        context = {"current_branch": branch} if branch else {}
        with bind_thread(self.thread), patch("django.utils.timezone.now", return_value=self.now):
            return today_schedule_answer(SimpleNamespace(conversation=self.thread, context_json=context), language)

    def calendar_ids(self, branch=None):
        self.api.force_authenticate(self.owner)
        params = {"business": self.business.pk, "start_from": self.day.date().isoformat(),
                  "start_to": (self.day.date() + timedelta(days=1)).isoformat()}
        if branch:
            params["branch"] = branch
        response = self.api.get("/api/appointments/", params)
        self.assertEqual(response.status_code, 200, response.data)
        rows = response.data["results"] if isinstance(response.data, dict) else response.data
        return {row["id"] for row in rows}

    def ids(self, answer):
        return {row["id"] for row in answer["references"]}

    def test_today_matches_calendar_overlap_and_all_statuses_beyond_eight(self):
        for hour in range(10):
            self.appointment(hour)
        overnight = self.appointment(-1, end_at=self.day + timedelta(minutes=10))
        for status in ("cancelled", "completed", "no_show", "confirmed", "rescheduled"):
            self.appointment(14, status=status)
        self.appointment(-1, end_at=self.day)
        self.appointment(24)
        self.appointment(11, is_archived=True)
        answer = self.answer()
        self.assertEqual(self.ids(answer), self.calendar_ids())
        self.assertEqual(len(answer["references"]), 16)
        self.assertIn(overnight.pk, self.ids(answer))
        self.assertIn("2026-11-27 (Asia/Qyzylorda)", answer["response"])
        self.assertIn("Отменена", answer["response"])
        self.assertIn("Всего: 16. Показано: 16.", answer["response"])

    def test_selected_branch_matches_calendar_and_foreign_branch_denied(self):
        own = self.appointment()
        other = Branch.objects.create(business=self.business, name="South")
        self.appointment(11, branch=other)
        answer = self.answer(branch=self.branch.pk)
        self.assertEqual(self.ids(answer), {own.pk})
        self.assertEqual(self.ids(answer), self.calendar_ids(self.branch.pk))
        foreign = Branch.objects.create(business=self.other_business, name="Secret")
        with self.assertRaises(PermissionDenied):
            self.answer(branch=foreign.pk)

    def test_day_with_dst_change_matches_calendar(self):
        self.business.timezone = "America/New_York"
        self.business.save(update_fields=["timezone"])
        self.now = datetime(2026, 11, 1, 16, tzinfo=ZoneInfo("UTC"))
        self.day = datetime(2026, 11, 1, tzinfo=ZoneInfo("America/New_York"))
        for hour in (0, 1, 2, 23, 24):
            self.appointment(hour)
        answer = self.answer()
        self.assertEqual(len(answer["references"]), 4)
        self.assertEqual(self.ids(answer), self.calendar_ids())
        self.assertIn("2026-11-01 (America/New_York)", answer["response"])

    def test_other_business_records_do_not_enter_result(self):
        own = self.appointment()
        foreign_client = Client.objects.create(business=self.other_business, full_name="Foreign client")
        foreign_service = Service.objects.create(business=self.other_business, name="Foreign service", duration_minutes=30)
        self.appointment(business=self.other_business, client=foreign_client, service=foreign_service, branch=None, resource=None)
        answer = self.answer()
        self.assertEqual(self.ids(answer), {own.pk})
        self.assertNotIn("Foreign", answer["response"])

    def limited_actor(self, *, scope="own", allowed=True, clients=False):
        from apps.accounts.models import User
        from apps.businesses.models import BusinessMember, BusinessRole, RolePermission
        actor = User.objects.create_user(username="schedule-reader", password="pass", role="staff")
        role = BusinessRole.objects.create(business=self.business, name="Schedule reader")
        for resource, action, access, boundary in (
            ("ai_assistant", "suggest", True, "business"), ("ai_assistant", "view", True, "business"),
            ("appointments", "view", allowed, scope), ("clients", "view", clients, "business"),
        ):
            RolePermission.objects.create(business_role=role, resource=resource, action=action,
                scope=boundary if access else "none", is_allowed=access)
        BusinessMember.objects.create(business=self.business, user=actor, role="specialist", business_role=role)
        self.owner = actor
        self.thread = create_voice_conversation(business=self.business, user=actor)
        return actor

    def test_own_role_matches_calendar_without_hidden_client_name(self):
        actor = self.limited_actor()
        visible_resource = Resource.objects.create(business=self.business, name="Own specialist", resource_type="staff", linked_user=actor)
        own = self.appointment(resource=visible_resource)
        self.appointment(11)
        answer = self.answer()
        self.assertEqual(self.ids(answer), {own.pk})
        self.assertEqual(self.ids(answer), self.calendar_ids())
        self.assertNotIn(self.client.full_name, json.dumps(answer, ensure_ascii=False))

    def test_denied_source_is_not_reported_as_empty_day(self):
        self.limited_actor(allowed=False)
        with self.assertRaises(PermissionDenied):
            self.answer()

    def test_selected_branch_requires_existing_context_permission(self):
        self.limited_actor(scope="business")
        self.appointment()
        with self.assertRaises(PermissionDenied):
            self.answer(branch=self.branch.pk)

    def test_empty_day_is_explicit_and_has_no_invented_sources(self):
        answer = self.answer(language="en")
        self.assertIn("No accessible appointments", answer["response"])
        self.assertEqual(answer["sources"], [])
        self.assertEqual(answer["context"]["provider_state"], "no_data")

    def test_bounded_output_states_real_total(self):
        for hour in (8, 9, 10):
            self.appointment(hour)
        with patch("apps.ai_core.schedule_answer.MAX_SHOWN", 2):
            answer = self.answer()
        self.assertEqual(answer["context"]["schedule"]["count"], 3)
        self.assertEqual(len(answer["references"]), 2)
        self.assertIn("Остальные записи", answer["response"])

    def test_voice_text_turn_uses_one_router_and_no_mutation(self):
        own = self.appointment()
        before = list(Appointment.objects.values())
        turn, job = start_turn(conversation_id=self.thread.pk, user=self.owner,
            message="Что у меня сегодня?", idempotency_key="today", context={"execution": "direct"})
        with patch("django.utils.timezone.now", return_value=self.now), patch(
                "apps.ai_core.services.generate_text", return_value=output(ROUTE)) as provider:
            process_ai_job(job.pk)
        turn.refresh_from_db()
        self.assertEqual(turn.status, "completed", turn.error_code)
        self.assertIn(f"#{own.pk}", turn.response)
        self.assertFalse(turn.tool_calls.exists())
        provider.assert_called_once()
        self.assertEqual(list(Appointment.objects.values()), before)

    def test_router_failure_is_not_a_free_day_claim(self):
        self.appointment()
        turn, job = start_turn(conversation_id=self.thread.pk, user=self.owner,
            message="Что у меня сегодня?", idempotency_key="failure", context={"execution": "direct"})
        with patch("apps.ai_core.services.generate_text", side_effect=AIClientError(code="provider_unavailable")):
            process_ai_job(job.pk)
        turn.refresh_from_db()
        self.assertEqual(turn.status, "failed")
        self.assertNotIn("записей нет", turn.response)
        self.assertFalse(turn.tool_calls.exists())
