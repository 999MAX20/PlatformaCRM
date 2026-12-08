from datetime import datetime, time, timedelta
from unittest.mock import patch
from zoneinfo import ZoneInfo

from django.test import TestCase, override_settings
from django.utils import timezone
from rest_framework.test import APIClient

from apps.accounts.models import User
from apps.ai_core.conversation_access import create_voice_conversation
from apps.ai_core.models import AgentTurn
from apps.ai_core.tests_voice_inbox_attention import set_fixture_scope
from apps.branches.models import Branch, BranchAccess
from apps.businesses.models import BusinessMember, BusinessRole
from apps.businesses.profiles import create_profiled_business
from apps.clients.models import Client
from apps.scheduling.models import Appointment
from apps.services.models import Service
from apps.tasks.models import Task


QUESTION = "Что нужно передать следующей смене?"
ZONE = ZoneInfo("Asia/Qyzylorda")


def seed_shift_handoff(suffix, password=None):
    owner = User.objects.create_user(username=f"owner-{suffix}", email=f"owner-{suffix}@example.test", password=password)
    business = create_profiled_business(owner=owner, business_type="dentistry", timezone=str(ZONE),
                                        name=f"Учебная клиника {suffix}", slug=f"shift-{suffix}")
    service = Service.objects.create(business=business, name="Учебный осмотр", duration_minutes=30)
    day = timezone.localdate(timezone.now(), ZONE)
    actors = {"owner": owner}
    branches, visits, tasks = {}, {}, {}

    for key, name in (("north", "Север"), ("south", "Юг")):
        branch = branches[key] = Branch.objects.create(business=business, name=name)
        reception = actors[key] = User.objects.create_user(username=f"{key}-{suffix}", email=f"{key}-{suffix}@example.test",
                                                          password=password, role=User.Roles.BUSINESS_OPERATOR)
        role = BusinessRole.objects.create(business=business, name=f"Ресепшен · {name}")
        member = BusinessMember.objects.create(business=business, user=reception, role="operator", business_role=role, crm_access={
            "ai_assistant": {"view": "business", "suggest": "business"},
            **{source: {"view": "business"} for source in ("appointments", "tasks", "clients")},
        })
        BranchAccess.objects.create(member=member).branches.add(branch)
        client = Client.objects.create(business=business, full_name=f"Учебный пациент · {name}")
        starts = datetime.combine(day, time(0, 15), tzinfo=ZONE)

        def visit(status, *, hours=0, archived=False):
            start = starts + timedelta(hours=hours)
            return Appointment.objects.create(business=business, branch=branch, client=client, service=service,
                                              start_at=start, end_at=start + timedelta(minutes=30), status=status, is_archived=archived)

        visits[key] = {
            "cancelled": visit("cancelled").pk,
            "no_show": visit("no_show", hours=9).pk,
            "awaiting_confirmation": visit("created" if key == "north" else "rescheduled", hours=10).pk,
        }
        visit("confirmed", hours=11)
        visit("completed", hours=12)
        visit("cancelled", hours=24)
        visit("no_show", hours=10, archived=True)
        Task.objects.create(business=business, title=f"Завершена · {name}", status="done", appointment_id=visits[key]["cancelled"])
        Task.objects.create(business=business, title=f"Отменена · {name}", status="cancelled")
        Task.objects.create(business=business, title=f"В архиве · {name}", is_archived=True)
        tasks[key] = Task.objects.create(business=business, title=f"Связаться · {name}",
                                        appointment_id=visits[key]["cancelled"], due_at=starts - timedelta(days=1),
                                        status="in_progress" if key == "north" else "waiting").pk
    tasks["shared"] = Task.objects.create(business=business, title="Общая задача без срока").pk
    return business, actors, branches, day, visits, tasks


@override_settings(AI_PROVIDER="mock", AI_ENABLED=True, VOICE_INPUT_ENABLED=True, AI_QUEUE_LIVE_REQUESTS=False,
                   DENTAL_MEDICAL_RELEASE_ENABLED=True)
class VoiceShiftHandoffTests(TestCase):
    @classmethod
    def setUpTestData(cls):
        cls.business, cls.actors, cls.branches, cls.day, cls.visits, cls.tasks = seed_shift_handoff("main")
        cls.foreign, _, _, _, cls.foreign_visits, cls.foreign_tasks = seed_shift_handoff("foreign")

    def ask(self, actor, *, thread=None, question=QUESTION, key="shift"):
        self.api.force_authenticate(actor)
        thread = thread or create_voice_conversation(business=self.business, user=actor)
        with patch("apps.ai_core.conversation_preparation.staff_memory", side_effect=AssertionError("Unexpected model path")):
            response = self.api.post(f"/api/ai/conversations/{thread.pk}/turns/",
                                     {"message": question, "idempotency_key": key}, format="json")
        self.assertEqual(response.status_code, 200, response.data)
        self.assertEqual(response.data["status"], "completed", response.data)
        return response.data

    def setUp(self):
        self.api = APIClient()

    def test_counts_sources_and_record_access_in_two_branches(self):
        before = (list(Appointment.objects.values_list("pk", "status")), list(Task.objects.values_list("pk", "status")))
        for role, actor in self.actors.items():
            with self.subTest(role=role):
                response = self.ask(actor)
                self.assertEqual(response["actions"], [])
                brief = response["shift_handoff"]
                self.assertEqual(brief["timezone"], str(ZONE))
                areas = ("north", "south") if role == "owner" else (role,)
                filters = {"business": self.business.pk, "start_from": self.day.isoformat(),
                           "start_to": (self.day + timedelta(days=1)).isoformat(), "page_size": 100}
                for group, query in (("cancelled", {"workflow": "cancelled"}), ("no_show", {"workflow": "no_show"}),
                                     ("awaiting_confirmation", {"workflow": "planned", "confirmed": "false"})):
                    crm = self.api.get("/api/appointments/workspace/", filters | query)
                    self.assertEqual(crm.status_code, 200, crm.data)
                    section = brief["sections"][group]
                    self.assertEqual(section["count"], len(areas))
                    self.assertEqual(section["count"], crm.data["count"])
                    ids = {row["id"] for row in section["items"]}
                    self.assertEqual(ids, {row["id"] for row in crm.data["results"]})
                    self.assertEqual(ids, {self.visits[area][group] for area in areas})
                    self.assertEqual({row["label"] for row in section["items"]}, {self.branches[area].name for area in areas})
                    for pk in ids:
                        self.assertEqual(self.api.get(f"/api/appointments/{pk}/").status_code, 200)
                def task_ids(**params):
                    crm = self.api.get("/api/tasks/", {"business": self.business.pk, "status": "active", **params})
                    self.assertEqual(crm.status_code, 200, crm.data)
                    records = crm.data if isinstance(crm.data, list) else crm.data["results"]
                    return {row["id"] for row in records}

                expected = {self.tasks[key] for key in (*areas, "shared")}
                visible_appointments = ",".join(str(self.visits[key]["cancelled"]) for key in areas)
                crm_scope = (task_ids() - task_ids(relation="appointment")) | task_ids(appointment_ids=visible_appointments)
                section = brief["sections"]["open_tasks"]
                self.assertEqual(section["count"], len(expected))
                self.assertEqual({row["id"] for row in section["items"]}, expected)
                self.assertEqual(crm_scope, expected)
                for pk in expected:
                    self.assertEqual(self.api.get(f"/api/tasks/{pk}/").status_code, 200)
                self.assertEqual(self.api.get(f"/api/tasks/{self.foreign_tasks['shared']}/").status_code, 404)
                other = self.foreign_visits["north"] if role == "owner" else self.visits["south" if role == "north" else "north"]
                self.assertEqual(self.api.get(f"/api/appointments/{other['cancelled']}/").status_code, 404)
        self.assertEqual(before, (list(Appointment.objects.values_list("pk", "status")), list(Task.objects.values_list("pk", "status"))))

    def test_history_hides_previous_snapshot_on_branch_revocation(self):
        actor = self.actors["north"]
        thread = create_voice_conversation(business=self.business, user=actor)
        original = self.ask(actor, thread=thread)
        stored = AgentTurn.objects.get(pk=original["id"])
        self.assertEqual(stored.sources_json, [])
        self.assertEqual(set(stored.context_json["shift_handoff"]), {"day", "digest"})
        # Switch to a branch with equal counts. The previous links must still disappear.
        BranchAccess.objects.get(member__user=actor, member__business=self.business).branches.set([self.branches["south"]])
        replay = self.ask(actor, thread=thread)
        self.assertTrue(replay["redacted"])
        self.assertIsNone(replay["shift_handoff"])
        fresh = self.ask(actor, thread=thread, key="new")
        self.assertEqual(fresh["shift_handoff"]["sections"]["cancelled"]["items"][0]["id"], self.visits["south"]["cancelled"])

    def test_empty_appointment_day_keeps_backlog_and_denied_tasks_are_distinct(self):
        reception = self.actors["south"]
        earlier = self.ask(reception, question="Сводка передачи смены за 01.01.2030")["shift_handoff"]
        self.assertEqual(earlier["day"], "2030-01-01")
        self.assertEqual(earlier["sections"]["no_show"], {"count": 0, "items": []})
        self.assertEqual(earlier["sections"]["open_tasks"]["count"], 2)
        member = BusinessMember.objects.get(business=self.business, user=reception)
        set_fixture_scope(member, "tasks", "none")
        denied = self.ask(reception, question="Сводка передачи смены за 01.01.2030")
        self.assertIsNone(denied["shift_handoff"]["sections"]["open_tasks"])
        self.assertEqual(denied["provider_state"], "no_data")
        set_fixture_scope(member, "appointments", "none")
        denied = self.ask(reception)
        self.assertIsNone(denied["shift_handoff"])
        self.assertIn("недоступна", denied["response"])

    def test_invalid_date_is_answered_locally(self):
        invalid = self.ask(self.actors["owner"], question="Передача смены за 31.02.2026")
        self.assertIsNone(invalid["shift_handoff"])
        self.assertIn("ДД.ММ.ГГГГ", invalid["response"])

    def test_preview_does_not_limit_counts_and_stale_status_hides_previous_result(self):
        owner = self.actors["owner"]
        thread = create_voice_conversation(business=self.business, user=owner)
        for index in range(5):
            Task.objects.create(business=self.business, title=f"Новая задача {index}")
        original = self.ask(owner, thread=thread)["shift_handoff"]
        tasks = original["sections"]["open_tasks"]
        self.assertEqual(tasks["count"], 8)
        self.assertEqual(len(tasks["items"]), 5)
        Appointment.objects.filter(pk=self.visits["north"]["awaiting_confirmation"]).update(status="confirmed")
        replay = self.ask(owner, thread=thread)
        self.assertTrue(replay["redacted"])
        fresh = self.ask(owner, thread=thread, key="fresh")["shift_handoff"]
        self.assertEqual(fresh["sections"]["awaiting_confirmation"]["count"], 1)
