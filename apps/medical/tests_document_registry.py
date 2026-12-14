from unittest.mock import patch

from django.test import TestCase, override_settings
from django.utils import timezone
from rest_framework.test import APIClient

from apps.medical.employee_test_data import import_employee_fixtures
from apps.businesses.models import Business, RolePermission
from . import tests_document_artifact_access as fixtures
from .audit import MedicalAuditUnavailable
from .document_content import append_document_revision
from .models import MedicalAuditEvent
from .tests_patient_services import key


@override_settings(MEDICAL_DATA_KEYS={"test": key(7)}, MEDICAL_DATA_ACTIVE_KEY_ID="test",
                   MEDICAL_IDENTITY_INDEX_KEY=key(8))
class DocumentRegistryLookupTests(TestCase):
    @classmethod
    def setUpTestData(cls):
        fixtures.DocumentArtifactAccessTests.setUpTestData.__func__(cls)
        cls.head_member.refresh_from_db(fields=["crm_access"])
        cls.head_member.crm_access |= {"clients": {"view": "business"}}
        cls.head_member.save(update_fields=["crm_access"])

    def setUp(self):
        fixtures.DocumentArtifactAccessTests.setUp(self)
        self.api = APIClient()

    def find(self, actor, **changes):
        self.api.force_authenticate(actor)
        return self.api.post("/api/medical/documents/registry-match/", {"business_id": self.business.pk,
            "document_id": self.version.document_id, **changes}, format="json")

    def test_filter_empty_then_exact_metadata_and_authorized_text(self):
        for actor in (self.doctor, self.head):
            with self.subTest(actor=actor.pk):
                self.assertEqual(self.find(actor, kind="form_058").data, {"result": None})
                found = self.find(actor)
                self.assertEqual(found.status_code, 200)
                self.assertIn("no-store", found["Cache-Control"])
                row = found.data["result"]
                self.assertEqual(row["version_id"], self.version.pk)
                self.assertEqual(row["appointment_id"], self.appointment.pk)
                self.assertNotIn("Private", str(row))
                self.assertNotIn("text", row)
                opened = self.find(actor, version_id=row["version_id"])
                self.assertEqual(opened.data["result"]["text"], "Private")
                self.assertTrue(MedicalAuditEvent.objects.filter(actor=actor,
                    document_version=self.version, action="read").exists())

    def test_opened_revision_stays_exact_when_document_is_amended(self):
        updated = append_document_revision(document=self.version.document, source_version=self.first_version,
            author=self.doctor, template={"code": "synthetic", "version": 1, "title": "Synthetic", "text": "Updated"})
        self.assertEqual(self.find(self.head).data["result"]["version_id"], updated.pk)
        self.assertEqual(self.find(self.head, version_id=self.version.pk).data["result"]["text"], "Private")
        self.assertEqual(self.find(self.head, document_id=updated.document_id + 1000, version_id=self.version.pk).data,
                         {"result": None})

    def test_current_rights_and_branch_are_rechecked_for_direct_exact_request(self):
        owner_read = self.find(self.owner, version_id=self.version.pk)
        self.assertEqual(owner_read.status_code, 200, owner_read.data)
        self.assertEqual(owner_read.data["result"]["text"], "Private")
        self.head_assignment.branches.set([self.second])
        import_employee_fixtures()
        self.assertEqual(self.find(self.head).data, {"result": None})
        self.assertEqual(self.find(self.head, version_id=self.version.pk).data, {"result": None})
        self.assignment.revoked_at = timezone.now()
        self.assignment.save(update_fields=["revoked_at"])
        import_employee_fixtures()
        self.assertEqual(self.find(self.doctor, version_id=self.version.pk).status_code, 403)

    def test_foreign_business_and_audit_failure_expose_no_document(self):
        foreign = Business.objects.create(owner=self.owner, name="Foreign", slug="document-registry-foreign")
        response = self.find(self.head, business_id=foreign.pk, version_id=self.version.pk)
        self.assertEqual(response.status_code, 403)
        self.assertNotIn("Private", str(response.data))
        with patch("apps.medical.document_services.write_patient_audit", side_effect=MedicalAuditUnavailable):
            response = self.find(self.head, version_id=self.version.pk)
        self.assertEqual(response.status_code, 503)
        self.assertNotIn("Private", str(response.data))

    def registry(self, actor, **filters):
        self.api.force_authenticate(actor)
        return self.api.post("/api/medical/documents/registry-list/",
                             {"business_id": self.business.pk, **filters}, format="json")

    def test_registry_lists_exact_versions_with_search_status_period_and_no_document_contents(self):
        local_day = timezone.localdate(self.version.created_at).isoformat()
        response = self.registry(self.doctor, query=str(self.version.document_id), state="draft",
                                 date_from=local_day, date_to=local_day, kind="other")
        self.assertEqual(response.status_code, 200, response.data)
        row, = response.data["results"]
        self.assertEqual(row["version_id"], self.version.pk)
        self.assertEqual(row["patient_name"], self.patient.client.full_name)
        self.assertNotIn("text", row)
        self.assertIn("no-store", response["Cache-Control"])
        self.assertEqual(self.registry(self.doctor, kind="form_058").data["results"], [])
        self.assertEqual(self.registry(self.doctor, before_id=self.version.pk).data["results"], [])
        self.assertEqual(self.registry(self.doctor, date_from="2026-02-01", date_to="2026-01-01").status_code, 400)

    def test_registry_checks_current_tenant_role_and_branches(self):
        self.assertEqual(self.registry(self.owner).data["results"][0]["version_id"], self.version.pk)
        self.assertEqual(self.registry(self.head).data["results"][0]["version_id"], self.version.pk)
        self.head_assignment.branches.set([self.second])
        import_employee_fixtures()
        self.assertEqual(self.registry(self.head).data["results"], [])
        self.assignment.revoked_at = timezone.now()
        self.assignment.save(update_fields=["revoked_at"])
        import_employee_fixtures()
        self.assertEqual(self.registry(self.doctor).status_code, 403)
        foreign = Business.objects.create(owner=self.owner, name="Foreign List", slug="document-list-foreign")
        self.assertEqual(self.registry(self.head, business_id=foreign.pk).status_code, 403)

    def test_booking_registry_filters_exact_patient_and_excludes_the_current_appointment(self):
        client_id = self.patient.client_id
        self.assertEqual(self.registry(self.doctor, client_id=client_id).data["results"][0]["version_id"], self.version.pk)
        self.assertEqual(self.registry(self.doctor, client_id=client_id + 1000).data["results"], [])
        self.assertEqual(self.registry(self.doctor, client_id=client_id,
                                       exclude_appointment_id=self.appointment.pk).data["results"], [])
        self.assertEqual(self.registry(self.doctor, client_id=client_id,
                                       exclude_appointment_id=self.appointment.pk + 1000).data["results"][0]["version_id"],
                         self.version.pk)
        self.assertEqual(self.registry(self.doctor, exclude_appointment_id=self.appointment.pk).status_code, 400)
        self.head_assignment.branches.set([self.second])
        import_employee_fixtures()
        self.assertEqual(self.registry(self.head, client_id=client_id).data["results"], [])

    def test_registry_advertises_only_allowed_exports(self):
        exports = self.registry(self.doctor).data["results"][0]["exports"]
        self.assertEqual(exports, {"pdf": True, "docx": False})
        RolePermission.objects.filter(business_role=self.role, resource="medical_documents", action="export").update(is_allowed=False)
        import_employee_fixtures()
        self.assertEqual(self.registry(self.doctor).data["results"][0]["exports"], {"pdf": False, "docx": False})
