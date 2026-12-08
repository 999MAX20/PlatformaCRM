from django.test import TestCase
from rest_framework.test import APIClient

from apps.accounts.models import User
from apps.branches.access import accessible_branches
from apps.branches.models import Branch
from apps.businesses.access import can, ensure_default_roles
from apps.businesses.models import Business, BusinessInvitation, BusinessMember, BusinessRole
from apps.core.models import AuditLog


class SettingsRoleLifecycleTests(TestCase):
    def setUp(self):
        self.owner = User.objects.create_user(username="settings-role-owner", email="settings-role-owner@example.test")
        self.staff = User.objects.create_user(username="settings-role-staff", email="settings-role-staff@example.test")
        self.business = Business.objects.create(owner=self.owner, name="Settings dental", slug="settings-dental",
                                                business_type="dentistry")
        ensure_default_roles(self.business)
        self.member = BusinessMember.objects.create(business=self.business, user=self.staff, role="operator")
        self.api = APIClient()
        self.api.force_authenticate(self.owner)

    def _create(self, name="Coordinator"):
        response = self.api.post("/api/team/roles/settings/", {
            "business": self.business.pk, "name": name,
            "cells": [{"resource": "appointments", "action": "view", "scope": "own"}],
        }, format="json")
        self.assertEqual(response.status_code, 201, response.data)
        return BusinessRole.objects.get(pk=response.data["id"])

    def test_role_assignment_pending_invitation_rename_and_replacement(self):
        role = self._create()
        url = f"/api/team/roles/{role.pk}/"
        assignment = self.api.patch(f"/api/team/members/{self.member.pk}/", {"business_role": role.pk}, format="json")
        self.assertEqual(assignment.status_code, 200, assignment.data)
        self.assertTrue(can(self.staff, self.business, "appointments", "view").allowed)
        self.assertFalse(can(self.staff, self.business, "appointments", "create").allowed)
        branch = Branch.objects.create(business=self.business, name="Branch for invitation")
        Branch.objects.create(business=self.business, name="Another branch")
        invite = self.api.post("/api/team/invitations/", {
            "business": self.business.pk, "business_role": role.pk, "role": "operator",
            "email": "invite-settings@example.test", "delivery_channel": "manual",
            "branch_access": {"all_branches": False, "branch_ids": [branch.pk]},
        }, format="json")
        self.assertEqual(invite.status_code, 201, invite.data)
        self.assertEqual(invite.data["source_role_id"], role.pk)
        self.assertEqual(self.api.patch(url + "settings/", {"name": "Renamed"}, format="json").status_code, 200)
        preview = self.api.get(f"/api/team/invitations/preview/{invite.data['token']}/")
        self.assertEqual(preview.data["role_name"], "Renamed")
        usage = self.api.get(url + "usage/").data
        self.assertEqual([item["id"] for item in usage["members"]], [self.member.pk])
        self.assertEqual([item["id"] for item in usage["invitations"]], [invite.data["id"]])
        target = self.business.roles.get(is_system=True, preset_key="operator")
        payload = {"members": [self.member.pk], "invitations": [invite.data["id"]], "replacement": target.pk}
        self.assertEqual(self.api.post(url + "replace-and-remove/", {**payload, "invitations": []}, format="json").status_code, 409)
        self.assertEqual(self.api.post(url + "replace-and-remove/", {**payload, "replacement": None}, format="json").status_code, 400)
        removed = self.api.post(url + "replace-and-remove/", payload, format="json")
        self.assertEqual(removed.status_code, 204, removed.data)
        role.refresh_from_db()
        self.member.refresh_from_db()
        invitation = BusinessInvitation.objects.get(pk=invite.data["id"])
        self.assertFalse(role.is_active)
        self.assertEqual(self.member.business_role_id, target.pk)
        self.assertNotEqual(invitation.business_role_id, target.pk)
        self.assertEqual(invitation.branch_access, invite.data["branch_access"])
        self.assertEqual(str(invitation.token), str(invite.data["token"]))
        self.assertFalse(invitation.business_role.permissions.get(resource="appointments", action="create").is_allowed)
        self.assertTrue(AuditLog.objects.filter(business=self.business, action=AuditLog.Actions.DELETE).exists())
        self.api.force_authenticate(None)
        accepted = self.api.post("/api/team/invitations/accept/", {
            "token": str(invitation.token), "password": "Fixture-only-password-51!",
        }, format="json")
        self.assertEqual(accepted.status_code, 200, accepted.data)
        invited = User.objects.get(email=invitation.email)
        self.assertEqual(list(accessible_branches(invited, self.business)), [branch])
        self.assertFalse(can(invited, self.business, "appointments", "create").allowed)

    def test_non_owner_and_foreign_replacement_are_denied(self):
        role = self._create()
        self.member.business_role = role
        self.member.save(update_fields=["business_role"])
        other = Business.objects.create(owner=self.owner, name="Other clinic", slug="other-settings-dental")
        foreign = BusinessRole.objects.create(business=other, name="Foreign", preset_key="settings-role")
        payload = {"members": [self.member.pk], "invitations": [], "replacement": foreign.pk}
        url = f"/api/team/roles/{role.pk}/"
        self.assertEqual(self.api.post(url + "replace-and-remove/", payload, format="json").status_code, 400)
        self.api.force_authenticate(self.staff)
        self.assertIn(self.api.get(url + "usage/").status_code, (403, 404))
        self.assertIn(self.api.post(url + "replace-and-remove/", payload, format="json").status_code, (403, 404))
        role.refresh_from_db()
        self.assertTrue(role.is_active)

    def test_unused_role_can_be_removed(self):
        role = self._create()
        response = self.api.post(f"/api/team/roles/{role.pk}/replace-and-remove/", {
            "members": [], "invitations": [],
        }, format="json")
        self.assertEqual(response.status_code, 204, response.data)
        role.refresh_from_db()
        self.assertFalse(role.is_active)

    def test_standard_template_updates_members_and_new_invitations(self):
        operator = self.business.roles.get(is_system=True, preset_key="operator")
        url = f"/api/team/roles/{operator.pk}/settings/"
        cells = [{"resource": "appointments", "action": "view", "scope": "none"},
                 {"resource": "clinic_services", "action": "update", "scope": "business"}]
        self.assertEqual(self.api.patch(url, {"name": "Other", "cells": cells}, format="json").status_code, 400)
        self.assertEqual(self.api.patch(url, {"cells": cells}, format="json").status_code, 200)
        self.member.refresh_from_db()
        self.assertEqual(self.member.business_role_id, operator.pk)
        self.assertFalse(can(self.staff, self.business, "appointments", "view").allowed)
        self.assertTrue(can(self.staff, self.business, "clinic_services", "view").allowed)
        self.assertTrue(can(self.staff, self.business, "clinic_services", "update").allowed)
        invitation = self.api.post("/api/team/invitations/", {
            "business": self.business.pk, "role": "operator",
            "email": "standard-settings@example.test", "delivery_channel": "manual",
        }, format="json")
        self.assertEqual(invitation.status_code, 201, invitation.data)
        self.assertEqual(invitation.data["business_role"], operator.pk)
        owner_role = self.business.roles.get(is_system=True, preset_key="owner")
        self.assertEqual(self.api.patch(f"/api/team/roles/{owner_role.pk}/settings/", {"cells": cells}, format="json").status_code, 404)
