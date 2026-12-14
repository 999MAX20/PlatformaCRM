from concurrent.futures import ThreadPoolExecutor
from datetime import timedelta
from threading import Barrier
from unittest import skipUnless
from unittest.mock import patch

from django.contrib.auth import get_user_model
from django.db import DatabaseError, close_old_connections, connection, connections
from django.test import TestCase, TransactionTestCase, override_settings
from django.utils import timezone
from rest_framework.test import APIClient

from apps.medical.employee_test_data import import_employee_fixtures
from apps.branches.models import Branch, BranchAccess
from apps.businesses.models import BusinessMember, RolePermission
from apps.clients.models import Client
from . import tests_patient_services as profiles
from . import tests_record_services as records
from .appointment_context import read_appointment_clinical_context
from .audit import MedicalAuditUnavailable
from .models import DentalMedicalRecord, DentalRecordReservation, MedicalAuditEvent, MedicalRoleAssignment, PatientProfile
from .patient_services import create_patient_profile
from .record_numbering import reserve_number
from .record_registry import read_record_registry


keys = dict(MEDICAL_DATA_KEYS={"test": profiles.key(7)}, MEDICAL_DATA_ACTIVE_KEY_ID="test",
            MEDICAL_IDENTITY_INDEX_KEY=profiles.key(8))


@override_settings(**keys)
class AllocationTests(TestCase):
    @classmethod
    def setUpTestData(cls):
        profiles.PatientCreationTests.setUpTestData.__func__(cls)
        cls.other = Branch.objects.create(business=cls.business, name="Second")
        cls.assignment.branches.add(cls.other)
        import_employee_fixtures()
        cls.crm_branch.branches.add(cls.other)

    def test_registration_and_replay_share_one_reservation_across_branches(self):
        patient, _ = profiles.PatientCreationTests.create(self)
        same, replayed = profiles.PatientCreationTests.create(self)
        self.assertTrue(replayed)
        self.assertEqual(patient, same)
        second, _ = profiles.PatientCreationTests.create(self, branch_id=self.other.pk,
            client_id=self.relative.pk, idempotency_key="second", iin=None)
        self.assertFalse(DentalMedicalRecord.objects.exists())
        self.assertEqual(patient.identity_status, "unverified")
        self.assertEqual(list(DentalRecordReservation.objects.order_by("sequence").values_list(
            "number", "patient_id", "reserved_by_id", "record_id")), [
            ("МК-000001", patient.pk, self.reception.pk, None),
            ("МК-000002", second.pk, self.reception.pk, None)])

    def test_registration_failure_does_not_consume_a_number(self):
        with patch("apps.medical.audit.MedicalAuditEvent.objects.create", side_effect=DatabaseError("synthetic")):
            with self.assertRaises(MedicalAuditUnavailable):
                profiles.PatientCreationTests.create(self)
        self.assertFalse(DentalRecordReservation.objects.exists())
        self.assertFalse(PatientProfile.objects.exists())
        profiles.PatientCreationTests.create(self)
        self.assertEqual(DentalRecordReservation.objects.get().number, "МК-000001")


@override_settings(**keys)
class NumberOpeningTests(TestCase):
    @classmethod
    def setUpTestData(cls):
        records.DentalRecordOpeningTests.setUpTestData.__func__(cls)

    def post(self, key="open", **values):
        api = APIClient()
        api.force_authenticate(self.doctor)
        return api.post("/api/medical/records/", {
            "business_id": self.business.pk, "patient_id": self.patient.pk,
            "appointment_id": self.appointment.pk, "expected_patient_revision": self.patient.revision,
            **values}, format="json", HTTP_IDEMPOTENCY_KEY=key)

    def context(self):
        return read_appointment_clinical_context(actor=self.doctor, business_id=self.business.pk,
                                                appointment_id=self.appointment.pk)

    def another(self, business=None):
        business = business or self.business
        client = Client.objects.create(business=business, full_name="Сергей Иванов")
        return PatientProfile.objects.create(business=business, client=client, created_by=self.owner)

    def test_auto_number_consumed_once_and_only_shown_for_allowed_opening(self):
        reserved = reserve_number(patient=self.patient, actor=self.owner)
        self.assertEqual(self.context()["reserved_number"], reserved.number)
        created = self.post()
        self.assertEqual(created.status_code, 201, created.data)
        self.assertNotIn(reserved.number, str(created.data))
        self.assertEqual(self.post().status_code, 200)
        self.assertEqual(self.post(key="other").status_code, 409)
        reserved.refresh_from_db()
        self.assertEqual(reserved.record.number, reserved.number)
        self.assertEqual(self.context()["active_record"]["number"], reserved.number)
        self.assertNotIn("reserved_number", self.context())
        self.assertEqual(DentalRecordReservation.objects.count(), 1)
        self.assertEqual(MedicalAuditEvent.objects.filter(action="record_opened").count(), 1)

    def test_manual_import_preserves_both_numbers_and_does_not_recycle_reservation(self):
        slot = reserve_number(patient=self.patient, actor=self.owner)
        self.assertEqual(self.post(number="  Карта-17/Б  ").status_code, 201)
        slot.refresh_from_db()
        self.assertEqual((slot.number, slot.record.number), ("МК-000001", "Карта-17/Б"))
        self.assertEqual((slot.reserved_by, slot.record.opened_by), (self.owner, self.doctor))
        self.assertTrue(slot.reserved_at <= slot.record.opened_at)
        history = read_record_registry(actor=self.doctor, business_id=self.business.pk, query=slot.record.number)
        row, = history["results"]
        self.assertEqual(row["reservation"], {"number": slot.number, "reserved_at": slot.reserved_at})
        self.assertEqual(row["number"], "Карта-17/Б")
        self.assertEqual(self.post(number="another").status_code, 409)
        self.assertEqual(reserve_number(patient=self.another(), actor=self.owner).number, "МК-000002")

    def test_legacy_patient_skips_used_numbers_including_archives(self):
        for i, state in enumerate(("active", "archived"), 1):
            archive = dict(archived_at=timezone.now(), archived_by=self.owner) if state == "archived" else {}
            DentalMedicalRecord.objects.create(patient=self.another(), business=self.business, opened_by=self.owner,
                number=f"МК-{i:06d}", state=state, opened_at=timezone.now() - timedelta(days=5), **archive)
        self.assertIsNone(self.context()["reserved_number"])
        self.assertEqual(self.post(number="МК-000002").status_code, 409)
        self.assertEqual(self.post().status_code, 201)
        self.assertEqual(DentalMedicalRecord.objects.get(patient=self.patient).number, "МК-000003")

    def test_other_clinic_has_its_own_counter(self):
        other = type(self.business).objects.create(owner=self.owner, name="Вторая", slug="other-record-numbers")
        slot = reserve_number(patient=self.another(other), actor=self.owner)
        self.assertEqual(self.post().status_code, 201)
        self.assertEqual(DentalMedicalRecord.objects.get().number, slot.number)

    def test_cannot_claim_someone_elses_reservation(self):
        slot = reserve_number(patient=self.another(), actor=self.owner)
        for invalid in (" ", None, "x" * 65):
            self.assertEqual(self.post(number=invalid).status_code, 400)
        response = self.post(number=slot.number)
        self.assertEqual(response.status_code, 409)
        self.assertNotIn(slot.patient.client.full_name, str(response.data))
        self.assertFalse(DentalMedicalRecord.objects.exists())
        self.assertEqual(self.post().status_code, 201)
        self.assertEqual(DentalMedicalRecord.objects.get().number, "МК-000002")

    def test_unverified_patient_has_no_record_and_reservation_is_private(self):
        slot = reserve_number(patient=self.patient, actor=self.owner)
        PatientProfile.objects.filter(pk=self.patient.pk).update(identity_status="unverified", verified_at=None,
            verified_by=None, verification_evidence_encrypted="")
        self.assertNotIn("reserved_number", self.context())
        self.assertEqual(self.post().status_code, 409)
        self.assertFalse(DentalMedicalRecord.objects.exists())
        slot.refresh_from_db()
        self.assertIsNone(slot.record_id)

    def test_failed_audit_preserves_pending_number(self):
        slot = reserve_number(patient=self.patient, actor=self.owner)
        with patch("apps.medical.audit.MedicalAuditEvent.objects.create", side_effect=DatabaseError("synthetic")):
            self.assertEqual(self.post().status_code, 503)
        slot.refresh_from_db()
        self.assertIsNone(slot.record_id)
        self.assertFalse(DentalMedicalRecord.objects.exists())
        self.assertEqual(self.post().status_code, 201)
        self.assertEqual(DentalMedicalRecord.objects.get().number, slot.number)

    def test_read_only_context_does_not_receive_a_pending_number(self):
        reserve_number(patient=self.patient, actor=self.owner)
        RolePermission.objects.filter(business_role=self.role, resource="medical_records",
                                      action="create").update(is_allowed=False)
        import_employee_fixtures()
        self.assertNotIn("reserved_number", self.context())
        self.assertEqual(self.post().status_code, 403)
        self.assertFalse(DentalMedicalRecord.objects.exists())

    @override_settings(ENVIRONMENT="local")
    def test_unmigrated_local_dev_keeps_the_previous_manual_contract(self):
        with patch.object(connection.introspection, "table_names", return_value=[]):
            self.assertNotIn("reserved_number", self.context())
            self.assertEqual(self.post().status_code, 409)
            self.assertEqual(self.post(number="legacy").status_code, 201)


@skipUnless(connection.vendor == "postgresql", "Cross-connection row locks require PostgreSQL")
@override_settings(**keys)
class ConcurrentReservationTests(TransactionTestCase):
    def test_two_staff_register_distinct_patients_concurrently(self):
        profiles.PatientCreationTests.setUpTestData.__func__(self)
        second = get_user_model().objects.create_user(username="registration-second")
        member = BusinessMember.objects.create(business=self.business, user=second, role="specialist",
                                               crm_access={"clients": {"view": "business"}})
        assignment = MedicalRoleAssignment.objects.create(member=member, business_role=self.assignment.business_role,
            kind="reception", granted_by=self.owner)
        assignment.branches.add(self.branch)
        import_employee_fixtures()
        BranchAccess.objects.create(member=member, all_branches=True)
        barrier = Barrier(2)

        def register(actor, client_id):
            close_old_connections()
            try:
                barrier.wait(timeout=10)
                return create_patient_profile(actor=actor, business_id=self.business.pk, client_id=client_id,
                    branch_id=self.branch.pk, demographics={}, idempotency_key=f"registration-{client_id}")[0].pk
            finally:
                connections.close_all()

        with ThreadPoolExecutor(max_workers=2) as pool:
            futures = [pool.submit(register, self.reception, self.patient_client.pk),
                       pool.submit(register, second, self.relative.pk)]
            patients = {f.result(timeout=30) for f in futures}
        self.assertEqual(len(patients), 2)
        self.assertEqual(set(DentalRecordReservation.objects.filter(patient_id__in=patients)
                             .values_list("number", flat=True)), {"МК-000001", "МК-000002"})
