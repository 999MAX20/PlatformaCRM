from datetime import datetime, time, timedelta
from unittest.mock import patch

from django.contrib.auth import get_user_model
from django.test import TestCase, override_settings
from django.utils import timezone
from rest_framework.test import APIClient

from apps.medical.employee_test_data import import_employee_fixtures
from apps.branches.models import BranchAccess
from apps.businesses.models import Business, BusinessMember
from apps.scheduling.availability import business_zone
from apps.scheduling.models import Appointment, AppointmentResource, Resource

from . import tests_assistant_invitations as fixtures
from .assistant_invitations import accept_appointment_assistant, invite_appointment_assistant, revoke_appointment_assistant
from .audit import MedicalAuditUnavailable
from .models import AppointmentAssistant, MedicalAuditEvent, MedicalRoleAssignment
from .tests_patient_services import key


def seed_preparation_items(data):
    zone = business_zone(data.business)
    day = timezone.localdate(timezone.now(), zone) + timedelta(days=1)
    data.assignment.branches.add(data.second)
    import_employee_fixtures()
    south = get_user_model().objects.create_user(username="preparation-south", email="preparation-south@example.test")
    member = BusinessMember.objects.create(business=data.business, user=south, role="specialist")
    BranchAccess.objects.create(member=member).branches.add(data.second)
    assignment = MedicalRoleAssignment.objects.create(member=member, kind="assistant",
        business_role=data.assistant_role.business_role, granted_by=data.owner)
    assignment.branches.add(data.second)
    import_employee_fixtures()
    scopes = {}

    def make_visit(label, branch, target, starts, *, accept=True):
        visit = Appointment.objects.create(business=data.business, branch=branch, service=data.service,
            client=data.patient.client, resource=data.staff, start_at=starts, end_at=starts + timedelta(minutes=30),
            notes="Synthetic private note")
        invitation, _ = invite_appointment_assistant(actor=data.doctor, business_id=data.business.pk,
            patient_id=data.patient.pk, appointment_id=visit.pk, target_member_id=target.pk,
            expected_updated_at=visit.updated_at, idempotency_key=f"prepare-invite-{label}")
        if accept:
            accept_appointment_assistant(actor=target.user, business_id=data.business.pk,
                invitation_id=invitation.pk, expected_revision=1, idempotency_key=f"prepare-accept-{label}")
        return visit, invitation

    for label, branch, target, hour in (("north", data.first, data.assistant_member, 10), ("south", data.second, member, 11)):
        visit, invitation = make_visit(label, branch, target, datetime.combine(day, time(hour), tzinfo=zone))
        room = None
        if label == "north":
            room = Resource.objects.create(business=data.business, name="Кабинет подготовки", branch=branch, resource_type="room")
            AppointmentResource.objects.create(appointment=visit, resource=room, resource_name=room.name)
        scopes[label] = {"member": target, "visit": visit, "invitation": invitation, "branch": branch, "room": room}
    pending, _ = make_visit("pending", data.first, data.assistant_member, datetime.combine(day, time(9), tzinfo=zone), accept=False)
    earlier, _ = make_visit("earlier", data.first, data.assistant_member, datetime.combine(day, time(8), tzinfo=zone))
    return day, scopes, pending, earlier


@override_settings(DENTAL_MEDICAL_RELEASE_ENABLED=True, MEDICAL_DATA_KEYS={"test": key(7)}, MEDICAL_DATA_ACTIVE_KEY_ID="test",
                   MEDICAL_IDENTITY_INDEX_KEY=key(8))
class AssistantPreparationTests(TestCase):
    @classmethod
    def setUpTestData(cls):
        fixtures.AssistantInvitationTests.setUpTestData.__func__(cls)
        cls.day, cls.scopes, cls.pending, cls.earlier = seed_preparation_items(cls)

    def setUp(self):
        self.api = APIClient()
        self.api.force_authenticate(self.assistant)

    def read(self, **params):
        return self.api.get("/api/medical/appointment-assistants/preparation/", {"business_id": self.business.pk, "period": "tomorrow"} | params)

    def schedule(self, **params):
        return self.api.get("/api/medical/appointment-assistants/schedule/",
                            {"business_id": self.business.pk, "day": self.day.isoformat()} | params)

    def test_day_schedule_returns_only_open_own_assignments_with_calendar_placement(self):
        fixed = datetime.combine(self.day, time(9, 30), tzinfo=business_zone(self.business))
        with patch("apps.medical.assistant_selectors.timezone.now", return_value=fixed):
            response = self.schedule()
        self.assertEqual(response.status_code, 200, response.data)
        self.assertEqual(response["Cache-Control"], "no-store, private")
        earlier_id = AppointmentAssistant.objects.get(appointment=self.earlier).pk
        north = self.scopes["north"]
        self.assertEqual([row["invitation_id"] for row in response.data["results"]], [earlier_id, north["invitation"].pk])
        self.assertEqual(response.data["results"][-1], {
            "invitation_id": north["invitation"].pk, "start_at": north["visit"].start_at,
            "end_at": north["visit"].end_at, "status": north["visit"].status,
            "branch_name": north["branch"].name, "clinician_name": self.doctor.full_name,
            "rooms": [{"id": north["room"].pk, "name": north["room"].name}],
        })
        self.assertEqual(self.schedule(day=(self.day + timedelta(days=1)).isoformat()).data["results"], [])
        self.assertTrue(MedicalAuditEvent.objects.filter(actor=self.assistant, action="read", patient=self.patient).exists())

    def test_day_schedule_checks_current_rights_and_rejects_invalid_scope(self):
        self.assertEqual(self.schedule(day="2026-02-30").status_code, 400)
        self.assertEqual(self.schedule(day="9999-12-31").status_code, 400)
        self.assertEqual(self.schedule(assignment_id=self.scopes["south"]["member"].pk).status_code, 400)
        foreign = Business.objects.create(owner=self.owner, name="Foreign schedule", slug="schedule-foreign")
        self.assertEqual(self.schedule(business_id=foreign.pk).status_code, 403)
        north = self.scopes["north"]["invitation"]
        revoke_appointment_assistant(actor=self.doctor, business_id=self.business.pk, invitation_id=north.pk,
            expected_revision=2, idempotency_key="schedule-revoke")
        self.assertNotIn(north.pk, [row["invitation_id"] for row in self.schedule().data["results"]])
        with patch("apps.medical.assistant_selectors.write_patient_audit", side_effect=MedicalAuditUnavailable()):
            self.assertEqual(self.schedule().status_code, 503)
        self.assistant_role.branches.clear()
        import_employee_fixtures()
        self.assertEqual(self.schedule().data["results"], [])
        self.api.force_authenticate(self.doctor)
        self.assertEqual(self.schedule().status_code, 403)

    def test_signed_in_assistants_see_only_their_active_invitation_and_reserved_room(self):
        for key_name, scope in self.scopes.items():
            with self.subTest(branch=key_name):
                self.api.force_authenticate(scope["member"].user)
                response = self.read()
                self.assertEqual(response.status_code, 200, response.data)
                self.assertEqual(response["Cache-Control"], "no-store, private")
                self.assertEqual(response.data["day"], self.day)
                expected = [scope["invitation"].pk]
                if key_name == "north":
                    expected.insert(0, AppointmentAssistant.objects.get(appointment=self.earlier).pk)
                self.assertEqual([row["invitation_id"] for row in response.data["results"]], expected)
                self.assertEqual(response.data["results"][-1]["rooms"], [scope["room"].name] if scope["room"] else [])
                for row in response.data["results"]:
                    self.assertEqual(set(row), {"invitation_id", "start_at", "branch_name", "clinician_name", "rooms"})
                self.assertNotIn(self.patient.client.full_name, str(response.data))
                self.assertNotIn("Synthetic private note", str(response.data))
                self.assertTrue(MedicalAuditEvent.objects.filter(actor=scope["member"].user, action="read", patient=self.patient).exists())

    def test_local_today_excludes_already_started_and_pending_appointments(self):
        fixed = datetime.combine(self.day, time(9, 30), tzinfo=business_zone(self.business))
        with patch("apps.medical.assistant_selectors.timezone.now", return_value=fixed):
            today = self.read(period="today")
            self.assertEqual([row["invitation_id"] for row in today.data["results"]], [self.scopes["north"]["invitation"].pk])
            self.assertEqual(self.read(period="tomorrow").data["results"], [])

    def test_fresh_authorization_and_calendar_state_remove_previous_results(self):
        item = self.scopes["north"]["invitation"]
        Appointment.objects.filter(pk=item.appointment_id).update(status="cancelled")
        self.assertNotIn(item.pk, [row["invitation_id"] for row in self.read().data["results"]])
        earlier = AppointmentAssistant.objects.get(appointment=self.earlier)
        revoke_appointment_assistant(actor=self.doctor, business_id=self.business.pk, invitation_id=earlier.pk,
            expected_revision=2, idempotency_key="preparation-revoke")
        self.assertEqual(self.read().data["results"], [])
        self.assistant_role.branches.clear()
        import_employee_fixtures()
        self.assertEqual(self.read().data["results"], [])
        foreign = Business.objects.create(owner=self.owner, name="Foreign business", slug="preparation-foreign")
        self.assertEqual(self.read(business_id=foreign.pk).status_code, 403)
        self.api.force_authenticate(self.doctor)
        self.assertEqual(self.read().status_code, 403)

    def test_audit_failure_blocks_disclosure_and_input_is_strict(self):
        self.assertEqual(self.read(period="next-week").status_code, 400)
        self.assertEqual(self.read(assignment_id=self.scopes["south"]["member"].pk).status_code, 400)
        with patch("apps.medical.assistant_selectors.write_patient_audit", side_effect=MedicalAuditUnavailable()):
            response = self.read()
        self.assertEqual(response.status_code, 503)
        self.assertNotIn("results", response.data)
