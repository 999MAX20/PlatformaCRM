from unittest.mock import patch

from django.test import TestCase, override_settings
from django.utils import timezone
from rest_framework.exceptions import PermissionDenied
from rest_framework.test import APIClient

from apps.accounts.models import User
from apps.businesses.models import Business, BusinessCapability, BusinessMember
from .audit import MedicalAuditUnavailable
from .document_artifact_access import document_artifact_access
from .document_content import append_document_revision
from .encounter_services import save_primary_encounter_draft
from .file_access import medical_file_context
from .models import MedicalAuditEvent, MedicalDocument, MedicalRoleAssignment
from .tests_encounter_open import OpenPrimaryEncounterTests
from .tests_patient_services import key


@override_settings(MEDICAL_DATA_KEYS={"test": key(7)}, MEDICAL_DATA_ACTIVE_KEY_ID="test",
                   MEDICAL_IDENTITY_INDEX_KEY=key(8), DEV_FULL_ACCESS_BUSINESS="",
                   DEV_APPOINTMENT_OVERVIEW_MEMBER_ID=0, DENTAL_MEDICAL_RELEASE_ENABLED=True)
class OwnerMedicalReadTests(TestCase):
    @classmethod
    def setUpTestData(cls):
        OpenPrimaryEncounterTests.setUpTestData.__func__(cls)
        cls.business.business_type = "dentistry"
        cls.business.profile_key = "dentistry"
        cls.business.profile_version = 2
        cls.business.profile_assigned_at = timezone.now()
        cls.business.save(update_fields=["business_type", "profile_key", "profile_version", "profile_assigned_at"])
        for module in ("medical_records", "clients", "appointments"):
            BusinessCapability.objects.update_or_create(business=cls.business, module_key=module, defaults={"is_enabled": True})
        cls.other_owner = User.objects.create_user(username="other-owner-medical-test")
        BusinessMember.objects.create(business=cls.business, user=cls.other_owner,
            staff_position="administrator", role="admin", crm_access={"appointments": {"view": "business"}})

    def setUp(self):
        self.version, _ = OpenPrimaryEncounterTests.open(self)
        document = MedicalDocument.objects.create(business=self.business, encounter=self.version.encounter, template_code="owner_demo")
        self.document = append_document_revision(document=document, source_version=self.version, author=self.doctor,
            template={"code": "owner_demo", "title": "Clinical document", "text": "Private document text", "version": 1})
        self.api = APIClient()
        self.api.force_authenticate(self.owner)
        self.visit_scope = {"business_id": self.business.pk, "appointment_id": self.appointment.pk}
        self.scope = {**self.visit_scope, "patient_id": self.patient.pk}

    def test_owner_reads_exam_and_document_after_booking_completion_with_audit(self):
        self.appointment.status = "completed"
        self.appointment.save(update_fields=["status"])
        self.assertFalse(MedicalRoleAssignment.objects.filter(member__user=self.owner).exists())
        response = self.api.get("/api/medical/encounters/appointment-context/", self.visit_scope)
        self.assertEqual(response.status_code, 200, response.data)
        self.assertEqual(response["Cache-Control"], "no-store, private")
        self.assertTrue(response.data["owner_read_only"])
        self.assertFalse(any(response.data["actions"].values()))
        history = self.api.get("/api/medical/encounters/client-appointments/", {
            "business_id": self.business.pk, "client_id": self.appointment.client_id, "branch_id": self.appointment.branch_id})
        self.assertEqual(history.status_code, 200, history.data)
        self.assertEqual([row["id"] for row in history.data["results"]], [self.appointment.pk])
        for path, text in ((f"encounters/versions/{self.version.pk}", "Private synthetic clinical text"),
                           (f"documents/versions/{self.document.pk}", "Private document text")):
            response = self.api.get(f"/api/medical/{path}/", self.scope)
            self.assertEqual(response.status_code, 200, response.data)
            self.assertContains(response, text)
        for target in ({"encounter_version": self.version}, {"document_version": self.document}):
            self.assertTrue(MedicalAuditEvent.objects.filter(actor=self.owner, action="read", **target).exists())
        self.assertEqual(document_artifact_access(actor=self.owner, version_id=self.document.pk, **self.scope).version, self.document)
        self.assertEqual(medical_file_context(actor=self.owner, **self.scope).patient, self.patient)
        registry = self.api.post("/api/medical/documents/registry-match/", {
            "business_id": self.business.pk, "document_id": self.document.document_id, "version_id": self.document.pk},
            format="json")
        self.assertEqual(registry.status_code, 200, registry.data)
        self.assertEqual(registry.data["result"]["text"], "Private document text")

    def test_clinic_scope_current_ownership_and_module_are_required(self):
        url = f"/api/medical/encounters/versions/{self.version.pk}/"
        foreign = Business.objects.create(owner=self.other_owner, name="Foreign", slug="owner-clinical-foreign")
        for scope in ({"business_id": foreign.pk}, {"patient_id": self.patient.pk + 100}, {"appointment_id": self.appointment.pk + 100}):
            response = self.api.get(url, self.scope | scope)
            self.assertIn(response.status_code, (403, 404), response.data)
            self.assertNotContains(response, "Private synthetic clinical text", status_code=response.status_code)
        self.api.force_authenticate(self.other_owner)
        self.assertEqual(self.api.get(url, self.scope).status_code, 403)
        self.api.force_authenticate(self.owner)
        Business.objects.filter(pk=self.business.pk).update(owner=self.other_owner)
        self.assertEqual(self.api.get(url, self.scope).status_code, 403)
        self.api.force_authenticate(self.other_owner)
        self.assertEqual(self.api.get(url, self.scope).status_code, 200)
        BusinessCapability.objects.filter(business=self.business, module_key="medical_records").update(is_enabled=False)
        self.assertEqual(self.api.get(url, self.scope).status_code, 403)

    def test_director_can_attach_and_export_without_impersonating_author(self):
        with self.assertRaises(PermissionDenied):
            save_primary_encounter_draft(actor=self.owner, business_id=self.business.pk,
                patient_id=self.patient.pk, encounter_id=self.version.encounter_id, expected_revision=1,
                content={"complaints": "Changed by owner"}, idempotency_key="owner-denied")
        exported = document_artifact_access(actor=self.owner, version_id=self.document.pk, action="export", **self.scope)
        self.assertEqual(exported.version.pk, self.document.pk)
        for action in ("create", "export"):
            self.assertEqual(medical_file_context(actor=self.owner, action=action, **self.scope).patient, self.patient)
        with patch("apps.medical.encounter_reads.write_patient_audit", side_effect=MedicalAuditUnavailable):
            response = self.api.get(f"/api/medical/encounters/versions/{self.version.pk}/", self.scope)
        self.assertNotContains(response, "Private synthetic clinical text", status_code=503)
