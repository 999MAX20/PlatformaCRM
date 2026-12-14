from datetime import timedelta

from django.test import TestCase, override_settings
from django.utils import timezone
from rest_framework.test import APIClient

from apps.medical.employee_test_data import import_employee_fixtures
from apps.businesses.models import Business
from . import tests_encounter_open as fixtures
from . import tests_patient_services as crypto_fixtures
from .encounter_services import open_primary_encounter
from .models import MedicalEncounter


@override_settings(MEDICAL_DATA_KEYS={"test": crypto_fixtures.key(7)}, MEDICAL_DATA_ACTIVE_KEY_ID="test",
                   MEDICAL_IDENTITY_INDEX_KEY=crypto_fixtures.key(8))
class RecordRegistryTests(TestCase):
    @classmethod
    def setUpTestData(cls):
        fixtures.OpenPrimaryEncounterTests.setUpTestData.__func__(cls)

    def request(self, actor=None, **filters):
        api = APIClient()
        api.force_authenticate(actor or self.doctor)
        return api.post("/api/medical/records/registry/",
                        {"business_id": self.business.pk, **filters}, format="json")

    def test_card_projection_and_finalized_exam_filters(self):
        version, _ = open_primary_encounter(
            actor=self.doctor, business_id=self.business.pk, patient_id=self.patient.pk,
            record_id=self.record.pk, appointment_id=self.appointment.pk, expected_patient_revision=1,
            expected_appointment_updated_at=self.appointment.updated_at, idempotency_key="registry-test",
            content={"complaints": "Private clinical detail"},
        )
        response = self.request(query=self.record.number.lower(), state="active")
        self.assertEqual(response.status_code, 200, response.data)
        self.assertEqual(response["Cache-Control"], "no-store, private")
        self.assertEqual([row["id"] for row in response.data["results"]], [self.record.pk])
        self.assertEqual(self.request(query=self.patient.client.full_name).data["results"][0]["id"], self.record.pk)
        self.assertEqual(self.request(state="archived").data["results"], [])
        self.assertEqual(self.request(record_id=self.record.pk).data["results"], [])

        now = timezone.now()
        MedicalEncounter.objects.filter(pk=version.encounter_id).update(
            state="finalized", ended_at=now, finalized_at=now, finalized_by=self.doctor,
        )
        response = self.request(record_id=self.record.pk)
        row, = response.data["results"]
        self.assertEqual((row["appointment_id"], row["version_id"]), (self.appointment.pk, version.pk))
        self.assertNotIn("Private clinical detail", response.content.decode())
        future = (now.date() + timedelta(days=2)).isoformat()
        self.assertEqual(self.request(date_from=future).data["results"], [])
        self.assertEqual(self.request(record_id=self.record.pk, date_from=future).data["results"], [])
        self.assertEqual(self.request(date_from=future, date_to="2000-01-01").status_code, 400)

    def test_role_branch_and_tenant_boundaries(self):
        owner_registry = self.request(actor=self.owner)
        self.assertEqual(owner_registry.status_code, 200, owner_registry.data)
        self.assertEqual([row["id"] for row in owner_registry.data["results"]], [self.record.pk])
        foreign = Business.objects.create(owner=self.owner, name="Foreign registry", slug="foreign-registry")
        self.assertEqual(self.request(business_id=foreign.pk, record_id=self.record.pk).status_code, 403)
        self.assignment.branches.clear()
        import_employee_fixtures()
        self.assertEqual(self.request().data["results"], [])
        self.assertEqual(self.request(record_id=self.record.pk).status_code, 404)
