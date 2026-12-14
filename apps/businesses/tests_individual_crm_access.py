from django.test import TestCase
from rest_framework.test import APIClient

from apps.accounts.models import User
from .access import can
from .models import Business, BusinessInvitation, BusinessMember, BusinessRole, RolePermission


class IndividualCRMAccessTests(TestCase):
    def setUp(self):
        self.owner, self.first, self.second = [
            User.objects.create_user(username=name, email=f"{name}@example.test")
            for name in ("clinic-owner", "clinic-first", "clinic-second")
        ]
        self.business = Business.objects.create(owner=self.owner, name="Clinic", slug="access-clinic", business_type="dentistry")
        self.owner_member = BusinessMember.objects.create(business=self.business, user=self.owner, role="owner")
        self.shared = BusinessRole.objects.create(business=self.business, name="Shared")
        self.member, self.peer = [
            BusinessMember.objects.create(business=self.business, user=user, role="operator", business_role=self.shared,
                crm_access={"clients": {"view": "business"}, "appointments": {"create": "business"}})
            for user in (self.first, self.second)
        ]
        self.api = APIClient()
        self.api.force_authenticate(self.owner)

    def change(self, member, *, resource="clients", scope="none"):
        return self.api.post(f"/api/team/members/{member.pk}/individual-access/", {
            "expected_updated_at": member.updated_at.isoformat(),
            "cells": [{"resource": resource, "action": "view", "scope": scope}],
        }, format="json")

    def test_individual_deny_does_not_change_peer_or_other_cells(self):
        self.assertTrue(can(self.first, self.business, "clients", "view").allowed)
        response = self.change(self.member)
        self.assertEqual(response.status_code, 200, response.data)
        self.assertFalse(can(self.first, self.business, "clients", "view").allowed)
        self.assertTrue(can(self.second, self.business, "clients", "view").allowed)
        self.assertTrue(can(self.first, self.business, "appointments", "create").allowed)
        self.assertEqual(self.change(self.member).status_code, 409)
        self.member.refresh_from_db()
        self.assertEqual(self.change(self.member, scope="own").status_code, 200)
        self.assertEqual(can(self.first, self.business, "clients", "view").scope, "own")

    def test_owner_non_owner_foreign_and_clinical_boundaries(self):
        self.assertEqual(self.change(self.owner_member).status_code, 403)
        self.assertEqual(self.change(self.member, resource="medical_records", scope="own").status_code, 400)
        other = Business.objects.create(owner=self.first, name="Other", slug="other-access-clinic", business_type="dentistry")
        foreign = BusinessMember.objects.create(business=other, user=self.second, role="operator")
        self.assertEqual(self.change(foreign).status_code, 404)
        self.api.force_authenticate(self.first)
        self.assertIn(self.change(self.peer).status_code, (403, 404))

    def test_invitation_rejects_legacy_role_and_keeps_its_individual_snapshot(self):
        template = BusinessRole.objects.create(business=self.business, name="Front desk", preset_key="invitation-template")
        rule = RolePermission.objects.create(business_role=template, resource="clients", action="view", scope="own")
        payload = {
            "business": self.business.pk, "email": "invite-clinic@example.test",
            "delivery_channel": "manual", "access_cells": [{"resource": "clients", "action": "view", "scope": "own"}],
        }
        self.assertEqual(self.api.post("/api/team/invitations/", payload | {"business_role": template.pk}, format="json").status_code, 400)
        response = self.api.post("/api/team/invitations/", payload, format="json")
        self.assertEqual(response.status_code, 201, response.data)
        invitation = BusinessInvitation.objects.get(pk=response.data["id"])
        self.assertIsNone(invitation.business_role_id)
        rule.scope = "business"
        rule.save(update_fields=["scope"])
        self.assertEqual(invitation.crm_access, {"clients": {"view": "own"}})

    def test_invitation_keeps_selected_payment_action_without_inheriting_manage(self):
        template = BusinessRole.objects.create(business=self.business, name="Desk", preset_key="invitation-template")
        RolePermission.objects.create(business_role=template, resource="payments", action="manage", scope="business")
        response = self.api.post("/api/team/invitations/", {
            "business": self.business.pk, "email": "custom-invite@example.test",
            "delivery_channel": "manual",
            "access_cells": [{"resource": "payments", "action": "manage", "scope": "none"},
                             {"resource": "payments", "action": "create", "scope": "business"}],
        }, format="json")
        self.assertEqual(response.status_code, 201, response.data)
        invitation = BusinessInvitation.objects.get(pk=response.data["id"])
        self.assertEqual(invitation.crm_access, {"payments": {"create": "business"}})
        self.assertTrue(template.permissions.get(resource="payments", action="manage").is_allowed)

    def test_invitation_can_deny_business_settings_and_keep_schedule(self):
        response = self.api.post("/api/team/invitations/", {
            "business": self.business.pk, "email": "settings-invite@example.test",
            "delivery_channel": "manual",
            "access_cells": [
                {"resource": "settings", "action": "update", "scope": "none"},
                {"resource": "clinic_schedule", "action": "update", "scope": "business"},
            ],
        }, format="json")
        self.assertEqual(response.status_code, 201, response.data)
        invitation = BusinessInvitation.objects.get(pk=response.data["id"])
        invitee = User.objects.create_user(username="settings-invite", email=invitation.email)
        invitee_api = APIClient()
        invitee_api.force_authenticate(invitee)
        accepted = invitee_api.post("/api/team/invitations/accept/", {"token": str(invitation.token)}, format="json")
        self.assertEqual(accepted.status_code, 200, accepted.data)
        self.assertFalse(can(invitee, self.business, "settings", "update").allowed)
        self.assertTrue(can(invitee, self.business, "clinic_schedule", "update").allowed)
        self.assertFalse(can(invitee, self.business, "clinic_services", "update").allowed)
        denied = invitee_api.patch(f"/api/businesses/{self.business.pk}/", {"name": "Denied"}, format="json")
        self.assertEqual(denied.status_code, 403, denied.data)

    def test_invitation_matrix_refuses_hidden_cells_and_non_owner(self):
        payload = {
            "business": self.business.pk, "email": "denied-invite@example.test",
            "delivery_channel": "manual",
            "access_cells": [{"resource": "medical_records", "action": "view", "scope": "own"}],
        }
        self.assertEqual(self.api.post("/api/team/invitations/", payload, format="json").status_code, 400)
        self.member.crm_access = {"team": {"manage": "business"}}
        self.member.save(update_fields=["crm_access"])
        self.api.force_authenticate(self.first)
        payload["access_cells"] = [{"resource": "clients", "action": "view", "scope": "own"}]
        self.assertEqual(self.api.post("/api/team/invitations/", payload, format="json").status_code, 403)
        self.assertFalse(self.business.invitations.exists())

    def test_clinic_settings_grants_reach_only_their_own_api(self):
        from apps.branches.single_location import ensure_initial_location
        from apps.scheduling.services import ensure_appointment_message_settings
        branch = ensure_initial_location(self.business)
        message = ensure_appointment_message_settings(self.business)[0]
        message_list = f"/api/appointment-message-settings/?business={self.business.pk}&include_access=1"
        service = {"business": self.business.pk, "name": "Dental cleaning", "duration_minutes": 30,
                   "price_from": None, "locations": []}
        hours = {"business": self.business.pk, "days": [{"weekday": 1, "start_time": "09:00",
                 "end_time": "17:00", "is_day_off": False}]}
        paths = {
            "clinic_services": ("post", "/api/management/services/", service),
            "clinic_schedule": ("post", "/api/working-hours/bulk-upsert-week/", hours),
            "clinic_messages": ("patch", f"/api/appointment-message-settings/{message.pk}/",
                                {"template_text": "Hello {client_name}"}),
        }
        for selected in paths:
            self.api.force_authenticate(self.owner)
            self.member.refresh_from_db()
            result = self.api.post(f"/api/team/members/{self.member.pk}/individual-access/", {
                "expected_updated_at": self.member.updated_at.isoformat(),
                "cells": [{"resource": key, "action": action, "scope": "business" if key == selected else "none"}
                          for key in paths for action in ("view", "update")],
            }, format="json")
            self.assertEqual(result.status_code, 200, result.data)
            self.api.force_authenticate(self.first)
            for key, (method, path, payload) in paths.items():
                response = getattr(self.api, method)(path, payload, format="json")
                if key == selected:
                    self.assertIn(response.status_code, (200, 201), (key, response.data))
                else:
                    self.assertIn(response.status_code, (403, 404), (key, response.data))
            message_access = self.api.get(message_list)
            if selected == "clinic_messages":
                self.assertEqual(message_access.status_code, 200)
                self.assertTrue(message_access.data["can_edit"])
            else:
                self.assertEqual(message_access.status_code, 403)
            self.assertFalse(can(self.first, self.business, "settings", "update").allowed)
            self.assertFalse(can(self.second, self.business, selected, "update").allowed)
            self.assertIn(self.api.patch(f"/api/branches/{branch.pk}/", {"name": "Blocked"}, format="json").status_code, (403, 404))
        from apps.branches.models import Branch
        other_branch = Branch.objects.create(business=self.business, name="Restricted branch")
        self.api.force_authenticate(self.owner)
        self.member.refresh_from_db()
        response = self.api.post(f"/api/team/members/{self.member.pk}/individual-access/", {
            "expected_updated_at": self.member.updated_at.isoformat(),
            "cells": [{"resource": "clinic_schedule", "action": action, "scope": "business"}
                      for action in ("view", "update")],
        }, format="json")
        self.assertEqual(response.status_code, 200)
        self.api.force_authenticate(self.first)
        self.assertEqual(self.api.get(f"/api/branches/{branch.pk}/configuration/").status_code, 200)
        self.assertEqual(self.api.get(f"/api/branches/{other_branch.pk}/configuration/").status_code, 403)
        self.assertEqual(self.api.post("/api/working-hours/bulk-upsert-week/", hours, format="json").status_code, 403)
        self.member.crm_access["clinic_messages"] = {"view": "business", "update": "business"}
        self.member.save(update_fields=["crm_access"])
        message_access = self.api.get(message_list)
        self.assertEqual(message_access.status_code, 200)
        self.assertFalse(message_access.data["can_edit"])
        self.assertEqual(self.api.patch(paths["clinic_messages"][1], {"template_text": "Denied"}, format="json").status_code, 403)
        message.refresh_from_db()
        self.assertEqual(message.template_text, "Hello {client_name}")

    def test_clinic_settings_do_not_inherit_obsolete_role_or_common_settings(self):
        RolePermission.objects.create(business_role=self.shared, resource="settings", action="update", scope="business")
        self.member.crm_access = {"settings": {"update": "business"}}
        self.member.save(update_fields=["crm_access"])
        self.assertTrue(can(self.first, self.business, "settings", "update").allowed)
        self.assertFalse(can(self.first, self.business, "clinic_schedule", "update").allowed)
        self.assertFalse(can(self.first, self.business, "clinic_services", "update").allowed)
