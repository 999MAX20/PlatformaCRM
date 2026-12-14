from datetime import timedelta
from unittest.mock import patch

from django.test import TestCase, override_settings
from django.utils import timezone
from rest_framework.test import APIClient

from apps.businesses.models import Business
from apps.clients.models import Client
from . import tests_appointment_access as fixtures
from .audit import MedicalAuditUnavailable
from .models import MedicalAuditEvent, PatientAllergyProbe, PatientProfile
from .tests_patient_services import key


@override_settings(MEDICAL_DATA_KEYS={"p": key(2)}, MEDICAL_DATA_ACTIVE_KEY_ID="p", MEDICAL_IDENTITY_INDEX_KEY=key(3))
class AllergyProbeTests(TestCase):
    url = "/api/medical/patients/allergy-probes/"

    @classmethod
    def setUpTestData(cls):
        fixtures.AppointmentMedicalBasisTests.setUpTestData.__func__(cls)
        cls.owner.full_name = "Анна Иванова"
        cls.owner.save(update_fields=["full_name"])

    def setUp(self):
        self.api = APIClient()
        self.api.force_authenticate(self.owner)
        self.scope = dict(business_id=self.business.pk, branch_id=self.first.pk,
                          client_id=self.patient_client.pk, appointment_id=self.appointment.pk)
        self.probe = dict(expected_revision=0, tested_on=(timezone.localdate() - timedelta(days=1)).isoformat(),
                          source="report", results=[{"substance": "Лидокаин", "result": "inconclusive"}],
                          notes="Из приложенного заключения")

    def post(self, command="probe-1", **changes):
        return self.api.post(self.url, {**self.scope, "probe": {**self.probe, **changes}},
                             format="json", HTTP_IDEMPOTENCY_KEY=command)

    def test_save_reopen_in_new_draft_encryption_history_pagination_and_retry(self):
        draft = {k: v for k, v in self.scope.items() if k != "appointment_id"}
        empty = self.api.get(self.url, draft)
        self.assertEqual(empty.status_code, 200, empty.data)
        self.assertEqual(empty.data["entries"], [])
        saved = self.post()
        self.assertEqual(saved.status_code, 201, saved.data)
        self.assertEqual(saved.data, {"revision": 1})
        self.assertEqual(self.post().data, saved.data)
        self.assertEqual(self.post(source="clinic").status_code, 409)
        self.assertEqual(self.post(command="stale").status_code, 409)
        row = PatientAllergyProbe.objects.get()
        self.assertNotIn("Лидокаин", row.content_encrypted)
        self.assertNotIn(self.probe["notes"], row.content_encrypted)
        self.assertEqual(row.audit.patient, self.patient)
        self.assertEqual(row.audit.actor, self.owner)
        self.assertEqual(row.audit.action, "patient_updated")
        self.assertEqual(self.post(command="next", expected_revision=1, source="patient").status_code, 201)
        result = self.api.get(self.url, draft)
        self.assertIn("no-store", result["Cache-Control"])
        self.assertEqual(result.data["revision"], 2)
        self.assertEqual([r["source"] for r in result.data["entries"]], ["patient", "report"])
        self.assertEqual(result.data["entries"][0]["author"], self.owner.full_name)
        prior = self.api.get(self.url, {**self.scope, "before_revision": 2})
        self.assertEqual(prior.data["entries"][0]["results"], self.probe["results"])
        self.assertEqual(len(prior.data["entries"]), 1)
        self.assertTrue(MedicalAuditEvent.objects.filter(patient=self.patient, action="read").exists())

    def test_identity_and_tenant_are_checked_for_every_request(self):
        self.assertEqual(self.post().status_code, 201)
        client = Client.objects.create(business=self.business, full_name="София Асанова")
        PatientProfile.objects.create(client=client, business=self.business, created_by=self.owner)
        other = Business.objects.create(owner=self.doctor, name="Clinic", slug="other-probe", business_type="dentistry")
        for wrong in ({"business_id": other.pk}, {"branch_id": self.second.pk}, {"client_id": client.pk}):
            response = self.api.get(self.url, {**self.scope, **wrong})
            self.assertEqual(response.status_code, 403, response.data)
            self.assertNotIn(self.probe["notes"], str(response.data))
            self.assertEqual(self.api.post(self.url, {**self.scope, **wrong, "probe": self.probe},
                                         format="json", HTTP_IDEMPOTENCY_KEY="probe-1").status_code, 403)
        self.assertEqual(PatientAllergyProbe.objects.count(), 1)
        other_patient = self.api.get(self.url, dict(business_id=self.business.pk, branch_id=self.first.pk, client_id=client.pk))
        self.assertEqual(other_patient.data["entries"], [])

    def test_assigned_doctor_has_no_write_by_default_and_reassignment_revokes_access(self):
        self.api.force_authenticate(self.doctor)
        self.member.crm_access.update({"clients": {"view": "business"}, "appointments": {"view": "business"}})
        self.member.save(update_fields=["crm_access"])
        result = self.api.get(self.url, self.scope)
        self.assertEqual(result.status_code, 200, result.data)
        self.assertFalse(result.data["can_add"])
        self.assertEqual(self.post().status_code, 403)
        self.member.crm_access["medical_records"]["create"] = "own"
        self.member.save(update_fields=["crm_access"])
        self.assertEqual(self.post().status_code, 201)
        self.staff.linked_user = None
        self.staff.save(update_fields=["linked_user"])
        self.assertEqual(self.post().status_code, 403)
        self.assertEqual(self.api.get(self.url, self.scope).status_code, 403)

    def test_empty_future_ambiguous_and_duplicate_results_do_not_write(self):
        for change in ({"results": []}, {"results": self.probe["results"] * 2},
                       {"results": [{"substance": "Хром", "result": "yes"}]},
                       {"tested_on": (timezone.localdate() + timedelta(days=3)).isoformat()}):
            self.assertEqual(self.post(**change).status_code, 400)
        self.assertEqual(self.post(command="").status_code, 400)
        self.assertFalse(PatientAllergyProbe.objects.exists())

    def test_audit_error_rolls_back_write(self):
        with patch("apps.medical.allergy_probes.write_patient_audit", side_effect=MedicalAuditUnavailable()):
            self.assertEqual(self.post().status_code, 503)
        self.assertFalse(PatientAllergyProbe.objects.exists())
        self.assertEqual(self.post().status_code, 201)
