from datetime import timedelta
from types import SimpleNamespace
from unittest.mock import patch

from django.db import connection
from django.db.migrations.executor import MigrationExecutor
from django.test import TestCase, TransactionTestCase, override_settings
from django.utils import timezone
from rest_framework.exceptions import PermissionDenied
from rest_framework.test import APIClient

from apps.accounts.models import User
from apps.branches.models import Branch, BranchAccess
from apps.core.custom_fields import custom_field_role_allowed
from apps.core.models import CustomFieldDefinition
from apps.medical.models import MedicalRoleAssignment
from apps.medical.role_access import assert_medical_role_permission
from .access import can
from .models import Business, BusinessCapability, BusinessInvitation, BusinessMember, BusinessRole, RolePermission, RoutingPolicy
from .routing import eligible_routing_members


@override_settings(DEV_FULL_ACCESS_BUSINESS="", DENTAL_MEDICAL_RELEASE_ENABLED=True)
class DirectCRMAccessTests(TestCase):
    @classmethod
    def setUpTestData(cls):
        cls.owner, cls.employee, cls.peer = [
            User.objects.create_user(username=name, email=f"{name}@example.test")
            for name in ("direct-owner", "direct-employee", "direct-peer")
        ]
        cls.clinic = Business.objects.create(owner=cls.owner, name="Clinic", slug="direct-clinic", business_type="dentistry")
        cls.other = Business.objects.create(owner=cls.peer, name="Other business", slug="direct-other", business_type="other")
        cls.first = Branch.objects.create(business=cls.clinic, name="Allowed")
        cls.second = Branch.objects.create(business=cls.clinic, name="Restricted")
        cls.member = BusinessMember.objects.create(
            business=cls.clinic, user=cls.employee, role="admin",
            crm_access={"appointments": {"view": "business"}, "clients": {"view": "own"}},
        )
        grant = BranchAccess.objects.create(member=cls.member)
        grant.branches.add(cls.first)

    def test_direct_access_is_exact_and_branch_and_tenant_still_apply(self):
        obj = SimpleNamespace(_meta=SimpleNamespace(label_lower="scheduling.appointment"),
                              business_id=self.clinic.pk, branch_id=self.first.pk)
        self.assertTrue(can(self.employee, self.clinic, "appointments", "view", obj).allowed)
        obj.branch_id = self.second.pk
        self.assertFalse(can(self.employee, self.clinic, "appointments", "view", obj).allowed)
        self.assertFalse(can(self.employee, self.other, "appointments", "view").allowed)
        obj.business_id = self.other.pk
        self.assertFalse(can(self.employee, self.clinic, "appointments", "view", obj).allowed)
        self.assertFalse(can(self.employee, self.clinic, "appointments", "update").allowed)
        self.assertEqual(can(self.employee, self.clinic, "clients", "view").scope, "own")

    def test_edit_is_per_person_and_rejects_stale_clinical_and_legacy_writes(self):
        api = APIClient()
        api.force_authenticate(self.owner)
        peer = BusinessMember.objects.create(business=self.clinic, user=self.peer, crm_access=self.member.crm_access)
        url = f"/api/team/members/{self.member.pk}/individual-access/"
        payload = {"expected_updated_at": self.member.updated_at.isoformat(),
                   "cells": [{"resource": "clients", "action": "view", "scope": "none"}]}
        with patch("apps.businesses.individual_crm_access.timezone.now", return_value=self.member.updated_at):
            self.assertEqual(api.post(url, payload, format="json").status_code, 200)
        self.assertEqual(api.post(url, payload, format="json").status_code, 409)
        self.assertFalse(can(self.employee, self.clinic, "clients", "view").allowed)
        peer.refresh_from_db()
        self.assertEqual(peer.crm_access["clients"]["view"], "own")
        self.member.refresh_from_db()
        payload["expected_updated_at"] = self.member.updated_at.isoformat()
        payload["cells"][0].update(resource="medical_records", scope="own")
        self.assertEqual(api.post(url, payload, format="json").status_code, 400)
        self.assertEqual(api.patch(f"/api/team/members/{self.member.pk}/", {"role": "admin"}, format="json").status_code, 400)
        self.assertEqual(api.get("/api/team/roles/").status_code, 404)
        self.assertEqual(api.get("/api/team/role-permissions/").status_code, 404)
        api.force_authenticate(self.employee)
        self.assertIn(api.post(url, payload, format="json").status_code, {403, 404})

    def test_untemplated_invitation_works_in_general_crm(self):
        api = APIClient()
        api.force_authenticate(self.peer)
        url = "/api/team/invitations/"
        payload = {"business": self.other.pk, "email": self.employee.email, "delivery_channel": "manual",
                   "access_cells": [{"resource": "clients", "action": "view", "scope": "team"}]}
        self.assertEqual(api.post(url, {**payload, "role": "admin"}, format="json").status_code, 400)
        response = api.post(url, payload, format="json")
        self.assertEqual(response.status_code, 201, response.data)
        invitation = BusinessInvitation.objects.get(pk=response.data["id"])
        self.assertIsNone(invitation.business_role_id)
        api.force_authenticate(self.employee)
        response = api.post(f"{url}accept/", {"token": str(invitation.token)}, format="json")
        self.assertEqual(response.status_code, 200, response.data)
        self.assertEqual(can(self.employee, self.other, "clients", "view").scope, "team")
        self.assertFalse(can(self.employee, self.other, "settings", "update").allowed)
        self.assertFalse(can(self.employee, self.other, "appointments", "view").allowed)

    def test_delegate_can_invite_without_rights_but_cannot_grant_or_assign_a_branch(self):
        self.member.crm_access = {"team": {"view": "business", "manage": "business"}}
        self.member.save(update_fields=["crm_access"])
        api = APIClient()
        api.force_authenticate(self.employee)
        url = "/api/team/invitations/"
        payload = {"business": self.clinic.pk, "email": "new-direct@example.test", "delivery_channel": "manual"}
        grant = [{"resource": "clients", "action": "view", "scope": "own"}]
        self.assertEqual(api.post(url, {**payload, "access_cells": grant}, format="json").status_code, 403)
        branch = {"all_branches": True, "branch_ids": []}
        self.assertEqual(api.post(url, {**payload, "access_cells": [], "branch_access": branch}, format="json").status_code, 403)
        response = api.post(url, {**payload, "access_cells": []}, format="json")
        self.assertEqual(response.status_code, 201, response.data)
        self.assertEqual(BusinessInvitation.objects.get(pk=response.data["id"]).crm_access, {})

    def test_staff_position_survives_invitation_and_does_not_grant_medical_access(self):
        api = APIClient()
        api.force_authenticate(self.owner)
        url = "/api/team/invitations/"
        response = api.post(url, {"business": self.clinic.pk, "email": self.peer.email, "delivery_channel": "manual",
                                  "staff_position": "assistant", "access_cells": []}, format="json")
        self.assertEqual(response.status_code, 201, response.data)
        invitation = BusinessInvitation.objects.get(pk=response.data["id"])
        preview = api.get(f"{url}preview/{invitation.token}/")
        self.assertEqual((preview.data["business_type"], preview.data["staff_position"]), ("dentistry", "assistant"))
        api.force_authenticate(self.peer)
        self.assertEqual(api.post(f"{url}accept/", {"token": str(invitation.token)}, format="json").status_code, 200)
        member = BusinessMember.objects.get(business=self.clinic, user=self.peer)
        self.assertEqual(member.staff_position, "assistant")
        self.assertEqual(member.crm_access, {})
        self.assertFalse(MedicalRoleAssignment.objects.filter(member=member).exists())

        edit_url = f"/api/team/members/{member.pk}/individual-access/"
        change = {"expected_updated_at": member.updated_at.isoformat(), "staff_position": "doctor"}
        self.assertIn(api.post(edit_url, change, format="json").status_code, {403, 404})
        api.force_authenticate(self.owner)
        self.assertEqual(api.patch(f"/api/team/members/{member.pk}/", {"staff_position": "doctor"}, format="json").status_code, 400)
        result = api.post(edit_url, change, format="json")
        self.assertEqual(result.status_code, 200, result.data)
        self.assertEqual(result.data["staff_position"], "doctor")
        self.assertEqual(result.data["access_cells"], [])
        self.assertEqual(api.post(edit_url, change, format="json").status_code, 409)
        self.assertFalse(MedicalRoleAssignment.objects.filter(member=member).exists())

    def test_dental_position_is_local_to_the_clinic_and_independent_of_archived_roles(self):
        api = APIClient()
        api.force_authenticate(self.employee)
        BusinessMember.objects.create(business=self.other, user=self.employee, staff_position="doctor")
        clinical = BusinessRole.objects.create(business=self.clinic, name="Administrative work")
        assignment = MedicalRoleAssignment.objects.create(
            member=self.member, business_role=clinical, kind="reception", granted_by=self.owner,
        )

        def memberships():
            response = api.get("/api/auth/me/")
            self.assertEqual(response.status_code, 200)
            return {row["business"]: row for row in response.data["memberships"]}

        self.assertEqual(memberships()[self.clinic.pk]["staff_position"], "")
        self.member.staff_position = "administrator"
        self.member.save(update_fields=["staff_position"])
        rows = memberships()
        self.assertEqual(rows[self.clinic.pk]["staff_position"], "administrator")
        self.assertEqual(rows[self.clinic.pk]["role"], "employee")
        self.assertNotIn("staff_position", rows[self.other.pk])
        self.assertFalse(can(self.employee, self.clinic, "settings", "update").allowed)

        assignment.revoked_at = timezone.now()
        assignment.save(update_fields=["revoked_at"])
        self.assertEqual(memberships()[self.clinic.pk]["staff_position"], "administrator")
        self.member.staff_position = "assistant"
        self.member.save(update_fields=["staff_position"])
        self.assertEqual(memberships()[self.clinic.pk]["staff_position"], "assistant")

        api.force_authenticate(self.owner)
        self.assertEqual(memberships()[self.clinic.pk]["role"], "owner")

    def test_disabling_login_keeps_medical_assignment_and_revokes_its_use(self):
        for module in ("medical_records", "clients", "appointments"):
            BusinessCapability.objects.create(business=self.clinic, module_key=module, is_enabled=True)
        self.clinic.profile_key = "dentistry"
        self.clinic.profile_version = 2
        self.clinic.profile_assigned_at = timezone.now()
        self.clinic.save(update_fields=["profile_key", "profile_version", "profile_assigned_at"])
        clinical = BusinessRole.objects.create(business=self.clinic, name="Clinical only")
        assignment = MedicalRoleAssignment.objects.create(
            member=self.member, business_role=clinical, kind="doctor", granted_by=self.owner,
        )
        assignment.branches.add(self.first)
        RolePermission.objects.create(business_role=clinical, resource="medical_records", action="view", scope="own")
        with self.assertRaises(PermissionDenied):
            assert_medical_role_permission(self.employee, self.clinic, "medical_records", "view")
        self.member.staff_position = "doctor"
        self.member.crm_access["medical_records"] = {"view": "own"}
        self.member.save(update_fields=["staff_position", "crm_access"])
        self.assertEqual(assert_medical_role_permission(self.employee, self.clinic, "medical_records", "view").member_id,
                         self.member.pk)
        api = APIClient()
        api.force_authenticate(self.owner)
        member_url = f"/api/team/members/{self.member.pk}/"
        self.assertEqual(api.delete(member_url).status_code, 409)
        self.assertEqual(api.delete(f"/api/team/roles/{clinical.pk}/").status_code, 404)
        self.assertEqual(api.patch(member_url, {"is_active": False}, format="json").status_code, 200)
        self.assertTrue(MedicalRoleAssignment.objects.filter(pk=assignment.pk).exists())
        with self.assertRaises(PermissionDenied):
            assert_medical_role_permission(self.employee, self.clinic, "medical_records", "view")


@override_settings(DEV_FULL_ACCESS_BUSINESS="", DENTAL_MEDICAL_RELEASE_ENABLED=True)
class CRMAccessMigrationTests(TransactionTestCase):
    def test_legacy_scopes_pending_invitation_and_clinical_assignment_survive(self):
        before = ("businesses", "0018_business_company_contacts")
        after = ("businesses", "0022_dental_employee_permissions")
        executor = MigrationExecutor(connection)
        self.addCleanup(lambda: MigrationExecutor(connection).migrate(executor.loader.graph.leaf_nodes()))
        executor.migrate([before])
        old = executor.loader.project_state([before]).apps
        OldMember = old.get_model("businesses", "BusinessMember")
        OldInvitation = old.get_model("businesses", "BusinessInvitation")
        OldRouting = old.get_model("businesses", "RoutingPolicy")
        owner = User.objects.create_user(username="migration-owner", email="migration-owner@example.test")
        doctor = User.objects.create_user(username="migration-doctor", email="migration-doctor@example.test")
        recipient = User.objects.create_user(username="migration-pending", email="migration-pending@example.test")
        clinic = Business.objects.create(owner=owner, name="Clinic", slug="migration-clinic", business_type="dentistry",
                                         profile_key="dentistry", profile_version=2, profile_assigned_at=timezone.now())
        for module in ("medical_records", "clients", "appointments"):
            BusinessCapability.objects.create(business=clinic, module_key=module, is_enabled=True)
        shared = BusinessRole.objects.create(business=clinic, name="Old matrix", preset_key="settings-role")
        clinical = BusinessRole.objects.create(business=clinic, name="Clinical")
        RolePermission.objects.create(business_role=shared, resource="appointments", action="manage", scope="team")
        RolePermission.objects.create(business_role=shared, resource="appointments", action="delete", scope="none", is_allowed=False)
        RolePermission.objects.create(business_role=shared, resource="clinic_schedule", action="update", scope="business")
        RolePermission.objects.create(business_role=clinical, resource="medical_records", action="view", scope="own")
        old_member = OldMember.objects.create(business_id=clinic.pk, user_id=doctor.pk, role="operator", business_role_id=shared.pk)
        branch = Branch.objects.create(business=clinic, name="Allowed")
        grant = BranchAccess.objects.create(member_id=old_member.pk)
        grant.branches.add(branch)
        assignment = MedicalRoleAssignment.objects.create(
            member_id=old_member.pk, business_role=clinical, kind="doctor", granted_by=owner,
        )
        assignment.branches.add(branch)
        invitation = OldInvitation.objects.create(
            business_id=clinic.pk, email=recipient.email, role="operator", business_role_id=shared.pk,
            invited_by_id=owner.pk, expires_at=timezone.now() + timedelta(hours=1),
            branch_access={"all_branches": False, "branch_ids": [branch.pk]},
        )
        field = CustomFieldDefinition.objects.create(
            business=clinic, entity_type="client", key="restricted", label="Restricted",
            permissions_json={"view_roles": ["operator"], "edit_roles": ["admin"]},
        )
        policy = OldRouting.objects.create(
            business_id=clinic.pk, resource="leads", mode="round_robin", eligible_roles=["operator"],
        )
        MigrationExecutor(connection).migrate([after])
        shared.permissions.update(scope="business", is_allowed=True)
        self.assertEqual(can(doctor, clinic, "appointments", "view").scope, "team")
        self.assertFalse(can(doctor, clinic, "appointments", "delete").allowed)
        self.assertTrue(can(doctor, clinic, "clinic_schedule", "view").allowed)
        self.assertFalse(can(doctor, clinic, "clients", "view_notes").allowed)
        self.assertEqual(assert_medical_role_permission(doctor, clinic, "medical_records", "view").member_id, old_member.pk)
        self.assertTrue(MedicalRoleAssignment.objects.filter(pk=assignment.pk).exists())
        self.assertEqual(list(grant.branches.values_list("pk", flat=True)), [branch.pk])
        field.refresh_from_db()
        self.assertTrue(custom_field_role_allowed(field, doctor, "view"))
        self.assertFalse(custom_field_role_allowed(field, doctor, "edit"))
        self.assertEqual(list(eligible_routing_members(policy=RoutingPolicy.objects.get(pk=policy.pk))
                              .values_list("user_id", flat=True)), [doctor.pk])
        api = APIClient()
        api.force_authenticate(owner)
        listed = api.get(f"/api/team/members/?business={clinic.pk}").data
        rows = listed.get("results") if isinstance(listed, dict) else listed
        self.assertEqual(next(row for row in rows if row["id"] == old_member.pk)["staff_position"], "doctor")
        api.force_authenticate(recipient)
        response = api.post("/api/team/invitations/accept/", {"token": str(invitation.token)}, format="json")
        self.assertEqual(response.status_code, 200, response.data)
        self.assertEqual(can(recipient, clinic, "appointments", "view").scope, "team")
        self.assertFalse(can(recipient, clinic, "appointments", "delete").allowed)
        member = BusinessMember.objects.get(business=clinic, user=recipient)
        self.assertEqual(list(BranchAccess.objects.get(member=member).branches.values_list("pk", flat=True)), [branch.pk])
        field.refresh_from_db()
        self.assertTrue(custom_field_role_allowed(field, recipient, "view"))
        self.assertFalse(custom_field_role_allowed(field, recipient, "edit"))
        self.assertEqual(set(eligible_routing_members(policy=RoutingPolicy.objects.get(pk=policy.pk))
                             .values_list("user_id", flat=True)), {doctor.pk, recipient.pk})
