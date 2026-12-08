from datetime import timedelta
from uuid import uuid4

from django.test import TestCase
from django.utils import timezone
from rest_framework.test import APIClient

from apps.accounts.models import User
from apps.businesses.access import can
from apps.businesses.models import Business, BusinessMember, BusinessRole, RolePermission
from apps.clients.models import Client
from apps.payments.models import Payment
from apps.scheduling.models import Appointment
from apps.services.models import Service


class DentalDetailAccessTests(TestCase):
    @classmethod
    def setUpTestData(cls):
        cls.owner = User.objects.create_user(username="detail-owner", email="detail-owner@example.test")
        cls.employee = User.objects.create_user(username="detail-employee", email="detail-employee@example.test")
        cls.business = Business.objects.create(owner=cls.owner, name="Dental", slug="dental-detail", business_type="dentistry")
        cls.member = BusinessMember.objects.create(business=cls.business, user=cls.employee, role="manager", crm_access={
            "clients": dict.fromkeys(("view", "update", "view_notes", "edit_notes"), "business"),
            "appointments": dict.fromkeys(("view", "update", "reschedule", "cancel"), "business"),
            "payments": dict.fromkeys(("view", "create", "manage", "refund"), "business"),
        })
        cls.patient = Client.objects.create(business=cls.business, full_name="Synthetic patient", notes="Private fixture")
        service = Service.objects.create(business=cls.business, name="Consultation", duration_minutes=30)
        start = timezone.now() + timedelta(days=2)
        cls.appointment = Appointment.objects.create(business=cls.business, client=cls.patient, service=service,
                                                     start_at=start, end_at=start + timedelta(minutes=30))

    def setUp(self):
        self.api = APIClient()

    def deny(self, *pairs):
        self.api.force_authenticate(self.owner)
        self.member.refresh_from_db()
        result = self.api.post(f"/api/team/members/{self.member.pk}/individual-access/", {
            "expected_updated_at": self.member.updated_at.isoformat(),
            "cells": [{"resource": resource, "action": action, "scope": "none"} for resource, action in pairs],
        }, format="json")
        self.assertEqual(result.status_code, 200, result.data)
        self.api.force_authenticate(self.employee)

    def test_appointment_deny_covers_commands_and_card_without_revoking_update(self):
        self.deny(("appointments", "reschedule"), ("appointments", "cancel"))
        self.assertTrue(can(self.employee, self.business, "appointments", "update", obj=self.appointment).allowed)
        card = self.api.get(f"/api/appointments/{self.appointment.pk}/crm-card/")
        self.assertEqual(card.status_code, 200, card.data)
        actions = {action["id"]: action["allowed"] for action in card.data["available_action_details"]}
        self.assertFalse(actions["reschedule"])
        self.assertFalse(actions["cancel"])
        for suffix, data in (
            ("reschedule", {"start_at": (self.appointment.start_at + timedelta(hours=1)).isoformat()}),
            ("cancel", {"reason": "Synthetic test", "expected_updated_at": self.appointment.updated_at.isoformat()}),
        ):
            result = self.api.post(f"/api/appointments/{self.appointment.pk}/{suffix}/", data, format="json")
            self.assertEqual(result.status_code, 403, result.data)
        self.appointment.refresh_from_db()
        self.assertEqual(self.appointment.status, Appointment.Statuses.CREATED)
        self.api.force_authenticate(self.owner)
        result = self.api.post(f"/api/appointments/{self.appointment.pk}/cancel/", {
            "reason": "Synthetic test", "expected_updated_at": self.appointment.updated_at.isoformat(),
        }, format="json")
        self.assertEqual(result.status_code, 200, result.data)

    def test_invited_employee_cannot_reschedule_when_snapshot_denies_it(self):
        self.api.force_authenticate(self.owner)
        catalog = self.api.get("/api/team/permissions/catalog/")
        self.assertEqual(catalog.status_code, 200, catalog.data)
        self.assertNotIn("role_presets", catalog.data)
        result = self.api.post("/api/team/invitations/", {
            "business": self.business.pk,
            "email": "draft-selected-rights@example.test",
            "delivery_channel": "manual",
            "access_cells": [
                {"resource": "appointments", "action": "view", "scope": "business"},
                {"resource": "appointments", "action": "update", "scope": "business"},
                {"resource": "appointments", "action": "reschedule", "scope": "none"},
            ],
        }, format="json")
        self.assertEqual(result.status_code, 201, result.data)

        recipient = APIClient()
        accepted = recipient.post("/api/team/invitations/accept/", {
            "token": result.data["token"], "password": "SyntheticDental82!",
        }, format="json")
        self.assertEqual(accepted.status_code, 200, accepted.data)
        invitee = User.objects.get(email="draft-selected-rights@example.test")
        recipient.force_authenticate(invitee)
        self.assertTrue(can(invitee, self.business, "appointments", "update", obj=self.appointment).allowed)
        card = recipient.get(f"/api/appointments/{self.appointment.pk}/crm-card/")
        self.assertEqual(card.status_code, 200, card.data)
        actions = {action["id"]: action["allowed"] for action in card.data["available_action_details"]}
        self.assertFalse(actions["reschedule"])
        denied = recipient.post(f"/api/appointments/{self.appointment.pk}/reschedule/", {
            "start_at": (self.appointment.start_at + timedelta(hours=1)).isoformat(),
        }, format="json")
        self.assertEqual(denied.status_code, 403, denied.data)

    def test_note_can_be_read_without_allowing_overwrite_or_clear(self):
        self.deny(("clients", "edit_notes"))
        path = f"/api/clients/{self.patient.pk}/"
        self.assertEqual(self.api.get(path).data["notes"], "Private fixture")
        for value, status in (("Replacement", 403), ("", 200)):
            result = self.api.patch(path, {
                "notes": value, "expected_updated_at": self.patient.updated_at.isoformat(),
            }, format="json")
            self.assertEqual(result.status_code, status, result.data)
            self.patient.refresh_from_db()
            self.assertEqual(self.patient.notes, "Private fixture")
        self.deny(("clients", "view_notes"))
        self.assertEqual(self.api.get(path).data["notes"], "")

    def test_refund_deny_keeps_receipt_and_cannot_be_replayed(self):
        path = "/api/client-payments/"
        self.api.force_authenticate(self.employee)
        result = self.api.post(path, {
            "business": self.business.pk, "client": self.patient.pk, "submission_id": str(uuid4()),
            "amount": "80.00", "currency": "KZT", "method": "cash", "occurred_at": timezone.now().isoformat(),
        }, format="json")
        self.assertEqual(result.status_code, 201, result.data)
        receipt = result.data["id"]
        self.assertTrue(result.data["can_refund"])
        refund = {"business": self.business.pk, "original": receipt, "submission_id": str(uuid4()),
                  "amount": "20.00", "method": "cash", "occurred_at": timezone.now().isoformat(), "reason": "Fixture"}
        self.assertEqual(self.api.post(path, refund, format="json").status_code, 201)
        self.deny(("payments", "refund"))
        result = self.api.get(f"{path}{receipt}/", {"business": self.business.pk})
        self.assertFalse(result.data["can_refund"])
        self.assertEqual(self.api.post(path, refund, format="json").status_code, 403)
        self.assertEqual(self.api.post(path, {**refund, "submission_id": str(uuid4())}, format="json").status_code, 403)
        self.assertEqual(Payment.objects.filter(original_id=receipt).count(), 1)

    def test_detailed_allow_does_not_grant_base_update(self):
        self.deny(("appointments", "update"))
        self.assertFalse(can(self.employee, self.business, "appointments", "cancel", obj=self.appointment).allowed)

    def test_generic_permission_editor_cannot_remove_individual_denial(self):
        self.deny(("appointments", "cancel"))
        role = BusinessRole.objects.create(business=self.business, name="Former staff role")
        rule = RolePermission.objects.create(business_role=role, resource="appointments", action="cancel", scope="business")
        BusinessMember.objects.filter(pk=self.member.pk).update(business_role=role)
        self.api.force_authenticate(self.owner)
        path = f"/api/team/role-permissions/{rule.pk}/"
        self.assertEqual(self.api.patch(path, {"scope": "business", "is_allowed": True}, format="json").status_code, 404)
        self.assertEqual(self.api.delete(path).status_code, 404)
        response = self.api.post(f"/api/team/roles/{role.pk}/visibility/", {
            "permission_ids": [rule.pk], "scope": "business",
        }, format="json")
        self.assertEqual(response.status_code, 404)
        self.assertFalse(can(self.employee, self.business, "appointments", "cancel", obj=self.appointment).allowed)
