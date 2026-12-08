from unittest.mock import patch

from django.test import TestCase, override_settings
from rest_framework.test import APIClient

from apps.businesses.models import Business, BusinessRole, RolePermission

from . import tests_document_finalization as fixtures
from .audit import MedicalAuditUnavailable
from .models import MedicalAuditEvent, MedicalDocumentHeadConfirmation, MedicalSigningEvent
from .tests_document_rules import default_rule
from .tests_patient_services import key


@override_settings(DENTAL_MEDICAL_RELEASE_ENABLED=True, MEDICAL_DATA_KEYS={"test": key(7)},
                   MEDICAL_DATA_ACTIVE_KEY_ID="test", MEDICAL_IDENTITY_INDEX_KEY=key(8),
                   USE_S3=False, MEDICAL_SYNTHETIC_SIGNING_ENABLED=True, ENVIRONMENT="test")
class DocumentHeadGapsTests(TestCase):
    @classmethod
    def setUpTestData(cls):
        fixtures.DocumentFinalizationTests.setUpTestData.__func__(cls)
        member = cls.head_assignment.member
        cls.crm_role = BusinessRole.objects.create(business=cls.business, name="Head CRM read access")
        member.business_role = cls.crm_role
        member.save(update_fields=["business_role"])
        for resource in ("clients", "appointments"):
            RolePermission.objects.create(business_role=cls.crm_role, resource=resource, action="view",
                scope="business", is_allowed=True)

    setUp = fixtures.DocumentFinalizationTests.setUp
    rules = fixtures.DocumentFinalizationTests.rules
    save = fixtures.DocumentFinalizationTests.save
    change = fixtures.DocumentFinalizationTests.change
    confirm = fixtures.DocumentFinalizationTests.confirm
    render = fixtures.DocumentFinalizationTests.render
    start = fixtures.DocumentFinalizationTests.start
    advance = fixtures.DocumentFinalizationTests.advance
    finalize = fixtures.DocumentFinalizationTests.finalize
    sign_all = fixtures.DocumentFinalizationTests.sign_all

    def prepare(self):
        self.rule_version = self.rules(content={"name": "Учебное согласие", "services": [], "default": default_rule(
            required_at="before_completion", reviewers=["primary_clinician", "medical_head"],
            signers=["primary_clinician", "medical_head", "patient_or_representative"])})
        self.version = self.save()
        self.change()

    def missing_rule(self):
        return self.rules(content={"name": "Учебный протокол", "services": [],
            "default": default_rule(required_at="before_issue", issuable=True)}, template_ids=[], idempotency_key="missing")

    def gaps(self, actor=None, **params):
        api = APIClient()
        api.force_authenticate(actor or self.head)
        return api.get("/api/medical/documents/head-gaps/", {"business_id": self.business.pk} | params)

    def statuses(self):
        response = self.gaps()
        self.assertEqual(response.status_code, 200, response.data)
        return {row["name"]: row["status"] for row in response.data["results"]}

    def test_current_required_documents_exact_sources_and_audited_read(self):
        missing = self.missing_rule()
        self.rules(content={"name": "Optional", "services": [], "default": default_rule()}, template_ids=[],
            idempotency_key="optional")
        self.rules(kind_id=self.rule_version.kind_id, expected_revision=1, idempotency_key="relax",
            content={"name": "Later optional", "services": [], "default": default_rule()})
        response = self.gaps()
        self.assertEqual(response.status_code, 200, response.data)
        self.assertEqual(response["Cache-Control"], "no-store, private")
        self.assertFalse(response.data["has_more"])
        signed, absent = response.data["results"]
        self.assertEqual((signed["name"], signed["status"], signed["patient_id"], signed["version_id"],
            signed["revision"], signed["branch_id"]), ("Учебное согласие", "unsigned", self.patient.pk,
            self.version.pk, self.version.revision, self.first.pk))
        self.assertEqual((absent["kind_id"], absent["status"], absent["appointment_id"], absent["version_id"],
            absent["patient_id"]), (missing.kind_id, "missing", self.appointment.pk, None, None))
        self.assertNotIn("Doctor edited synthetic text", str(response.data))
        self.assertTrue(MedicalAuditEvent.objects.filter(actor=self.head, action="read",
            document_version=self.version).exists())
        self.assertTrue(MedicalAuditEvent.objects.filter(actor=self.head, action="read",
            encounter_version__encounter=self.encounter_record).exists())
        source = APIClient()
        source.force_authenticate(self.head)
        version = source.get(f"/api/medical/documents/versions/{signed['version_id']}/", {
            "business_id": self.business.pk, "patient_id": signed["patient_id"], "head_branch_id": signed["branch_id"]})
        self.assertEqual(version.status_code, 200, version.data)
        self.assertEqual(version.data["version_id"], self.version.pk)

    def test_missing_fields_come_from_the_exact_saved_snapshot(self):
        self.business.legal_name = ""
        self.business.save(update_fields=["legal_name"])
        self.rules(content={"name": "Required fields", "services": [],
            "default": default_rule(required_at="before_completion", required_fields=["clinic.legal_name", "patient.full_name"])},
            kind_id=self.rule_version.kind_id, expected_revision=1, idempotency_key="field-rule")
        draft = self.save(idempotency_key="field-draft")
        self.business.legal_name = "New legal name"
        self.business.save(update_fields=["legal_name"])
        result = self.gaps()
        self.assertEqual(result.status_code, 200, result.data)
        row = next(item for item in result.data["results"] if item["version_id"] == draft.pk)
        self.assertEqual((row["status"], row["missing_fields"]), ("unfinished", ["clinic.legal_name"]))
        self.assertNotIn("New legal name", str(result.data))

    def test_head_review_partial_signature_and_finalization_are_distinct(self):
        self.assertTrue(MedicalDocumentHeadConfirmation.objects.filter(submission__version=self.version).exists())
        self.assertEqual(self.statuses(), {"Учебное согласие": "unsigned"})
        session, _ = self.start()
        session, _ = self.advance(session)
        self.assertEqual(self.statuses(), {"Учебное согласие": "unsigned"})
        session, _ = self.advance(session, actor=self.head, appointment_id=None, head_branch_id=self.first.pk)
        self.advance(session)
        self.assertEqual(self.statuses(), {"Учебное согласие": "unfinished"})
        self.finalize()
        self.assertEqual(self.statuses(), {})

    def test_completed_signature_from_earlier_submission_does_not_count(self):
        self.sign_all()
        self.change(target="draft", expected_state_revision=3, reason="Synthetic changes", idempotency_key="back")
        self.assertEqual(self.statuses(), {"Учебное согласие": "unfinished"})
        self.change(expected_state_revision=4, idempotency_key="resubmit")
        self.confirm(expected_state_revision=5, idempotency_key="second-review")
        self.change(target="reviewed", expected_state_revision=5, idempotency_key="review-again")
        self.assertEqual(self.statuses(), {"Учебное согласие": "unsigned"})

    def test_forbidden_role_client_permissions_and_branch(self):
        self.missing_rule()
        self.assertEqual(self.gaps(self.doctor).status_code, 403)
        self.head_assignment.branches.set([self.second])
        self.assertEqual(self.statuses(), {})
        self.head_assignment.branches.set([self.first])
        other = Business.objects.create(owner=self.owner, name="Other clinic", slug="head-gaps-foreign")
        self.assertEqual(self.gaps(business_id=other.pk).status_code, 403)
        self.assertEqual(self.gaps(branch=self.second.pk).status_code, 400)
        permission = RolePermission.objects.get(business_role=self.crm_role, resource="appointments")
        permission.scope = "own"
        permission.save(update_fields=["scope"])
        self.assertEqual(self.statuses(), {})
        permission.scope = "business"
        permission.save(update_fields=["scope"])
        RolePermission.objects.filter(business_role=self.head_assignment.business_role, resource="medical_records",
            action="view").update(is_allowed=False)
        self.assertEqual(self.gaps().status_code, 403)

    def test_audit_or_invalid_signature_evidence_does_not_emit_summary(self):
        self.missing_rule()
        with patch("apps.medical.document_head_gaps.write_patient_audit", side_effect=MedicalAuditUnavailable()):
            self.assertEqual(self.gaps().status_code, 503)
        session = self.sign_all()
        MedicalSigningEvent.objects.filter(session=session, revision=2).update(proof_encrypted="invalid-evidence")
        response = self.gaps()
        self.assertEqual(response.status_code, 503)
        self.assertNotIn("results", response.data)

    def test_limit_is_explicit_and_only_returned_rows_are_audited(self):
        self.missing_rule()
        with patch("apps.medical.document_head_gaps.RESULT_LIMIT", 1):
            response = self.gaps()
        self.assertEqual(response.status_code, 200, response.data)
        self.assertEqual(len(response.data["results"]), 1)
        self.assertTrue(response.data["has_more"])
        self.assertFalse(MedicalAuditEvent.objects.filter(actor=self.head, action="read",
            encounter_version__encounter=self.encounter_record).exists())
