from datetime import datetime, timedelta
from unittest.mock import patch
from zoneinfo import ZoneInfo

from django.test import TestCase, override_settings
from rest_framework.test import APIClient

from apps.accounts.models import User
from apps.ai_core.conversation_access import create_voice_conversation
from apps.branches.models import Branch, BranchAccess
from apps.businesses.models import BusinessMember, BusinessRole
from apps.businesses.profiles import create_profiled_business
from apps.clients.models import Client
from apps.medical.models import MedicalRoleAssignment
from apps.scheduling.models import Appointment
from apps.services.models import Service


@override_settings(AI_PROVIDER="mock", AI_ENABLED=True, VOICE_INPUT_ENABLED=True, AI_QUEUE_LIVE_REQUESTS=False,
                   DENTAL_MEDICAL_RELEASE_ENABLED=True)
class VoiceVisitIntervalTests(TestCase):
    def setUp(self):
        owner = User.objects.create_user(username="interval-owner", email="interval-owner@example.test")
        self.business = create_profiled_business(owner=owner, name="Interval clinic", slug="formy-interval-clinic",
            business_type="dentistry", timezone="Asia/Qyzylorda")
        self.branch = Branch.objects.create(business=self.business, name="Visible clinic")
        self.private = Branch.objects.create(business=self.business, name="Private clinic")
        self.reception = User.objects.create_user(username="interval-reception", email="interval-reception@example.test",
                                                 role=User.Roles.BUSINESS_OPERATOR)
        role = BusinessRole.objects.create(business=self.business, name="Reception")
        member = BusinessMember.objects.create(business=self.business, user=self.reception, role="operator", business_role=role,
            crm_access={"ai_assistant": {"suggest": "business"}, "appointments": {"view": "business", "create": "business"},
                        "clients": {"view": "business"}})
        self.access = BranchAccess.objects.create(member=member)
        self.access.branches.add(self.branch)
        assignment = MedicalRoleAssignment.objects.create(member=member, business_role=role, kind="reception", granted_by=owner)
        assignment.branches.add(self.branch)
        self.thread = create_voice_conversation(business=self.business, user=self.reception)
        self.api = APIClient()
        self.api.force_authenticate(self.reception)

    def visit(self, branch, hour, minute=0, duration=30, day=2):
        business = branch.business
        start = datetime(2030, 12, day, hour, minute, tzinfo=ZoneInfo("Asia/Qyzylorda"))
        patient = Client.objects.create(business=business, full_name="Synthetic interval patient")
        service = Service.objects.create(business=business, name="Interval consultation")
        return Appointment.objects.create(business=business, client=patient, service=service, branch=branch,
                                          start_at=start, end_at=start + timedelta(minutes=duration))

    def ask(self, text, key, *, branch=None, thread=None):
        data = {"message": text, "idempotency_key": key, "origin": "voice"}
        if branch:
            data["current_branch"] = branch.pk
        return self.api.post(f"/api/ai/conversations/{(thread or self.thread).pk}/turns/", data, format="json")

    def test_reception_interval_matches_workspace_and_excludes_inaccessible_records(self):
        previous = self.visit(self.branch, 7, 30, 30)
        overlapping = self.visit(self.branch, 7, 45, 30)
        visible = self.visit(self.branch, 11, 40)
        end_boundary = self.visit(self.branch, 12)
        hidden = self.visit(self.private, 10)
        with patch("apps.ai_core.conversation_preparation.route_turn") as provider:
            response = self.ask("Отчёт по приёмам 02.12.2030 с 08:00 до 12:00", "window", branch=self.branch)
            provider.assert_not_called()
        self.assertEqual(response.status_code, 200, response.data)
        self.assertEqual(response.data["presentation"], "visit_report")
        report = response.data["visit_report"]
        self.assertEqual((report["total"], report["window"], report["timezone"]), (2, ["08:00", "12:00"], "Asia/Qyzylorda"))
        ids = {row["id"] for row in report["visits"]}
        self.assertEqual(ids, {overlapping.pk, visible.pk})
        self.assertTrue(ids.isdisjoint({previous.pk, end_boundary.pk, hidden.pk}))
        workspace = self.api.get("/api/appointments/workspace/", {"business": self.business.pk, "branch": self.branch.pk,
            "start_from": "2030-12-02", "start_to": "2030-12-03", "from_time": "08:00", "to_time": "12:00"})
        self.assertEqual(workspace.status_code, 200, workspace.data)
        self.assertEqual(workspace.data["summary"], report["counts"])
        self.assertEqual({row["id"] for row in workspace.data["results"]}, ids)
        self.assertEqual(self.ask("Отчёт по приёмам 02.12.2030", "hidden", branch=self.private).status_code, 403)
        self.access.branches.clear()
        reopened = self.api.get(f"/api/ai/conversations/{self.thread.pk}/").data["turns"][0]
        self.assertTrue(reopened["redacted"])
        self.assertIsNone(reopened["visit_report"])

    def test_clarification_range_zero_and_non_dental_profile(self):
        self.access.branches.add(self.private)
        first = self.ask("Отчёт по приёмам", "clarify", branch=self.branch).data
        self.assertEqual(first["status"], "clarifying")
        self.visit(self.branch, 10, day=3)
        self.visit(self.private, 10, day=4)
        followup = self.ask("с 2030-12-03 по 2030-12-04", "range").data
        self.assertEqual(followup["visit_report"]["total"], 1)
        self.assertEqual(followup["visit_report"]["branch"]["id"], self.branch.pk)
        empty = self.ask("Қабылдаулар бойынша есеп 2030-12-08", "empty").data
        self.assertEqual(empty["visit_report"]["total"], 0)
        self.assertEqual(empty["provider_state"], "no_data")
        owner = User.objects.create_user(username="interval-core", email="interval-core@example.test")
        core = create_profiled_business(owner=owner, name="General CRM", slug="formy-interval-core", business_type="beauty")
        thread = create_voice_conversation(business=core, user=owner)
        self.api.force_authenticate(owner)
        response = self.ask("Appointment report for 2030-12-02", "core", thread=thread)
        self.assertEqual(response.status_code, 200, response.data)
        self.assertIsNone(response.data["visit_report"])
        self.assertIn("профиле стоматологии", response.data["response"])

    def test_report_checks_read_permission_before_asking_for_dates(self):
        member = self.access.member
        del member.crm_access["appointments"]["view"]
        member.save(update_fields=["crm_access"])
        response = self.ask("Отчёт по приёмам", "denied")
        self.assertEqual(response.status_code, 200, response.data)
        self.assertEqual(response.data["error_code"], "access_changed")
        self.assertIsNone(response.data["visit_report"])
