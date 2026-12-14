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
from apps.ai_core.schedule_answer import schedule_page, today_schedule_answer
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
        ids = {row["id"] for row in rows}
        while isinstance(response.data, dict) and response.data.get("next"):
            response = self.api.get(response.data["next"])
            self.assertEqual(response.status_code, 200, response.data)
            ids.update(row["id"] for row in response.data["results"])
        return ids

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
        self.assertIn("27.11.2026 · 16", answer["response"])
        self.assertNotIn("Asia/", answer["response"])
        self.assertNotIn("#", answer["response"])
        rows = self.page(answer)["rows"]
        first = next(r for r in rows if r["id"] == overnight.pk)
        self.assertEqual(first["start"][:16], "2026-11-26T23:00")
        self.assertEqual(first["end"][:16], "2026-11-27T00:10")
        self.assertIn("cancelled", {r["status"] for r in rows})

    def page(self, answer, offset=0):
        turn = SimpleNamespace(conversation=self.thread, context_json=answer["context"])
        with bind_thread(self.thread):
            return schedule_page(turn, self.thread.owner, offset)

    def test_pages_match_the_calendar_without_duplicate_or_stale_rows(self):
        expected = []
        for count in (0, 1, 3, 5, 6, 15, 100, 101):
            with self.subTest(count=count):
                while len(expected) < count:
                    expected.append(self.appointment().pk)
                answer = self.answer()
                page = self.page(answer)
                self.assertEqual(page["count"], count)
                self.assertEqual(page["next_offset"], 100 if count > 100 else None)
                ids = [row["id"] for row in page["rows"]]
                if page["next_offset"]:
                    last = self.page(answer, page["next_offset"])
                    self.assertIsNone(last["next_offset"])
                    ids.extend(row["id"] for row in last["rows"])
                self.assertEqual(ids, expected)
                self.assertEqual(set(ids), self.calendar_ids())
        self.appointment(hour=8)
        self.assertEqual(self.page(answer, 100), {"changed": True})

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
        self.assertIn("01.11.2026", answer["response"])
        self.assertEqual(answer["context"]["schedule"]["timezone"], "America/New_York")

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
        from apps.businesses.models import BusinessMember
        actor = User.objects.create_user(username="schedule-reader", password="pass", role="staff")
        grants = {}
        for resource, action, access, boundary in (
            ("ai_assistant", "suggest", True, "business"), ("ai_assistant", "view", True, "business"),
            ("appointments", "view", allowed, scope), ("clients", "view", clients, "business"),
        ):
            if access:
                grants.setdefault(resource, {})[action] = boundary
        BusinessMember.objects.create(business=self.business, user=actor, role="specialist", crm_access=grants)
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
        self.assertIsNone(self.page(answer)["rows"][0]["patient"])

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

    def test_voice_text_turn_uses_local_day_and_no_mutation(self):
        own = self.appointment()
        before = list(Appointment.objects.values())
        turn, job = start_turn(conversation_id=self.thread.pk, user=self.owner,
            message="Что у меня сегодня?", idempotency_key="today", context={"execution": "direct"})
        with patch("django.utils.timezone.now", return_value=self.now), patch(
                "apps.ai_core.services.generate_text", return_value=output(ROUTE)) as provider:
            process_ai_job(job.pk)
        turn.refresh_from_db()
        self.assertEqual(turn.status, "completed", turn.error_code)
        self.assertNotIn(f"#{own.pk}", turn.response)
        self.assertEqual(self.page({"context": turn.context_json})["rows"][0]["id"], own.pk)
        self.assertFalse(turn.tool_calls.exists())
        provider.assert_not_called()
        self.assertEqual(list(Appointment.objects.values()), before)

    def test_router_failure_is_not_a_free_day_claim(self):
        self.appointment()
        turn, job = start_turn(conversation_id=self.thread.pk, user=self.owner,
            message="Сориентируй меня по делам на сегодня", idempotency_key="failure", context={"execution": "direct"})
        with patch("apps.ai_core.services.generate_text", side_effect=AIClientError(code="provider_unavailable")):
            process_ai_job(job.pk)
        turn.refresh_from_db()
        self.assertEqual(turn.status, "failed")
        self.assertNotIn("записей нет", turn.response)
        self.assertFalse(turn.tool_calls.exists())

    def test_previous_month_report_is_saved_in_same_voice_turn_and_matches_workspace(self):
        self.day = datetime(2026, 10, 1, tzinfo=ZoneInfo("Asia/Qyzylorda"))
        overlap = self.appointment(-1, end_at=self.day + timedelta(minutes=10))
        self.appointment(-1, end_at=self.day)
        self.appointment(10, status="completed")
        self.appointment(12, status="cancelled")
        self.appointment(13, status="no_show")
        self.appointment(31 * 24)
        self.appointment(14, is_archived=True)
        other = Branch.objects.create(business=self.business, name="South")
        self.appointment(15, branch=other)
        foreign_client = Client.objects.create(business=self.other_business, full_name="Foreign client")
        foreign_service = Service.objects.create(business=self.other_business, name="Foreign service", duration_minutes=30)
        self.appointment(business=self.other_business, client=foreign_client, service=foreign_service, branch=None, resource=None)
        request = {"message": "Собери аналитику приёмов за прошлый месяц", "mode": "work",
                   "idempotency_key": "october-report", "execution": "direct", "origin": "voice", "current_branch": self.branch.pk}
        url = f"/api/ai/conversations/{self.thread.pk}/turns/"
        self.api.force_authenticate(self.owner)
        before = list(Appointment.objects.values())
        with patch("django.utils.timezone.now", return_value=self.now), patch("apps.ai_core.services.generate_text") as provider:
            result = self.api.post(url, request, format="json")
            replay = self.api.post(url, request, format="json")
        self.assertIn(result.status_code, (200, 201), result.data)
        self.assertEqual(result.data["presentation"], "visit_report")
        report = result.data["visit_report"]
        self.assertEqual((report["from"], report["to"], report["timezone"]), ("2026-10-01", "2026-10-31", "Asia/Qyzylorda"))
        self.assertEqual(report["branch"], {"id": self.branch.pk, "name": "North"})
        self.assertEqual(report["total"], 4)
        self.assertEqual(report["counts"], {"planned": 1, "completed": 1, "cancelled": 1, "no_show": 1})
        self.assertEqual(report["visits"][0]["id"], overlap.pk)
        self.assertEqual(result.data["id"], replay.data["id"])
        self.assertEqual(self.thread.turns.count(), 1)
        self.assertEqual(result.data["actions"], [])
        provider.assert_not_called()
        self.assertEqual(list(Appointment.objects.values()), before)
        workspace = self.api.get("/api/appointments/workspace/", {"business": self.business.pk,
            "branch": self.branch.pk, "start_from": "2026-10-01", "start_to": "2026-11-01"})
        self.assertEqual(workspace.status_code, 200, workspace.data)
        self.assertEqual(workspace.data["summary"], report["counts"])
        self.assertEqual({row["id"] for row in workspace.data["results"]}, {row["id"] for row in report["visits"]})
        self.branch.is_active = False
        self.branch.save(update_fields=["is_active"])
        history = self.api.get(f"/api/ai/conversations/{self.thread.pk}/")
        self.assertTrue(history.data["turns"][0]["redacted"])
        self.assertIsNone(history.data["turns"][0]["visit_report"])

    def test_previous_month_empty_is_explicit_and_denied_scope_raises(self):
        from apps.ai_core.voice_visit_report import previous_month_report
        with bind_thread(self.thread), patch("django.utils.timezone.now", return_value=self.now):
            result = previous_month_report(SimpleNamespace(conversation=self.thread, context_json={}), "kk")
        self.assertEqual(result["context"]["provider_state"], "no_data")
        self.assertEqual(result["context"]["visit_report"]["total"], 0)
        self.assertEqual(result["references"], [])
        self.limited_actor(allowed=False)
        with bind_thread(self.thread), self.assertRaises(PermissionDenied):
            previous_month_report(SimpleNamespace(conversation=self.thread, context_json={}), "ru")
