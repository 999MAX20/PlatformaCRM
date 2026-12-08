from django.test import TestCase
from rest_framework.test import APIClient

from apps.accounts.models import User
from apps.branches.access import accessible_branches
from apps.branches.models import Branch, BranchAccess
from apps.businesses.access import Actions, Resources, can
from apps.businesses.models import Business, BusinessInvitation, BusinessMember


class InvitationBranchesTests(TestCase):
    def setUp(self):
        self.owner = User.objects.create_user(username="branch-invite-owner", email="branch-owner@example.test")
        self.business = Business.objects.create(owner=self.owner, name="Dental", slug="branch-invite", business_type="dentistry")
        self.initial = Branch.objects.create(business=self.business, name="Initial", uses_business_defaults=True)
        self.other = Branch.objects.create(business=self.business, name="Other")
        self.api = APIClient()
        self.api.force_authenticate(self.owner)

    def create_invitation(self, **payload):
        return self.api.post("/api/team/invitations/", {
            "business": self.business.pk, "email": "invitee@example.test", "delivery_channel": "manual",
            "access_cells": [], **payload,
        }, format="json")

    def accept(self, invitation):
        self.api.force_authenticate(None)
        return self.api.post("/api/team/invitations/accept/", {
            "token": str(invitation.token), "password": "Fixture-use-only-72!",
        }, format="json")

    def test_branch_and_record_scope_take_effect_together_on_acceptance(self):
        access = {"all_branches": False, "branch_ids": [self.other.pk]}
        issued = self.create_invitation(branch_access=access, access_cells=[
            {"resource": "appointments", "action": "view", "scope": "business"},
            {"resource": "appointments", "action": "update", "scope": "own"},
        ])
        self.assertEqual(issued.status_code, 201, issued.data)
        self.assertEqual(issued.data["branch_access"], access)
        invitation = BusinessInvitation.objects.get(pk=issued.data["id"])
        self.assertFalse(BranchAccess.objects.filter(member__business=self.business).exists())
        response = self.accept(invitation)
        self.assertEqual(response.status_code, 200, response.data)
        member = BusinessMember.objects.get(business=self.business, user__email=invitation.email)
        self.assertEqual(list(accessible_branches(member.user, self.business)), [self.other])
        self.assertEqual(can(member.user, self.business, Resources.APPOINTMENTS, Actions.VIEW).scope, "business")
        self.assertEqual(can(member.user, self.business, Resources.APPOINTMENTS, Actions.UPDATE).scope, "own")

    def test_foreign_branch_and_non_owner_are_rejected(self):
        foreign = Business.objects.create(owner=self.owner, name="Foreign", slug="branch-invite-foreign")
        branch = Branch.objects.create(business=foreign, name="Foreign")
        response = self.create_invitation(branch_access={"all_branches": False, "branch_ids": [branch.pk]})
        self.assertEqual(response.status_code, 400, response.data)
        admin = User.objects.create_user(username="branch-invite-admin", email="branch-admin@example.test")
        BusinessMember.objects.create(business=self.business, user=admin, role="admin",
            crm_access={"team": {"manage": "business"}})
        self.assertTrue(can(admin, self.business, Resources.TEAM, Actions.MANAGE).allowed)
        self.api.force_authenticate(admin)
        response = self.create_invitation(branch_access={"all_branches": True, "branch_ids": []})
        self.assertEqual(response.status_code, 403, response.data)
        self.assertFalse(self.business.invitations.exists())

    def test_paused_branch_does_not_consume_invitation(self):
        issued = self.create_invitation(branch_access={"all_branches": False, "branch_ids": [self.other.pk]})
        self.assertEqual(issued.status_code, 201, issued.data)
        invitation = BusinessInvitation.objects.get(pk=issued.data["id"])
        Branch.objects.filter(pk=self.other.pk).update(is_active=False)
        response = self.accept(invitation)
        self.assertEqual(response.status_code, 400, response.data)
        invitation.refresh_from_db()
        self.assertIsNone(invitation.accepted_at)
        self.assertFalse(User.objects.filter(email=invitation.email).exists())

    def test_legacy_invitation_inherits_initial_branch(self):
        issued = self.create_invitation()
        self.assertEqual(issued.status_code, 201, issued.data)
        invitation = BusinessInvitation.objects.get(pk=issued.data["id"])
        self.assertIsNone(invitation.branch_access)
        response = self.accept(invitation)
        self.assertEqual(response.status_code, 200, response.data)
        member = BusinessMember.objects.get(business=self.business, user__email=invitation.email)
        self.assertFalse(BranchAccess.objects.filter(member=member).exists())
        self.assertEqual(list(accessible_branches(member.user, self.business)), [self.initial])
