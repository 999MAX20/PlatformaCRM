"""Integration boundaries for the single dental employee permission editor."""
from datetime import timedelta
from importlib import import_module
from types import SimpleNamespace
from unittest.mock import patch

from django.apps import apps
from django.db import connection
from django.test import TestCase, override_settings
from django.utils import timezone
from rest_framework.exceptions import PermissionDenied
from rest_framework.test import APIClient

from apps.accounts.models import User
from apps.branches.models import Branch, BranchAccess
from apps.core.domain_errors import ModuleDisabled
from apps.medical.models import MedicalRoleAssignment
from apps.medical.role_access import assert_medical_branch_permission, assert_medical_role_permission
from .access import can
from .dental_access import CLINICAL_ACTIONS
from .models import Business, BusinessCapability, BusinessInvitation, BusinessMember, BusinessRole, RolePermission


def cell(resource, action, scope="business"):
    return {"resource": resource, "action": action, "scope": scope}


@override_settings(DEV_FULL_ACCESS_BUSINESS="", DEV_FULL_ACCESS_MEMBER_ID=None,
                   DENTAL_MEDICAL_RELEASE_ENABLED=True, DENTAL_FINANCIAL_EVENTS_ENABLED=True)
class EmployeeAccessTests(TestCase):
    @classmethod
    def setUpTestData(cls):
        cls.owner = User.objects.create_user(username="clinic-director", email="director@clinic.example")
        cls.rival = User.objects.create_user(username="other-director", email="other@clinic.example")
        cls.clinic, cls.other = [
            Business.objects.create(owner=actor, slug=slug, name=slug, currency="KZT", business_type="dentistry",
                profile_key="dentistry", profile_version=2, profile_assigned_at=timezone.now())
            for actor, slug in ((cls.owner, "clinic"), (cls.rival, "other"))]
        for clinic in (cls.clinic, cls.other):
            for module in ("medical_records", "clients", "appointments"):
                BusinessCapability.objects.create(business=clinic, module_key=module, is_enabled=True)
        cls.central = Branch.objects.create(business=cls.clinic, name="Center")
        cls.north = Branch.objects.create(business=cls.clinic, name="North")
        cls.foreign = Branch.objects.create(business=cls.other, name="Other")
        cls.applicant = User.objects.create_user(username="new-employee", email="member@clinic.example")

    def setUp(self):
        self.api = APIClient()
        self.api.force_authenticate(self.owner)
        self.employee = APIClient()
        self.employee.force_authenticate(self.applicant)

    def invite(self, position, *cells):
        result = self.api.post("/api/team/invitations/", {"business": self.clinic.pk, "email": self.applicant.email,
            "staff_position": position, "delivery_channel": "manual", "access_cells": list(cells),
            "branch_access": {"all_branches": False, "branch_ids": [self.central.pk]}}, format="json")
        self.assertEqual(result.status_code, 201, result.data)
        return BusinessInvitation.objects.get(pk=result.data["id"])

    def join(self, position, *cells):
        invitation = self.invite(position, *cells)
        accepted = self.employee.post("/api/team/invitations/accept/", {"token": str(invitation.token)}, format="json")
        self.assertEqual(accepted.status_code, 200, accepted.data)
        member = BusinessMember.objects.get(business=self.clinic, user=self.applicant)
        self.assertEqual(member.staff_position, position)
        self.assertEqual(member.crm_access, invitation.crm_access)
        self.assertFalse(MedicalRoleAssignment.objects.filter(member=member).exists())
        return member

    def change(self, member, *cells, client=None, **fields):
        return (client or self.api).post(f"/api/team/members/{member.pk}/individual-access/",
            {"expected_updated_at": member.updated_at.isoformat(), "cells": list(cells), **fields}, format="json")

    def check(self, resource, action, branch=None):
        return assert_medical_branch_permission(self.applicant, self.clinic, resource, action, branch=branch or self.central)

    def test_doctor_own_clients_follow_appointments_in_visible_branches_only(self):
        from datetime import timedelta
        from apps.clients.models import Client
        from apps.core.crm_read_scope import readable_link, readable_queryset
        from apps.scheduling.models import Appointment, Resource, Service

        member = self.join("doctor", cell("appointments", "view", "own"), cell("clients", "view", "own"),
                           cell("medical_patients", "view", "own"))
        service = Service.objects.create(business=self.clinic, name="Consultation")
        def book(actor, branch, number):
            resource, _ = Resource.objects.get_or_create(business=self.clinic, linked_user=actor,
                defaults={"name": actor.username, "resource_type": "staff"})
            start = timezone.now() + timedelta(hours=number)
            client = Client.objects.create(business=self.clinic, full_name=f"Person {number}")
            return Appointment.objects.create(business=self.clinic, branch=branch, resource=resource, service=service,
                client=client, start_at=start, end_at=start + timedelta(minutes=30))
        mine = book(self.applicant, self.central, 1)
        other = book(self.owner, self.central, 2)
        north = book(self.applicant, self.north, 3)
        elsewhere = Client.objects.create(business=self.other, full_name="Outside")
        params = {"actor": self.applicant, "business": self.clinic, "resource": "clients"}
        def visible(expected):
            self.assertEqual(set(readable_queryset(Client.objects.all(), **params)), set(expected))
            for client in [mine.client, other.client, north.client, elsewhere]:
                self.assertEqual(readable_link(client, **params) is not None, client in expected)
        visible([mine.client])
        self.assertFalse(can(self.applicant, self.clinic, "clients", "update", obj=mine.client).allowed)
        for state in ("completed", "cancelled", "no_show", "confirmed"):
            Appointment.objects.filter(pk=mine.pk).update(status=state)
            visible([mine.client] if state in ("completed", "confirmed") else [])
        Appointment.objects.filter(pk=mine.pk).update(is_archived=True)
        visible([])
        Appointment.objects.filter(pk=mine.pk).update(is_archived=False)
        for resource in ("appointments", "medical_patients", "clients"):
            grants = {k: v for k, v in member.crm_access.items() if k != resource}
            BusinessMember.objects.filter(pk=member.pk).update(crm_access=grants)
            visible([])

    def test_director_has_every_action_and_cannot_be_edited_or_implied_by_role_text(self):
        for resource, actions in CLINICAL_ACTIONS.items():
            for action in actions:
                with self.subTest(resource=resource, action=action):
                    ctx = assert_medical_branch_permission(self.owner, self.clinic, resource, action, branch=self.north)
                    self.assertTrue(ctx.director)
                    self.assertEqual(ctx.scope, "business")
        member = BusinessMember.objects.get(user=self.owner, business=self.clinic)
        self.assertFalse(MedicalRoleAssignment.objects.filter(member=member).exists())
        self.assertIn(self.change(member, cell("medical_records", "view", "none")).status_code, (403, 404))
        fake = BusinessMember.objects.create(business=self.clinic, user=self.applicant, role="owner")
        with self.assertRaises(PermissionDenied):
            self.check("medical_records", "view")
        self.assertFalse(can(self.applicant, self.clinic, "settings", "update").allowed)
        with self.assertRaises(PermissionDenied):
            assert_medical_role_permission(self.owner, self.other, "medical_records", "view")
        Business.objects.filter(pk=self.clinic.pk).update(owner=self.rival)
        with self.assertRaises(PermissionDenied):
            assert_medical_role_permission(self.owner, self.clinic, "medical_records", "view")

    def test_doctor_exact_access_branch_and_revoke_without_relogin(self):
        member = self.join("doctor", cell("appointments", "view", "own"), cell("medical_records", "view"),
                           cell("medical_records", "create"), cell("medical_documents", "view"), cell("medical_patients", "view"))
        self.assertEqual(self.check("medical_records", "create").kind, "doctor")
        visible = self.employee.get("/api/auth/me/").data["capabilities"][str(self.clinic.pk)]["medical_workspace"]
        self.assertTrue(visible["record_registry"])
        self.assertFalse(visible["patient_data"])
        self.assertEqual(self.check("medical_patients", "view").kind, "doctor")
        for branch in (self.north, self.foreign):
            with self.assertRaises(PermissionDenied):
                self.check("medical_records", "view", branch)
        with self.assertRaises(PermissionDenied):
            self.check("medical_documents", "sign")
        self.assertIn(self.change(member, cell("medical_documents", "sign"), client=self.employee).status_code, (403, 404))
        self.assertEqual(self.change(member, cell("medical_records", "view", "none")).status_code, 200)
        with self.assertRaises(PermissionDenied):
            self.check("medical_records", "view")
        self.assertEqual(self.change(member, cell("medical_records", "view")).status_code, 409)
        visible = self.employee.get("/api/auth/me/").data["capabilities"][str(self.clinic.pk)]["medical_workspace"]
        self.assertFalse(visible["record_registry"])
        self.assertTrue(can(self.applicant, self.clinic, "appointments", "view").allowed)

    def test_formy_hint_follows_employee_permissions_and_is_not_a_second_role(self):
        from apps.ai_core.speech_views import formy_medical_role
        url = "/api/onboarding/formy-progress/"
        member = self.join("doctor", cell("medical_records", "view", "own"))

        def check_hint(api, actor, expected):
            response = api.get(url, {"business": self.clinic.pk})
            self.assertEqual(response.status_code, 200, response.data)
            self.assertEqual(response.data["medical_role"], expected)
            self.assertEqual(formy_medical_role(actor, self.clinic), expected)

        check_hint(self.api, self.owner, "head")
        check_hint(self.employee, self.applicant, "doctor")
        result = self.change(member, cell("medical_records", "view", "none"))
        self.assertEqual(result.status_code, 200, result.data)
        check_hint(self.employee, self.applicant, None)
        self.assertFalse(MedicalRoleAssignment.objects.filter(member__business=self.clinic).exists())

    def test_ready_print_has_minimal_card_branch_options_without_calendar_or_patient_search(self):
        member = self.join("administrator", cell("clients", "view"), cell("medical_documents", "print_ready"))
        url = "/api/medical/patients/card-branches/"
        query = {"business_id": self.clinic.pk}
        response = self.employee.get(url, query)
        self.assertEqual(response.status_code, 200, response.data)
        self.assertEqual(response.data, {"branches": [{"id": self.central.pk, "name": self.central.name}]})
        self.assertIn("no-store", response["Cache-Control"])
        self.assertFalse(can(self.applicant, self.clinic, "appointments", "view").allowed)
        self.assertEqual(self.employee.get("/api/medical/patients/search-access/", query).status_code, 403)
        self.assertEqual(self.employee.get(url, {"business_id": self.other.pk}).status_code, 403)
        self.assertEqual(self.employee.get(url, query | {"branch_id": self.north.pk}).status_code, 400)
        member.crm_access["_clinical_limit"] = {"branches": [self.north.pk]}
        member.save(update_fields=["crm_access"])
        self.assertEqual(self.employee.get(url, query).data, {"branches": []})
        BranchAccess.objects.get(member=member).branches.add(self.north)
        self.assertEqual(self.employee.get(url, query).data, {"branches": [{"id": self.north.pk, "name": self.north.name}]})
        result = self.change(member, cell("medical_documents", "print_ready", "none"))
        self.assertEqual(result.status_code, 200, result.data)
        self.assertEqual(self.employee.get(url, query).status_code, 403)

    def test_administrator_has_patient_preparation_and_ready_print_without_clinical_editing(self):
        member = self.join("administrator", cell("clients", "view"), cell("medical_patients", "view"),
            cell("medical_patients", "create"), cell("medical_documents", "print_ready"))
        self.assertEqual(self.check("medical_patients", "create").kind, "reception")
        self.check("medical_documents", "print_ready")
        workspace = self.employee.get("/api/auth/me/").data["capabilities"][str(self.clinic.pk)]["medical_workspace"]
        self.assertTrue(workspace["patient_data"])
        self.assertTrue(workspace["print_ready"])
        self.assertFalse(workspace["record_registry"])
        for resource, action in (("medical_records", "view"), ("medical_documents", "sign")):
            with self.assertRaises(PermissionDenied):
                self.check(resource, action)
            self.assertEqual(self.change(member, cell(resource, action)).status_code, 400)

    def test_assistant_no_supervision_or_signature_and_job_switch_clears_old_clinical_rights(self):
        member = self.join("assistant", cell("medical_records", "view"), cell("medical_records", "update"))
        self.assertEqual(self.check("medical_records", "update").kind, "assistant")
        for resource, action in (("medical_records", "supervise"), ("medical_documents", "sign"),
                                 ("medical_documents", "issue"), ("medical_documents", "export")):
            self.assertEqual(self.change(member, cell(resource, action)).status_code, 400)
        self.assertEqual(self.change(member, staff_position="doctor").status_code, 200)
        with self.assertRaises(PermissionDenied):
            self.check("medical_records", "update")

    def test_accountant_explicit_reporting_only_and_revoke(self):
        from apps.payments.cash_shifts import cash_accounting_business

        member = self.join("accountant", cell("cash_accounting_reports", "view"))
        self.assertEqual(cash_accounting_business(self.applicant, self.clinic.pk), self.clinic)
        for area, action in (("payments", "create"), ("team", "manage"), ("clients", "view")):
            self.assertFalse(can(self.applicant, self.clinic, area, action).allowed)
        with self.assertRaises(PermissionDenied):
            self.check("medical_records", "view")
        with self.assertRaises(PermissionDenied):
            cash_accounting_business(self.applicant, self.other.pk)
        self.assertEqual(self.change(member, cell("cash_accounting_reports", "view", "none")).status_code, 200)
        with self.assertRaises(PermissionDenied):
            cash_accounting_business(self.applicant, self.clinic.pk)

    def test_colleague_charts_need_doctor_view_at_invitation_and_edit(self):
        target = BusinessMember.objects.create(business=self.clinic, user=self.owner, role="owner")
        rows = [{"member_id": target.pk, "medical_records": True}]
        for position, cells in (("administrator", []), ("assistant", [cell("medical_records", "view", "own")]),
                                ("doctor", [])):
            result = self.api.post("/api/team/invitations/", {"business": self.clinic.pk,
                "email": self.applicant.email, "staff_position": position, "delivery_channel": "manual",
                "access_cells": cells, "colleague_access": rows,
                "branch_access": {"all_branches": False, "branch_ids": [self.central.pk]}}, format="json")
            self.assertEqual(result.status_code, 400, result.data)
            self.assertIn("colleague_access", result.data)
        self.assertFalse(BusinessInvitation.objects.filter(business=self.clinic).exists())
        member = self.join("assistant", cell("medical_records", "view", "own"))
        response = self.change(member, colleague_access=rows)
        self.assertEqual(response.status_code, 400, response.data)
        member.refresh_from_db()
        self.assertFalse(member.colleague_access)

    def test_revoking_chart_view_or_switching_to_assistant_keeps_only_other_colleague_sections(self):
        target = BusinessMember.objects.create(business=self.clinic, user=self.owner, role="owner")
        second = BusinessMember.objects.create(business=self.clinic, user=self.rival, staff_position="doctor")
        rows = [{"member_id": target.pk, "medical_records": True, "payments": True, "appointments": True},
                {"member_id": second.pk, "medical_records": True}]
        member = self.join("doctor", cell("medical_records", "view", "own"))

        def save(*cells, **fields):
            response = self.change(member, *cells, **fields)
            self.assertEqual(response.status_code, 200, response.data)
            member.refresh_from_db()

        save(colleague_access=rows)
        self.assertEqual(len(member.colleague_access), 2)
        save(cell("medical_records", "view", "none"))
        expected = [dict(rows[0], medical_records=False)]
        self.assertEqual(member.colleague_access, expected)
        save(cell("medical_records", "view", "own"))
        self.assertEqual(member.colleague_access, expected)
        save(colleague_access=rows)
        save(staff_position="assistant")
        self.assertEqual(member.colleague_access, expected)
        self.assertNotIn("medical_records", member.crm_access)

    def test_extra_doctor_permissions_and_module_state(self):
        member = self.join("doctor", cell("medical_records", "view"))
        self.assertEqual(self.change(member, cell("medical_documents", "approve")).status_code, 400)
        self.assertEqual(self.change(member, cell("medical_records", "supervise"),
                                     cell("medical_documents", "approve")).status_code, 400)
        self.assertEqual(self.change(member, cell("medical_records", "supervise"),
                                     cell("medical_documents", "view"), cell("medical_documents", "approve")).status_code, 200)
        member.refresh_from_db()
        self.assertEqual(self.change(member, cell("medical_documents", "view", "none")).status_code, 400)
        self.assertEqual(self.check("medical_documents", "approve").kind, "head")
        self.assertFalse(self.check("medical_documents", "approve").director)
        BusinessCapability.objects.filter(business=self.clinic, module_key="medical_records").update(is_enabled=False)
        for user in (self.applicant, self.owner):
            with self.assertRaises(ModuleDisabled):
                assert_medical_role_permission(user, self.clinic, "medical_documents", "view")

        member.refresh_from_db()
        self.assertEqual(self.change(member, cell("medical_documents", "create")).status_code, 403)
        self.assertEqual(self.change(member, cell("medical_documents", "approve", "none"),
                                     cell("medical_documents", "view", "none"),
                                     cell("medical_records", "supervise", "none")).status_code, 200)
        member.refresh_from_db()
        self.assertEqual(member.crm_access, {"medical_records": {"view": "business"}})

    def test_medical_module_must_be_enabled_at_invitation_issue_and_acceptance(self):
        invitation = self.invite("doctor", cell("medical_records", "view"))
        BusinessCapability.objects.filter(business=self.clinic, module_key="medical_records").update(is_enabled=False)
        request = {"business": self.clinic.pk, "email": "other@clinic.example", "staff_position": "doctor",
                   "access_cells": [cell("medical_records", "view")], "delivery_channel": "manual"}
        self.assertEqual(self.api.post("/api/team/invitations/", request, format="json").status_code, 403)
        self.assertEqual(self.employee.post("/api/team/invitations/accept/",
            {"token": str(invitation.token)}, format="json").status_code, 403)
        self.assertFalse(BusinessMember.objects.filter(user=self.applicant).exists())
        invitation.refresh_from_db()
        self.assertEqual(invitation.status, "pending")
        self.assertEqual(BusinessInvitation.objects.filter(business=self.clinic).count(), 1)

    def test_no_old_role_editor_and_no_grant_after_inviter_loses_ownership(self):
        for command in ("workspace", "assign", "roles", "revoke"):
            self.assertEqual(self.api.post(f"/api/medical/role-management/{command}/", {}, format="json").status_code, 404)
        invitation = self.invite("doctor", cell("medical_records", "view"))
        Business.objects.filter(pk=self.clinic.pk).update(owner=self.rival)
        self.assertEqual(self.employee.post("/api/team/invitations/accept/",
            {"token": str(invitation.token)}, format="json").status_code, 403)
        self.assertFalse(BusinessMember.objects.filter(user=self.applicant).exists())

    def test_transfer_keeps_legacy_scope_without_live_role_dependency(self):
        employee = BusinessMember.objects.create(business=self.clinic, user=self.applicant,
            crm_access={"clients": {"view": "own"}})
        BranchAccess.objects.create(member=employee, all_branches=True)
        role = BusinessRole.objects.create(business=self.clinic, name="Historic clinician")
        old = MedicalRoleAssignment.objects.create(member=employee, business_role=role, kind="doctor", granted_by=self.owner)
        old.branches.add(self.central)
        rule = RolePermission.objects.create(business_role=role, resource="medical_records", action="view", scope="own")
        RolePermission.objects.create(business_role=role, resource="medical_records", action="create", is_allowed=False)
        with self.assertRaises(PermissionDenied):
            self.check("medical_records", "view")
        migration = import_module("apps.businesses.migrations.0022_dental_employee_permissions")
        migration.transfer_employee_access(apps, SimpleNamespace(connection=connection))
        rule.delete()
        employee.refresh_from_db()
        self.assertEqual(employee.crm_access["clients"]["view"], "own")
        self.assertEqual(self.check("medical_records", "view").scope, "own")
        with self.assertRaises(PermissionDenied):
            self.check("medical_records", "view", self.north)
        with self.assertRaises(PermissionDenied):
            self.check("medical_records", "create")
        self.assertEqual(self.change(employee, use_employee_branches=True).status_code, 200)
        self.check("medical_records", "view", self.north)
        self.assertTrue(MedicalRoleAssignment.objects.filter(member=employee).exists())

    def test_assignment_revoked_or_self_granted_is_not_migrated(self):
        employee = BusinessMember.objects.create(business=self.clinic, user=self.applicant)
        role = BusinessRole.objects.create(business=self.clinic, name="Retired")
        old = MedicalRoleAssignment.objects.create(member=employee, business_role=role, kind="head",
                                                    granted_by=self.owner, revoked_at=timezone.now()+timedelta(seconds=1))
        migration = import_module("apps.businesses.migrations.0022_dental_employee_permissions")
        for change in ({"revoked_at": timezone.now()+timedelta(seconds=1)}, {"revoked_at": None, "granted_by": self.applicant}):
            MedicalRoleAssignment.objects.filter(pk=old.pk).update(**change)
            migration.transfer_employee_access(apps, SimpleNamespace(connection=connection))
            employee.refresh_from_db()
            self.assertEqual(employee.crm_access, {})

    def test_failure_to_audit_rolls_back_permission_change(self):
        member = self.join("doctor")
        with patch("apps.businesses.individual_crm_access.write_audit_log", side_effect=RuntimeError("no audit")):
            result = self.change(member, cell("medical_records", "view"))
            self.assertEqual(result.status_code, 500)
        member.refresh_from_db()
        self.assertNotIn("medical_records", member.crm_access)
        with self.assertRaises(PermissionDenied):
            self.check("medical_records", "view")
