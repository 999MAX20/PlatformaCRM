import json
from datetime import datetime, time
from unittest.mock import patch
from zoneinfo import ZoneInfo

from django.test import SimpleTestCase, TestCase, override_settings
from django.utils import timezone

from apps.accounts.models import User
from apps.ai_core.ai_client import AIClientError
from apps.ai_core.conversation_access import create_voice_conversation
from apps.ai_core.conversation_router import parse_route
from apps.ai_core import tests_voice_direct as fixtures
from apps.ai_core.tests_conversation_execution import output
from apps.branches.models import Branch, BranchAccess, BranchService, ScheduleDay, SpecialistAbsence, SpecialistBranch
from apps.businesses.access import Actions, Resources
from apps.businesses.capabilities import apply_business_type_defaults
from apps.businesses.models import Business, BusinessCapability, BusinessMember
from apps.clients.models import Client
from apps.scheduling.models import Resource, WorkingHours
from apps.services.models import Service


class ClinicFactsRouteTests(SimpleTestCase):
    def test_read_schema_accepts_only_registered_voice_queries(self):
        read = {"entity": "clinic_facts", "query": "doctor_count"}
        plan = {"intent": "answer", "read": read}
        context = {"available_records": {}, "fresh_references": [], "allow_clinic_facts": True}
        self.assertEqual(parse_route(json.dumps(plan), context)["read"], read)
        for invalid in (
            {**plan, "read": {**read, "query": "other_business"}},
            {**plan, "read": {**read, "archive": "all"}},
            {**plan, "read": {**read, "query": {"kind": "doctor_count"}}},
            {**plan, "period": {"start": "2026-01-01", "end": "2026-03-01"}},
        ):
            with self.subTest(invalid=invalid), self.assertRaises(AIClientError):
                parse_route(json.dumps(invalid), context)
        with self.assertRaises(AIClientError):
            parse_route(json.dumps(plan), {**context, "allow_clinic_facts": False})


@override_settings(AI_PROVIDER="mock", AI_ENABLED=True, VOICE_INPUT_ENABLED=True, AI_QUEUE_LIVE_REQUESTS=False,
                   DENTAL_MEDICAL_RELEASE_ENABLED=True)
class ClinicFactsTests(TestCase):
    def setUp(self):
        fixtures.VoiceDirectTests.setUp(self)
        for business in (self.business, self.other_business):
            business.business_type = "dentistry"
            business.timezone = "Asia/Qyzylorda"
            business.save(update_fields=["business_type", "timezone"])
            apply_business_type_defaults(business)
            Business.objects.filter(pk=business.pk).update(profile_key="dentistry", profile_version=2,
                                                           profile_assigned_at=timezone.now())
            BusinessCapability.objects.update_or_create(business=business, module_key="medical_records",
                                                        defaults={"is_enabled": True})
        self.branch = Branch.objects.create(business=self.business, name="Accessible branch")
        self.other_branch = Branch.objects.create(business=self.business, name="Private branch")
        self.foreign_branch = Branch.objects.create(business=self.other_business, name="Foreign branch")
        self.api.force_authenticate(self.owner)

    def doctor(self, name, business, branch):
        user = User.objects.create_user(username=name, email=f"{name}@example.test", role=User.Roles.STAFF)
        member = BusinessMember.objects.create(business=business, user=user, staff_position="doctor")
        BranchAccess.objects.create(member=member).branches.add(branch)
        return member

    def ask(self, text, key="facts", branch=None, thread=None):
        data = {"message": text, "idempotency_key": key}
        if branch:
            data.update(origin="voice", current_branch=branch.pk)
        return self.api.post(f"/api/ai/conversations/{(thread or self.thread).pk}/turns/", data, format="json")

    def test_exact_questions_use_live_data_without_a_provider(self):
        self.doctor("doctor-visible", self.business, self.branch)
        deleted = self.doctor("doctor-revoked", self.business, self.other_branch)
        BusinessMember.objects.filter(pk=deleted.pk).update(is_active=False)
        self.doctor("foreign-doctor", self.other_business, self.foreign_branch)
        Client.objects.create(business=self.business, full_name="Synthetic patient")
        Client.objects.create(business=self.business, full_name="Archived patient", is_archived=True)
        Client.objects.create(business=self.other_business, full_name="Foreign patient")
        with patch("apps.ai_core.conversation_preparation.route_turn") as provider:
            reply = self.ask("Сколькой врачей сейчас работает в клинике?")
            self.assertEqual(reply.status_code, 200, reply.data)
            self.assertIn("назначений врача: 1", reply.data["response"])
            self.assertEqual(reply.data["sources"][0]["id"], "clinic:team")
            overview = self.ask("Что ты можешь мне рассказать о моей стоматологии?", "overview").data
            self.assertIn(self.business.name, overview["response"])
            self.assertIn("карточек пациентов в CRM: 1", overview["response"])
            self.assertNotIn(self.other_business.name, overview["response"])
            self.assertEqual(len(overview["sources"]), 3)
            provider.assert_not_called()

    def test_branch_denial_redacts_a_previously_authorized_answer(self):
        user = User.objects.create_user(username="branch-reader", email="branch-reader@example.test", role=User.Roles.STAFF)
        member = BusinessMember.objects.create(business=self.business, user=user, role=BusinessMember.Roles.STAFF,
            crm_access={Resources.AI_ASSISTANT: {Actions.SUGGEST: "business"}, Resources.TEAM: {Actions.VIEW: "business"}})
        access = BranchAccess.objects.create(member=member)
        access.branches.add(self.branch)
        self.doctor("scoped-doctor", self.business, self.branch)
        thread = create_voice_conversation(business=self.business, user=user)
        self.api.force_authenticate(user)
        denied = self.ask("Сколько врачей работает в клинике?", thread=thread).data
        self.assertEqual(denied["sources"], [])
        self.assertIn("нет доступа", denied["response"])
        allowed = self.ask("Сколько врачей работает в клинике?", "branch", self.branch, thread).data
        self.assertIn("Accessible branch", allowed["response"])
        self.assertIn("назначений врача: 1", allowed["response"])
        access.branches.clear()
        history = self.api.get(f"/api/ai/conversations/{thread.pk}/").data["turns"]
        self.assertTrue(history[-1]["redacted"])
        self.assertEqual((history[-1]["response"], history[-1]["sources"]), ("", []))

    def test_opening_hours_use_current_schedule_exception(self):
        date = timezone.localdate(timezone=timezone.get_fixed_timezone(300))
        ScheduleDay.objects.create(business=self.business, branch=self.branch, date=date,
                                   intervals=[{"start": "11:00", "end": "16:00"}])
        reply = self.ask("Как клиника работает сегодня?", branch=self.branch)
        self.assertEqual(reply.status_code, 200, reply.data)
        self.assertIn("Accessible branch · 11:00–16:00", reply.data["response"])
        self.assertNotIn("Private branch", reply.data["response"])
        self.assertNotIn("Foreign branch", reply.data["response"])
        self.assertEqual(reply.data["sources"][0]["id"], "clinic:schedule")

    def test_automatic_branch_uses_existing_business_hours_and_legacy_staff_shift(self):
        now = datetime(2030, 12, 4, 12, 0, tzinfo=ZoneInfo("Asia/Qyzylorda"))
        Branch.objects.filter(pk=self.branch.pk).update(uses_business_defaults=True)
        doctor = self.doctor("default-branch-doctor", self.business, self.branch)
        resource = Resource.objects.create(business=self.business, name="Default branch doctor", linked_user=doctor.user)
        WorkingHours.objects.create(business=self.business, weekday=now.weekday(), start_time=time(11), end_time=time(17))
        WorkingHours.objects.create(business=self.business, resource=resource, weekday=now.weekday(), start_time=time(10), end_time=time(16))
        with patch("django.utils.timezone.now", return_value=now):
            hours = self.ask("Как клиника работает сегодня?", "opening", self.branch).data
            shifts = self.ask("Кто из врачей сейчас на смене?", "now", self.branch).data
        self.assertIn("Accessible branch · 11:00–17:00", hours["response"])
        self.assertIn("Default branch doctor (11:00–16:00)", shifts["response"])

    def test_clinic_plans_question_does_not_send_a_patient_sample_to_router(self):
        Client.objects.create(business=self.business, full_name="Ирина Орлова")
        Client.objects.create(business=self.other_business, full_name="Светлана Курова")
        route = {"intent": "answer", "read": {"entity": "clinic_facts", "query": "doctor_count"}}
        with patch("apps.ai_core.services.generate_text", return_value=output(route)) as provider:
            response = self.ask("Какие планы у клиники по расширению команды докторов?")
        self.assertEqual(response.status_code, 200, response.data)
        self.assertTrue(provider.called)
        for call in provider.call_args_list:
            prompt = str(call.args[0].messages)
            self.assertNotIn("Орлова", prompt)
            self.assertNotIn("Курова", prompt)

    def test_paraphrase_routes_to_a_registered_source_and_a_grounded_zero(self):
        self.doctor("outside-roster", self.other_business, self.foreign_branch)
        route = {"intent": "answer", "read": {"entity": "clinic_facts", "query": "doctor_count"}}
        with patch("apps.ai_core.services.generate_text", return_value=output(route)) as provider:
            reply = self.ask("Насколько большая у нас команда докторов?")
        self.assertEqual(reply.status_code, 200, reply.data)
        self.assertEqual(reply.data["provider_state"], "ready")
        self.assertIn("назначений врача: 0", reply.data["response"])
        self.assertEqual(reply.data["sources"][0]["id"], "clinic:team")
        provider.assert_called_once()

    def test_shift_now_uses_hours_assignment_and_absence_independently_of_login(self):
        now = datetime(2030, 12, 4, 12, 0, tzinfo=ZoneInfo("Asia/Qyzylorda"))
        date = now.date()
        ScheduleDay.objects.create(business=self.business, branch=self.branch, date=date,
                                   intervals=[{"start": "11:00", "end": "16:00"}])
        for name, start, stop, branch, absent in (
                ("Current doctor", "10:00", "13:00", self.branch, False),
                ("Earlier doctor", "07:00", "11:00", self.branch, False),
                ("Later doctor", "14:00", "17:00", self.branch, False),
                ("Absent doctor", "09:00", "15:00", self.branch, True),
                ("Wrong branch doctor", "09:00", "15:00", self.other_branch, False)):
            role = self.doctor(name.replace(" ", "-"), self.business, branch)
            if name == "Current doctor":
                BusinessMember.objects.filter(pk=role.pk).update(is_active=False)
            resource = Resource.objects.create(business=self.business, name=name, linked_user=role.user)
            SpecialistBranch.objects.create(business=self.business, branch=self.branch, resource=resource)
            ScheduleDay.objects.create(business=self.business, branch=self.branch, resource=resource, date=date,
                                       intervals=[{"start": start, "end": stop}])
            if absent:
                SpecialistAbsence.objects.create(business=self.business, branch=self.branch, resource=resource,
                                                starts_on=date, ends_on=date)
        with patch("django.utils.timezone.now", return_value=now), patch("apps.ai_core.conversation_preparation.route_turn") as provider:
            current = self.ask("Кто из врачей сейчас на смене?", "now", self.branch).data
            today = self.ask("Бүгін қандай дәрігерлер ауысымда?", "today", self.branch).data
            roster = self.ask("Сколько врачей работает в клинике?", "roster", self.branch).data
            provider.assert_not_called()
        self.assertIn("Accessible branch · 1 · Current doctor (11:00–13:00)", current["response"])
        self.assertIn("Accessible branch · 2 · Current doctor (11:00–13:00), Later doctor (14:00–16:00)", today["response"])
        self.assertIn("назначений врача: 3", roster["response"])
        self.assertEqual(current["sources"][0]["id"], "clinic:shifts")

    def test_service_catalog_is_branch_scoped_and_rechecks_access_in_history(self):
        user = User.objects.create_user(username="offers-reader", email="offers-reader@example.test", role=User.Roles.STAFF)
        member = BusinessMember.objects.create(business=self.business, user=user, role=BusinessMember.Roles.STAFF,
            crm_access={Resources.AI_ASSISTANT: {Actions.SUGGEST: "business"}, Resources.CLINIC_SERVICES: {Actions.VIEW: "business"}})
        grant = BranchAccess.objects.create(member=member)
        grant.branches.add(self.branch)
        for name, branch, active in (("Visible exam", self.branch, True), ("Inactive offer", self.branch, False),
                                     ("Private exam", self.other_branch, True), ("Foreign exam", self.foreign_branch, True)):
            service = Service.objects.create(business=branch.business, name=name)
            BranchService.objects.create(business=branch.business, branch=branch, service=service, duration_minutes=20, is_active=active)
        thread = create_voice_conversation(business=self.business, user=user)
        self.api.force_authenticate(user)
        catalog = self.ask("What services are available?", "offers", thread=thread).data
        self.assertIn("Accessible branch · 1 · Visible exam", catalog["response"])
        for forbidden in ("Inactive offer", "Private exam", "Foreign exam"):
            self.assertNotIn(forbidden, catalog["response"])
        self.assertEqual(catalog["sources"][0]["id"], "clinic:offers")
        denied = self.ask("Which doctors are on shift today?", "shifts", thread=thread).data
        self.assertEqual(denied["sources"], [])
        self.assertEqual(denied["provider_state"], "no_data")
        grant.branches.clear()
        history = self.api.get(f"/api/ai/conversations/{thread.pk}/").data["turns"]
        self.assertTrue(history[0]["redacted"])
