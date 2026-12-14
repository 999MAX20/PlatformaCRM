from datetime import timedelta
from uuid import uuid4

from django.test import TestCase, override_settings
from django.utils import timezone
from rest_framework.test import APIClient

from apps.medical.employee_test_data import import_employee_fixtures
from apps.accounts.models import User
from apps.branches.models import BranchAccess
from apps.businesses.models import Business, BusinessCapability, BusinessInvitation, BusinessMember, RolePermission
from apps.payments.models import Payment
from apps.scheduling.models import Appointment
from .models import MedicalAuditEvent, MedicalRoleAssignment
from .tests_encounter_open import OpenPrimaryEncounterTests
from .tests_patient_services import key


@override_settings(MEDICAL_DATA_KEYS={"test": key(7)}, MEDICAL_DATA_ACTIVE_KEY_ID="test",
                   MEDICAL_IDENTITY_INDEX_KEY=key(8), DEV_FULL_ACCESS_BUSINESS="",
                   DENTAL_MEDICAL_RELEASE_ENABLED=True)
class ColleagueDataTests(TestCase):
    @classmethod
    def setUpTestData(cls):
        OpenPrimaryEncounterTests.setUpTestData.__func__(cls)
        business = cls.business
        business.business_type = "dentistry"
        business.profile_key = "dentistry"
        business.profile_version = 2
        business.profile_assigned_at = timezone.now()
        business.save()
        for name in ("medical_records", "appointments", "clients"):
            BusinessCapability.objects.update_or_create(business=business, module_key=name, defaults={"is_enabled": True})
        cls.reader = User.objects.create_user(username="colleague-reader", email="reader@colleague.test")
        cls.other = User.objects.create_user(username="colleague-other", email="other@colleague.test")
        cls.recipient = BusinessMember.objects.create(business=business, user=cls.reader, staff_position="doctor")
        cls.unselected = BusinessMember.objects.create(business=business, user=cls.other, staff_position="doctor")
        cls.role_assignment = MedicalRoleAssignment.objects.create(
            member=cls.recipient, business_role=cls.role, kind="doctor", granted_by=cls.owner,
        )
        cls.role_assignment.branches.add(cls.first)
        import_employee_fixtures()
        branch_access, _ = BranchAccess.objects.get_or_create(member=cls.recipient)
        branch_access.branches.set([cls.first])
        cls.allowed_payment = cls.payment(cls.appointment)
        cls.blocked = Appointment.objects.create(
            business=business, client=cls.appointment.client, branch=cls.second, service=cls.appointment.service,
            resource=cls.appointment.resource, start_at=cls.appointment.end_at + timedelta(minutes=1),
            end_at=cls.appointment.end_at + timedelta(minutes=31),
        )
        cls.payment(cls.blocked)

    @classmethod
    def payment(cls, appointment):
        return Payment.objects.create(
            business=cls.business, client=appointment.client, appointment=appointment,
            kind="receipt", amount="500", currency="KZT", occurred_at=timezone.now(),
            method="cash", submission_id=uuid4(), created_by=cls.owner,
        )

    def setUp(self):
        self.api = APIClient()
        self.endpoint = "/api/dental/colleague-data/"
        self.edit = f"/api/team/members/{self.recipient.pk}/individual-access/"

    def choose(self, **permissions):
        self.api.force_authenticate(self.owner)
        self.recipient.refresh_from_db()
        response = self.api.post(self.edit, {"expected_updated_at": self.recipient.updated_at.isoformat(),
            "colleague_access": [{"member_id": self.member.pk, **permissions}] if permissions else []}, format="json")
        self.assertEqual(response.status_code, 200, getattr(response, "data", response.status_code))
        self.api.force_authenticate(self.reader)

    def fetch(self, section, **overrides):
        return self.api.get(self.endpoint, {"business_id": self.business.pk, "member_id": self.member.pk,
                                           "section": section, **overrides})

    def test_independent_appointment_and_payment_access_is_branch_scoped_and_revocable(self):
        self.choose(appointments=True)
        data = self.fetch("appointments")
        self.assertEqual(data.status_code, 200, data.data)
        self.assertEqual([r["id"] for r in data.data["results"]], [self.appointment.pk])
        self.assertNotIn("amount", data.data["results"][0])
        self.assertEqual(self.fetch("payments").status_code, 403)
        self.assertEqual(self.fetch("medical_records").status_code, 403)
        self.assertEqual(self.fetch("appointments", member_id=self.unselected.pk).status_code, 403)
        foreign = Business.objects.create(owner=self.owner, name="Foreign", slug="colleague-data-other", business_type="dentistry")
        self.assertEqual(self.fetch("appointments", business_id=foreign.pk).status_code, 403)
        self.assertEqual(self.api.patch(f"/api/appointments/{self.appointment.pk}/", {"notes": "denied"}).status_code, 404)

        self.choose(payments=True)
        self.assertEqual(self.fetch("appointments").status_code, 403)
        payments = self.fetch("payments")
        self.assertEqual(payments.status_code, 200, payments.data)
        self.assertEqual([r["id"] for r in payments.data["results"]], [self.allowed_payment.pk])
        self.assertEqual(payments["Cache-Control"], "private, no-store")
        self.choose()
        self.assertEqual(self.fetch("payments").status_code, 403)
        self.assertNotIn("colleague_data", self.api.get("/api/auth/me/").data["capabilities"][str(self.business.pk)])

    def test_medical_read_is_exact_audited_and_requires_current_assignment(self):
        version, _ = OpenPrimaryEncounterTests.open(self)
        exam = version.encounter
        type(exam).objects.filter(pk=exam.pk).update(state="finalized", ended_at=timezone.now(), finalized_at=timezone.now(),
                                                     finalized_by=self.doctor)
        self.choose(medical_records=True)
        self.assertEqual(self.fetch("appointments").status_code, 403)
        self.assertEqual(self.fetch("payments").status_code, 403)
        listing = self.fetch("medical_records")
        self.assertEqual(listing.status_code, 200, listing.data)
        self.assertEqual([row["id"] for row in listing.data["results"]], [exam.pk])
        self.assertEqual(self.fetch("medical_records", encounter_id=exam.pk + 1).status_code, 404)
        detail = self.fetch("medical_records", encounter_id=exam.pk)
        self.assertEqual(detail.status_code, 200, detail.data)
        self.assertEqual(detail.data["content"]["complaints"], "Private synthetic clinical text")
        self.assertTrue(MedicalAuditEvent.objects.filter(actor=self.reader, encounter_version=version, action="read").exists())
        self.assertEqual(self.api.post(self.endpoint, {}).status_code, 405)
        self.role_assignment.branches.clear()
        import_employee_fixtures()
        self.assertEqual(self.fetch("medical_records", encounter_id=exam.pk).status_code, 404)
        self.role_assignment.revoked_at = timezone.now()
        self.role_assignment.save(update_fields=["revoked_at"])
        import_employee_fixtures()
        self.assertEqual(self.fetch("medical_records", encounter_id=exam.pk).status_code, 403)

    def test_writes_validate_selection_owner_and_revision_and_login_revokes_read(self):
        self.recipient.refresh_from_db()
        fields = {"expected_updated_at": self.recipient.updated_at.isoformat()}
        foreign = Business.objects.create(owner=self.owner, name="Foreign", slug="colleague-write-other")
        foreign_doctor = BusinessMember.objects.create(business=foreign, user=self.other, staff_position="doctor")
        self.api.force_authenticate(self.owner)
        for target in (self.recipient, foreign_doctor):
            response = self.api.post(self.edit, fields | {"colleague_access": [{"member_id": target.pk, "payments": True}]},
                                     format="json")
            self.assertEqual(response.status_code, 400)
        self.api.force_authenticate(self.reader)
        self.assertIn(self.api.post(self.edit, fields | {"colleague_access": []}, format="json").status_code, (403, 404))
        self.choose(payments=True)
        self.api.force_authenticate(self.owner)
        self.assertEqual(self.api.post(self.edit, fields | {"colleague_access": []}, format="json").status_code, 409)
        self.api.force_authenticate(self.reader)
        self.assertTrue(self.api.get("/api/auth/me/").data["capabilities"][str(self.business.pk)]["colleague_data"])
        type(self.member).objects.filter(pk=self.member.pk).update(is_active=False)
        self.assertEqual(self.fetch("payments").status_code, 403)

    def test_manual_invitation_carries_grants_but_omits_inactive_doctor_at_acceptance(self):
        newcomer = User.objects.create_user(username="colleague-newcomer", email="incoming@colleague.test")
        self.api.force_authenticate(self.owner)
        response = self.api.post("/api/team/invitations/", {"business": self.business.pk, "email": newcomer.email,
            "delivery_channel": "manual", "access_cells": [], "staff_position": "doctor", "colleague_access": [
                {"member_id": self.member.pk, "payments": True}, {"member_id": self.unselected.pk, "appointments": True},
            ]}, format="json")
        self.assertEqual(response.status_code, 201, response.data)
        invite = BusinessInvitation.objects.get(pk=response.data["id"])
        type(self.member).objects.filter(pk=self.member.pk).update(is_active=False)
        self.api.force_authenticate(newcomer)
        response = self.api.post("/api/team/invitations/accept/", {"token": str(invite.token)}, format="json")
        self.assertEqual(response.status_code, 200, response.data)
        membership = BusinessMember.objects.get(business=self.business, user=newcomer)
        self.assertEqual([row["member_id"] for row in membership.colleague_access], [self.unselected.pk])
        self.assertEqual(membership.crm_access, {})
