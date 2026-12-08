from django.test import TestCase, override_settings
from rest_framework.test import APIClient

from apps.businesses.models import Business, BusinessMember

from . import tests_assistant_invitations as assistant_fixtures
from .models import DentalMedicalRecord, MedicalAuditEvent, MedicalDocument, MedicalEncounter, MedicalRoleAssignment
from .role_access import medical_workspace_visibility
from .tests_patient_services import key


@override_settings(DEBUG=True, ENVIRONMENT="local", MEDICAL_DATA_KEYS={"test": key(7)},
                   MEDICAL_DATA_ACTIVE_KEY_ID="test", MEDICAL_IDENTITY_INDEX_KEY=key(8))
class LocalAppointmentOverviewTests(TestCase):
    url = "/api/medical/encounters/local-appointment-overview/"

    @classmethod
    def setUpTestData(cls):
        assistant_fixtures.AssistantInvitationTests.setUpTestData.__func__(cls)
        cls.owner_member, _ = BusinessMember.objects.get_or_create(business=cls.business, user=cls.owner,
                                                                    defaults={"role": "owner"})

    def setUp(self):
        self.api = APIClient()
        self.api.force_authenticate(self.owner)
        self.scope = {"business_id": self.business.pk, "appointment_id": self.appointment.pk}
        owner_setting = override_settings(DEV_APPOINTMENT_OVERVIEW_MEMBER_ID=self.owner_member.pk)
        owner_setting.enable()
        self.addCleanup(owner_setting.disable)

    def test_owner_without_a_medical_role_can_read_empty_tabs(self):
        self.assertFalse(MedicalRoleAssignment.objects.filter(member=self.owner_member).exists())
        response = self.api.get(self.url, self.scope)
        self.assertEqual(response.status_code, 200, response.data)
        self.assertEqual(response.data, {"assistants": [], "documents": []})
        self.assertEqual(response["Cache-Control"], "no-store, private")
        self.assertTrue(medical_workspace_visibility(self.owner, self.business)["local_appointment_overview"])
        self.assertTrue(MedicalAuditEvent.objects.filter(actor=self.owner, patient=self.patient, action="read").exists())
        clinical = self.api.get("/api/medical/encounters/appointment-context/", self.scope)
        self.assertEqual(clinical.status_code, 200, clinical.data)
        self.assertTrue(clinical.data["owner_read_only"])
        self.assertFalse(any(clinical.data["actions"].values()))
        self.assertEqual(self.api.post(self.url, self.scope).status_code, 405)

    def test_returns_only_appointment_metadata(self):
        invited, _ = assistant_fixtures.AssistantInvitationTests.invite(self)
        record = DentalMedicalRecord.objects.create(business=self.business, patient=self.patient,
                                                     number="LOCAL-001", opened_by=self.doctor)
        encounter = MedicalEncounter.objects.create(business=self.business, patient=self.patient, record=record,
            appointment=self.appointment, branch=self.first, primary_clinician=self.member)
        document = MedicalDocument.objects.create(business=self.business, encounter=encounter,
                                                  template_code="visit_summary")
        response = self.api.get(self.url, self.scope)
        self.assertEqual(response.status_code, 200, response.data)
        self.assertEqual(response.data, {
            "assistants": [{"id": invited.pk, "state": "pending", "name": self.assistant.full_name}],
            "documents": [{"id": document.pk, "template_code": "visit_summary", "state": "draft"}],
        })

    def test_denies_other_users_and_appointments_outside_the_configured_business(self):
        foreign = Business.objects.create(owner=self.owner, name="Foreign", slug="local-overview-foreign")
        self.assertEqual(self.api.get(self.url, self.scope | {"business_id": foreign.pk}).status_code, 404)
        self.assertEqual(self.api.get(self.url, self.scope | {"appointment_id": self.appointment.pk + 1}).status_code, 404)
        self.api.force_authenticate(self.doctor)
        self.assertEqual(self.api.get(self.url, self.scope).status_code, 404)

    def test_disabled_configuration_and_nonlocal_environments_deny_access(self):
        for changes in ({"DEV_APPOINTMENT_OVERVIEW_MEMBER_ID": 0}, {"DEBUG": False}, {"ENVIRONMENT": "production"}):
            with self.subTest(changes=changes), override_settings(**changes):
                self.assertEqual(self.api.get(self.url, self.scope).status_code, 404)
                self.assertNotIn("local_appointment_overview", medical_workspace_visibility(self.owner, self.business))
        self.owner_member.is_active = False
        self.owner_member.save(update_fields=["is_active"])
        self.assertEqual(self.api.get(self.url, self.scope).status_code, 404)
