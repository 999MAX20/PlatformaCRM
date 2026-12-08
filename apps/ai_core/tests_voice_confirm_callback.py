from datetime import datetime, time, timedelta
from unittest.mock import patch

from django.test import TestCase, override_settings
from django.utils import timezone
from rest_framework.exceptions import ValidationError
from rest_framework.test import APIClient

from apps.accounts.models import User
from apps.activities.models import ActivityEvent
from apps.activities.taxonomy import ActivityEvents
from apps.ai_core.models import ApprovalRequest
from apps.ai_core.tests_voice_callback import seed_callback_clinic
from apps.branches.models import BranchAccess
from apps.businesses.models import BusinessMember
from apps.medical.models import MedicalRoleAssignment
from apps.scheduling.availability import business_zone
from apps.scheduling.models import Appointment
from apps.tasks.models import Task


REQUEST = "Подтверди этот приём и подготовь задачу перезвонить завтра до 11:00"
SPOKEN_RU = "Подтверди этот приём и подготовь задачу перезвонить завтра до одиннадцати утра"
SPOKEN_KK = "Осы қабылдауды растаңыз және ертең сағат он бірге дейін қайта қоңырау шалу тапсырмасын дайындаңыз"


def seed_confirm_callback(suffix, password=None):
    business, north_actor, north_member, north, _, south, _ = seed_callback_clinic(suffix, password)
    north_member.crm_access["appointments"]["update"] = "business"
    north_member.save(update_fields=["crm_access"])
    south_actor = User.objects.create_user(username=f"reception-south-{suffix}",
        email=f"reception-south-{suffix}@example.test", password=password, role=User.Roles.BUSINESS_OPERATOR)
    south_member = BusinessMember.objects.create(business=business, user=south_actor, role="operator",
        business_role=north_member.business_role, crm_access=north_member.crm_access)
    BranchAccess.objects.create(member=south_member).branches.add(south.branch)
    north_assignment = MedicalRoleAssignment.objects.get(member=north_member, kind="reception")
    MedicalRoleAssignment.objects.create(member=south_member, business_role=south_member.business_role,
        kind="reception", granted_by=north_assignment.granted_by).branches.add(south.branch)
    return business, (north_actor, north), (south_actor, south), north_member


@override_settings(AI_PROVIDER="mock", AI_ENABLED=True, VOICE_INPUT_ENABLED=True, AI_QUEUE_LIVE_REQUESTS=False,
                   DENTAL_MEDICAL_RELEASE_ENABLED=True)
class FormyConfirmCallbackTests(TestCase):
    @classmethod
    def setUpTestData(cls):
        cls.business, cls.north, cls.south, cls.member = seed_confirm_callback("confirm-callback")
        _, _, _, cls.foreign, _, _, _ = seed_callback_clinic("foreign-callback")

    def setUp(self):
        self.api = APIClient()
        self.actor, self.visit = self.north
        self.open_thread(self.actor)

    def open_thread(self, actor):
        self.api.force_authenticate(actor)
        reply = self.api.post("/api/ai/conversations/", {"business": self.business.pk, "kind": "voice"}, format="json")
        self.assertEqual(reply.status_code, 201, reply.data)
        self.root = f"/api/ai/conversations/{reply.data['id']}/turns/"

    def ask(self, message=REQUEST, *, visit_id=None, direct=False, key="confirm-callback", expected=200):
        payload = {"message": message, "origin": "voice", "execution": "direct" if direct else "review", "idempotency_key": key}
        if visit_id is not None:
            payload["current_entity"] = {"entity": "appointments", "id": visit_id}
        with patch("apps.ai_core.conversation_preparation.route_turn") as route:
            reply = self.api.post(self.root, payload, format="json")
        route.assert_not_called()
        self.assertEqual(reply.status_code, expected, reply.data)
        return reply.data

    def confirm(self, turn, *, actions=None, expected=200):
        if actions is None:
            actions = [{"id": action["id"], "fingerprint": action["fingerprint"]} for action in turn["actions"]]
        reply = self.api.post(f"{self.root}{turn['id']}/confirm/", {
            "expected_revision": turn["sequence"], "actions": actions}, format="json")
        self.assertEqual(reply.status_code, expected, reply.data)
        return reply.data

    def assert_no_writes(self):
        self.visit.refresh_from_db()
        self.assertEqual(self.visit.status, Appointment.Statuses.CREATED)
        self.assertFalse(Task.objects.exists())
        self.assertFalse(ApprovalRequest.objects.exists())
        self.assertFalse(ActivityEvent.objects.filter(event_type=ActivityEvents.APPOINTMENT_CONFIRMED).exists())

    def test_both_receptionists_review_both_steps_and_replay_does_not_duplicate(self):
        for actor, visit in (self.north, self.south):
            with self.subTest(branch=visit.branch_id):
                self.open_thread(actor)
                review = self.ask(visit_id=visit.pk, direct=True)
                self.assertEqual(review["status"], "awaiting_confirmation", review)
                transition, task = review["actions"]
                self.assertEqual(transition["tool_name"], "crm_transition")
                self.assertEqual(transition["input_json"]["entity_id"], visit.pk)
                self.assertEqual(transition["input_json"]["action"], "confirm")
                self.assertEqual(task["tool_name"], "crm_create")
                self.assertEqual(task["input_json"]["values"]["appointment"], visit.pk)
                visit.refresh_from_db()
                self.assertEqual(visit.status, Appointment.Statuses.CREATED)
                self.assertFalse(Task.objects.filter(appointment=visit).exists())
                self.confirm(review, actions=[{"id": task["id"], "fingerprint": task["fingerprint"]}], expected=400)
                self.assertFalse(Task.objects.filter(appointment=visit).exists())
                completed = self.confirm(review)
                self.assertEqual((completed["status"], completed["completed_steps"]), ("completed", 2))
                self.assertEqual(self.confirm(review)["completed_steps"], 2)
                visit.refresh_from_db()
                self.assertEqual(visit.status, Appointment.Statuses.CONFIRMED)
                saved = Task.objects.get(appointment=visit)
                zone = business_zone(self.business)
                tomorrow = timezone.localdate(review["created_at"], zone) + timedelta(days=1)
                self.assertEqual((saved.assignee_id, saved.due_at), (actor.pk, datetime.combine(tomorrow, time(11), zone)))
                self.assertEqual(ApprovalRequest.objects.filter(requested_by=actor, status="executed").count(), 2)
                self.assertEqual(ActivityEvent.objects.filter(entity_id=str(visit.pk),
                    event_type=ActivityEvents.APPOINTMENT_CONFIRMED).count(), 1)
                submitted_again = self.ask(visit_id=visit.pk, key="new-request")
                self.assertEqual(submitted_again["actions"], [])
                self.assertEqual(Task.objects.filter(appointment=visit).count(), 1)

    def test_spoken_variants_and_cancellation(self):
        for index, message in enumerate((SPOKEN_RU, SPOKEN_KK)):
            review = self.ask(message, visit_id=self.visit.pk, key=f"spoken-{index}")
            self.assertEqual(review["status"], "awaiting_confirmation", review)
            cancelled = self.api.post(f"{self.root}{review['id']}/cancel/", {}, format="json")
            self.assertEqual(cancelled.data["status"], "cancelled", cancelled.data)
            self.assert_no_writes()

    def test_missing_context_clarifies_and_other_branch_and_business_are_denied(self):
        self.assertEqual(self.ask()["status"], "clarifying")
        self.ask(visit_id=self.south[1].pk, expected=403)
        self.ask(visit_id=self.foreign.pk, expected=403)
        self.assert_no_writes()

    def test_unclear_spoken_deadline_does_not_propose_either_action(self):
        wrong_time = SPOKEN_KK.replace("он бірге", "өмірге")
        response = self.ask(wrong_time, visit_id=self.visit.pk)
        self.assertEqual(response["status"], "clarifying", response)
        self.assertEqual(response["actions"], [])
        self.assert_no_writes()

    def test_failed_task_rolls_back_appointment_activity_and_approvals_then_retry_works(self):
        review = self.ask(visit_id=self.visit.pk)
        with patch("apps.ai_core.crm_writes.save_details", side_effect=ValidationError("Test task write failure")):
            failed = self.confirm(review)
        self.assertEqual((failed["status"], failed["completed_steps"]), ("failed", 0))
        self.assert_no_writes()
        retry = self.api.post(f"{self.root}{review['id']}/retry/", {"idempotency_key": "retry-callback"}, format="json")
        self.assertEqual(retry.data["status"], "awaiting_confirmation", retry.data)
        self.assertEqual(self.confirm(retry.data)["completed_steps"], 2)
        self.assertEqual(Task.objects.filter(appointment=self.visit).count(), 1)

    def test_stale_visit_or_revoked_task_permission_cannot_change_either_object(self):
        review = self.ask(visit_id=self.visit.pk)
        Appointment.objects.filter(pk=self.visit.pk).update(updated_at=timezone.now() + timedelta(seconds=2))
        self.assertEqual(self.confirm(review)["status"], "failed")
        self.assert_no_writes()
        fresh = self.ask(visit_id=self.visit.pk, key="fresh")
        self.member.crm_access["tasks"].pop("create")
        self.member.save(update_fields=["crm_access"])
        self.confirm(fresh, expected=403)
        self.assert_no_writes()
