from unittest.mock import patch

from django.test import TestCase, override_settings
from rest_framework.test import APIClient

from apps.medical.employee_test_data import import_employee_fixtures
from apps.businesses.models import Business, RolePermission

from . import tests_document_head_review as fixtures
from .audit import MedicalAuditUnavailable
from .models import MedicalAuditEvent, MedicalDocumentHeadConfirmation
from .tests_patient_services import key


@override_settings(DENTAL_MEDICAL_RELEASE_ENABLED=True, MEDICAL_DATA_KEYS={"test": key(7)}, MEDICAL_DATA_ACTIVE_KEY_ID="test",
                   MEDICAL_IDENTITY_INDEX_KEY=key(8))
class DocumentHeadQueueTests(TestCase):
    @classmethod
    def setUpTestData(cls):
        fixtures.DocumentHeadReviewTests.setUpTestData.__func__(cls)

    def setUp(self):
        fixtures.DocumentHeadReviewTests.setUp(self)
        self.api = APIClient()
        self.api.force_authenticate(self.head)

    rules = fixtures.DocumentHeadReviewTests.rules
    save = fixtures.DocumentHeadReviewTests.save
    prepare = fixtures.DocumentHeadReviewTests.prepare
    change = fixtures.DocumentHeadReviewTests.change
    confirm = fixtures.DocumentHeadReviewTests.confirm

    def queue(self, **params):
        return self.api.get("/api/medical/documents/head-queue/", {"business_id": self.business.pk} | params)

    def test_queue_audits_only_returned_version_and_reflects_exact_cycle(self):
        self.prepare()
        response = self.queue()
        self.assertEqual(response.status_code, 200, response.data)
        self.assertEqual(response["Cache-Control"], "no-store, private")
        row, = response.data["results"]
        self.assertEqual(set(row), {"version_id", "patient_id", "branch_id", "branch_name", "revision", "submitted_at"})
        self.assertEqual((row["version_id"], row["patient_id"], row["branch_id"], row["revision"]),
                         (self.version.pk, self.patient.pk, self.first.pk, self.version.revision))
        self.assertFalse(MedicalDocumentHeadConfirmation.objects.exists())
        self.assertTrue(MedicalAuditEvent.objects.filter(action="read", actor=self.head, document_version=self.version).exists())
        self.confirm()
        self.assertEqual(self.queue().data["results"], [])
        self.change(expected_state_revision=2, target="draft", reason="Synthetic change", idempotency_key="return-queue")
        self.assertEqual(self.queue().data["results"], [])
        self.change(expected_state_revision=3, idempotency_key="resubmit-queue")
        self.assertEqual([row["version_id"] for row in self.queue().data["results"]], [self.version.pk])

    def test_snapshot_not_later_clinic_rule_defines_whether_review_is_required(self):
        self.prepare(reviewers=["primary_clinician"])
        self.assertEqual(self.queue().data, {"results": [], "has_more": False})

    def test_roles_branches_and_other_business_do_not_gain_queue_access(self):
        self.prepare()
        self.head_assignment.branches.set([self.second])
        import_employee_fixtures()
        self.assertEqual(self.queue().data["results"], [])
        self.head_assignment.branches.set([self.first])
        import_employee_fixtures()
        foreign = Business.objects.create(owner=self.owner, name="Foreign clinic", slug="head-queue-foreign")
        self.assertEqual(self.queue(business_id=foreign.pk).status_code, 403)
        RolePermission.objects.filter(business_role=self.head_assignment.business_role, resource="medical_documents",
            action="approve").update(is_allowed=False)
        import_employee_fixtures()
        self.assertEqual(self.queue().status_code, 403)
        self.api.force_authenticate(self.doctor)
        self.assertEqual(self.queue().status_code, 403)

    def test_audit_failure_and_unknown_filters_never_disclose_queue(self):
        self.prepare()
        self.assertEqual(self.queue(head_branch_id=self.second.pk).status_code, 400)
        with patch("apps.medical.document_head_queue.write_patient_audit", side_effect=MedicalAuditUnavailable()):
            response = self.queue()
        self.assertEqual(response.status_code, 503)
        self.assertNotIn("results", response.data)
