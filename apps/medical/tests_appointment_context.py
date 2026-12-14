from unittest.mock import patch

from django.contrib.auth import get_user_model
from django.db import DatabaseError
from django.test import TestCase, override_settings
from django.utils import timezone
from rest_framework.test import APIClient

from apps.medical.employee_test_data import import_employee_fixtures
from apps.branches.models import BranchAccess
from apps.businesses.models import Business, BusinessMember, BusinessRole, RolePermission
from . import tests_encounter_open as fixtures
from . import tests_patient_services as crypto_fixtures
from .models import MedicalAuditEvent, MedicalEncounter, MedicalRoleAssignment, PatientProfile


@override_settings(MEDICAL_DATA_KEYS={"test": crypto_fixtures.key(7)}, MEDICAL_DATA_ACTIVE_KEY_ID="test",
                   MEDICAL_IDENTITY_INDEX_KEY=crypto_fixtures.key(8))
class AppointmentClinicalContextTests(TestCase):
    @classmethod
    def setUpTestData(cls):
        fixtures.OpenPrimaryEncounterTests.setUpTestData.__func__(cls)
        cls.reception = get_user_model().objects.create_user(username="appointment-preparation")
        role = BusinessRole.objects.create(business=cls.business, name="Preparation reception")
        member = BusinessMember.objects.create(business=cls.business, user=cls.reception, role="specialist", business_role=role,
            crm_access={"appointments": {"view": "business"}, "clients": {"view": "business"}})
        for resource, actions in {"appointments": ("view",), "clients": ("view",), "medical_patients": ("view", "create", "update", "approve")}.items():
            for action in actions:
                RolePermission.objects.create(business_role=role, resource=resource, action=action, scope="business")
                import_employee_fixtures()
        cls.reception_assignment = MedicalRoleAssignment.objects.create(member=member, business_role=role,
            kind="reception", granted_by=cls.owner)
        cls.reception_assignment.branches.add(cls.first)
        import_employee_fixtures()
        branch_access = BranchAccess.objects.create(member=member)
        branch_access.branches.add(cls.first)

    def setUp(self):
        self.api = APIClient()
        self.api.force_authenticate(self.doctor)

    def read(self, **overrides):
        response = self.api.get("/api/medical/encounters/appointment-context/",
            {"business_id": self.business.pk, "appointment_id": self.appointment.pk} | overrides)
        self.assertEqual(response["Cache-Control"], "no-store, private")
        self.assertEqual(response["Pragma"], "no-cache")
        return response

    def test_resolves_patient_and_audits_metadata_without_decrypting(self):
        with patch("apps.medical.encounter_content.read_encounter_revision", side_effect=AssertionError("No content read")):
            response = self.read()
        self.assertEqual(response.status_code, 200, response.data)
        self.assertEqual(response.data["patient"]["id"], self.patient.pk)
        self.assertEqual(response.data["readiness"], "ready")
        self.assertEqual(response.data["appointment"]["updated_at"], self.appointment.updated_at)
        self.assertEqual(response.data["active_record"]["id"], self.record.pk)
        self.assertEqual(response.data["actions"], {"create_record": False, "open_encounter": True, "save_draft": False, "complete": False})
        self.assertEqual(MedicalAuditEvent.objects.get().record_id, self.record.pk)
        self.assertFalse(MedicalEncounter.objects.exists())

    def test_no_chart_offers_creation_without_creating_it(self):
        self.record.delete()
        response = self.read()
        self.assertEqual(response.status_code, 200, response.data)
        self.assertIsNone(response.data["active_record"])
        self.assertEqual(response.data["readiness"], "record_required")
        self.assertEqual(response.data["actions"], {"create_record": True, "open_encounter": False, "save_draft": False, "complete": False})
        self.assertIsNone(MedicalAuditEvent.objects.get().record_id)

    def test_unverified_identity_keeps_read_but_disables_writes(self):
        PatientProfile.objects.filter(pk=self.patient.pk).update(identity_status="unverified",
            verified_at=None, verified_by=None, verification_evidence_encrypted="")
        response = self.read()
        self.assertEqual(response.status_code, 200, response.data)
        self.assertFalse(any(response.data["actions"].values()))
        self.assertEqual(response.data["readiness"], "identity_required")

    def test_read_permission_does_not_imply_write_permissions(self):
        RolePermission.objects.filter(business_role=self.role, resource="medical_records",
            action__in=["create", "update"]).update(is_allowed=False)
        import_employee_fixtures()
        response = self.read()
        self.assertEqual(response.status_code, 200, response.data)
        self.assertFalse(any(response.data["actions"].values()))

    def test_opened_encounter_exposes_current_version_and_save_action(self):
        version, _ = fixtures.OpenPrimaryEncounterTests.open(self)
        self.member.refresh_from_db()
        self.member.crm_access["appointments"] = {"view": "own", "update": "own"}
        self.member.save(update_fields=["crm_access"])
        response = self.read()
        self.assertEqual(response.status_code, 200, response.data)
        self.assertEqual(response.data["encounter"]["version_id"], version.pk)
        self.assertEqual(response.data["readiness"], "in_progress")
        self.assertEqual(response.data["actions"], {"create_record": False, "open_encounter": False, "save_draft": True, "complete": True})
        self.assertNotIn("Private synthetic", response.content.decode())
        self.assertEqual(MedicalAuditEvent.objects.filter(action="read").count(), 2)

    def test_record_editing_without_schedule_editing_does_not_offer_completion(self):
        fixtures.OpenPrimaryEncounterTests.open(self)
        self.member.refresh_from_db()
        self.member.crm_access["appointments"] = {"view": "own"}
        self.member.save(update_fields=["crm_access"])
        response = self.read()
        self.assertEqual(response.status_code, 200, response.data)
        self.assertTrue(response.data["actions"]["save_draft"])
        self.assertFalse(response.data["actions"]["complete"])

    def test_visit_sections_require_an_encounter_and_separate_view_permissions(self):
        orders = RolePermission.objects.create(business_role=self.role, resource="medical_prescriptions",
                                              action="view", scope="business")
        import_employee_fixtures()
        self.assertEqual(self.read().data["sections"], {"orders": False, "files": False})
        fixtures.OpenPrimaryEncounterTests.open(self)
        self.assertEqual(self.read().data["sections"], {"orders": True, "files": False})
        orders.delete()
        RolePermission.objects.create(business_role=self.role, resource="medical_files", action="view", scope="business")
        import_employee_fixtures()
        self.assertEqual(self.read().data["sections"], {"orders": False, "files": True})

    def test_reception_sees_operational_start_in_schedule_and_workspace_only(self):
        Business.objects.filter(pk=self.business.pk).update(business_type=Business.BusinessTypes.DENTISTRY)
        self.api.force_authenticate(self.reception)
        params = {"business": self.business.pk}
        urls = ("/api/appointments/", "/api/appointments/workspace/")

        def states(expected):
            for url in urls:
                response = self.api.get(url, params)
                self.assertEqual(response.status_code, 200, response.data)
                rows = response.data["results"] if isinstance(response.data, dict) else response.data
                item = next(row for row in rows if row["id"] == self.appointment.pk)
                self.assertEqual(item["visit_status"], expected)
                self.assertNotIn("Private synthetic clinical text", str(response.data))

        states(None)
        fixtures.OpenPrimaryEncounterTests.open(self)
        states("in_progress")
        self.assertEqual(self.read().status_code, 403)
        foreign = get_user_model().objects.create_user(username="foreign-visit-status", email="foreign-visit-status@example.test")
        self.api.force_authenticate(foreign)
        self.assertIn(self.api.get(urls[0], params).status_code, (400, 403))

    def test_missing_profile_is_not_disclosed_to_unauthorized_actor(self):
        self.record.delete()
        self.patient.delete()
        self.api.force_authenticate(self.reception)
        self.assertEqual(self.read().status_code, 403)
        self.api.force_authenticate(self.doctor)
        response = self.read()
        self.assertEqual(response.status_code, 404)
        self.assertEqual(response.data["code"], "appointment_patient_profile_required")
        self.assertFalse(MedicalAuditEvent.objects.exists())

    def preparation(self, **overrides):
        response = self.api.get("/api/medical/encounters/appointment-preparation/",
            {"business_id": self.business.pk, "appointment_id": self.appointment.pk} | overrides)
        self.assertEqual(response["Cache-Control"], "no-store, private")
        return response

    def test_reception_receives_only_preparation_state_for_accessible_booking(self):
        self.api.force_authenticate(self.reception)
        self.assertEqual(self.read().status_code, 403)
        self.assertEqual(self.preparation().data, {"state": "identity_ready", "can_prepare": False})
        PatientProfile.objects.filter(pk=self.patient.pk).update(identity_status="unverified",
            verified_at=None, verified_by=None, verification_evidence_encrypted="")
        self.assertEqual(self.preparation().data, {"state": "identity_required", "can_prepare": True})
        self.record.delete()
        self.patient.delete()
        self.assertEqual(self.preparation().data, {"state": "profile_required", "can_prepare": True})
        self.assertFalse(MedicalAuditEvent.objects.exists())

    def test_preparation_respects_branch_revocation_tenant_and_terminal_booking(self):
        self.assertEqual(self.preparation().status_code, 403)
        self.api.force_authenticate(self.reception)
        foreign = Business.objects.create(owner=self.owner, name="Foreign", slug="appointment-preparation-foreign")
        self.assertEqual(self.preparation(business_id=foreign.pk).status_code, 403)
        self.reception_assignment.branches.clear()
        import_employee_fixtures()
        self.assertEqual(self.preparation().status_code, 403)
        self.reception_assignment.branches.add(self.first)
        import_employee_fixtures()
        self.reception_assignment.revoked_at = timezone.now()
        self.reception_assignment.save(update_fields=["revoked_at"])
        import_employee_fixtures()
        self.assertEqual(self.preparation().status_code, 403)
        self.reception_assignment.revoked_at = None
        self.reception_assignment.save(update_fields=["revoked_at"])
        import_employee_fixtures()
        self.appointment.status = "cancelled"
        self.appointment.save(update_fields=["status"])
        self.assertEqual(self.preparation().status_code, 403)

    def test_current_branch_role_and_booking_are_required(self):
        self.assignment.branches.clear()
        import_employee_fixtures()
        self.assertEqual(self.read().status_code, 403)
        self.assignment.branches.add(self.first)
        import_employee_fixtures()
        self.assignment.revoked_at = timezone.now()
        self.assignment.save(update_fields=["revoked_at"])
        import_employee_fixtures()
        self.assertEqual(self.read().status_code, 403)
        self.assignment.revoked_at = None
        self.assignment.save(update_fields=["revoked_at"])
        import_employee_fixtures()
        self.appointment.status = "cancelled"
        self.appointment.save(update_fields=["status"])
        self.assertEqual(self.read().status_code, 403)
        self.assertFalse(MedicalAuditEvent.objects.exists())

    def test_wrong_booking_and_extra_patient_id_fail_closed(self):
        self.assertEqual(self.read(appointment_id=self.appointment.pk + 999).status_code, 403)
        self.assertEqual(self.read(patient_id=self.patient.pk).status_code, 400)
        self.assertFalse(MedicalAuditEvent.objects.exists())

    def test_audit_failure_returns_no_context(self):
        with patch("apps.medical.audit.MedicalAuditEvent.objects.create", side_effect=DatabaseError("Synthetic failure")):
            response = self.read()
        self.assertEqual(response.status_code, 503)
        self.assertNotIn("patient", response.data)
        self.assertFalse(MedicalAuditEvent.objects.exists())

    def test_missing_current_revision_rolls_back_metadata_audit(self):
        version, _ = fixtures.OpenPrimaryEncounterTests.open(self)
        MedicalEncounter.objects.filter(pk=version.encounter_id).update(revision=2)
        response = self.read()
        self.assertEqual(response.status_code, 503)
        self.assertFalse(MedicalAuditEvent.objects.filter(action="read").exists())
