from django.test import TestCase, override_settings
from rest_framework.test import APIClient

from apps.accounts.models import User
from apps.ai_core.models import AgentConversation, ApprovalRequest
from apps.ai_core.tool_registry import tool_call_fingerprint
from apps.businesses.models import Business, BusinessCapability, BusinessMember
from apps.tasks.models import Task


@override_settings(AI_PROVIDER="mock", AI_ENABLED=True, VOICE_INPUT_ENABLED=True,
                   AI_QUEUE_LIVE_REQUESTS=False, DEV_FULL_ACCESS_BUSINESS="")
class DentalFormyAccessTests(TestCase):
    conversations = "/api/ai/conversations/"

    @classmethod
    def setUpTestData(cls):
        cls.owner = User.objects.create_user(username="formy-clinic-owner", email="formy-clinic-owner@example.test")
        cls.clinic = Business.objects.create(owner=cls.owner, name="Formy clinic", slug="formy-dental-access",
                                            business_type="dentistry")
        cls.staff = {}
        for position in ("administrator", "doctor", "assistant"):
            account = User.objects.create_user(username=f"formy-clinic-{position}", email=f"formy-clinic-{position}@example.test")
            cls.staff[position] = BusinessMember.objects.create(business=cls.clinic, user=account,
                staff_position=position, crm_access={"tasks": {"view": "own", "update": "own"}})
        cls.other_clinic = Business.objects.create(owner=cls.owner, name="Other clinic", slug="formy-other-clinic",
                                                  business_type="dentistry")

    def setUp(self):
        self.api = APIClient()

    def open(self, actor, business=None):
        self.api.force_authenticate(actor)
        return self.api.post(self.conversations, {"business": (business or self.clinic).pk, "kind": "voice"}, format="json")

    def test_all_active_positions_have_private_history_without_agent_or_pipeline_permission(self):
        for member in self.staff.values():
            with self.subTest(position=member.staff_position):
                opened = self.open(member.user)
                self.assertEqual(opened.status_code, 201, opened.data)
                self.assertEqual(opened.data["kind"], "voice")
                result = self.api.get(self.conversations, {"business": self.clinic.pk, "kind": "voice"})
                self.assertEqual([thread["id"] for thread in result.data["results"]], [opened.data["id"]])
                self.assertEqual(self.api.post("/api/ai/tools/suggest/", {"business": self.clinic.pk, "message": "Create a task"},
                                              format="json").status_code, 403)
        self.api.force_authenticate(self.staff["doctor"].user)
        self.assertEqual(self.api.get(f'{self.conversations}{opened.data["id"]}/').status_code, 404)

    def test_review_uses_current_task_access_and_never_writes_a_peer_task(self):
        member = self.staff["doctor"]
        opened = self.open(member.user)
        thread = AgentConversation.objects.get(pk=opened.data["id"])
        mine = Task.objects.create(business=self.clinic, title="My task", assignee=member.user, created_by=self.owner)
        peer = Task.objects.create(business=self.clinic, title="Peer task",
                                   assignee=self.staff["assistant"].user, created_by=self.owner)
        turns = f"{self.conversations}{thread.pk}/turns/"

        def prepare(task, key):
            return self.api.post(turns, {"message": "Возьми эту задачу в работу", "execution": "direct", "origin": "voice",
                "current_entity": {"entity": "tasks", "id": task.pk}, "idempotency_key": key}, format="json")

        inaccessible = prepare(peer, "peer")
        self.assertEqual(inaccessible.status_code, 403, inaccessible.data)
        self.assertFalse(thread.turns.exists())
        self.assertEqual(prepare(mine, "own").status_code, 200)
        turn = thread.turns.get(idempotency_key="own")
        self.assertEqual(turn.status, "awaiting_confirmation", turn.error_code)
        self.assertEqual(turn.context_json["execution"], "review")
        mine.refresh_from_db()
        self.assertEqual(mine.status, "open")
        log = turn.tool_calls.get()
        confirm = f"{turns}{turn.pk}/confirm/"
        payload = {"expected_revision": turn.sequence, "actions": [{"id": log.pk, "fingerprint": tool_call_fingerprint(log)}]}
        response = self.api.post(confirm, payload, format="json")
        self.assertEqual(response.status_code, 200, response.data)
        mine.refresh_from_db()
        peer.refresh_from_db()
        self.assertEqual((mine.status, peer.status), ("in_progress", "open"))
        self.assertEqual(self.api.post(confirm, payload, format="json").status_code, 200)
        self.assertEqual(ApprovalRequest.objects.filter(ai_tool_call_log=log, approved_by=member.user).count(), 1)

    def test_revoked_membership_module_disabled_and_foreign_clinic_are_denied(self):
        member = self.staff["assistant"]
        self.assertIn(self.open(member.user, self.other_clinic).status_code, (403, 404))
        opened = self.open(member.user)
        self.assertEqual(opened.status_code, 201, opened.data)
        url = f'{self.conversations}{opened.data["id"]}/'
        member.is_active = False
        member.save(update_fields=["is_active"])
        self.assertEqual(self.api.get(url).status_code, 403)
        member.is_active = True
        member.save(update_fields=["is_active"])
        BusinessCapability.objects.update_or_create(business=self.clinic, module_key="ai", defaults={"is_enabled": False})
        self.assertEqual(self.api.get(url).status_code, 403)
