from datetime import timedelta
from unittest.mock import patch

from django.test import TestCase
from django.utils import timezone
from rest_framework.test import APIClient, APIRequestFactory, force_authenticate

from apps.accounts.models import User
from apps.businesses.invitation_errors import PendingInvitationExists
from apps.businesses.invitations import issue_invitation
from apps.businesses.models import Business, BusinessInvitation, BusinessMember
from apps.businesses.serializers import BusinessInvitationSerializer
from apps.core.models import AuditLog


class InvitationGuidanceTests(TestCase):
    def setUp(self):
        self.owner = User.objects.create_user(username="hint-owner", email="hint-owner@example.invalid")
        self.business = Business.objects.create(owner=self.owner, name="Hint business", slug="hint-business")
        self.api = APIClient()
        self.api.force_authenticate(self.owner)
        self.payload = {"business": self.business.pk, "email": "invited@example.invalid",
                        "full_name": "Invited person", "role": "operator", "delivery_channel": "manual"}
        self.url = "/api/team/invitations/"

    def invitation(self, **extra):
        return BusinessInvitation.objects.create(business=self.business, email=self.payload["email"],
            invited_by=self.owner, role="operator", expires_at=timezone.now() + timedelta(hours=24), **extra)

    def test_repeated_case_insensitive_refusal_has_reason_and_no_side_effects(self):
        invitation = self.invitation()
        before = BusinessInvitation.objects.values().get(pk=invitation.pk)
        audits = AuditLog.objects.count()
        with patch("apps.businesses.invitations.queue_delivery") as delivery:
            for _ in range(2):
                response = self.api.post(self.url, {**self.payload, "email": "INVITED@example.invalid"}, format="json")
                self.assertEqual(response.status_code, 400)
                self.assertEqual(response.data["code"], "pending_invitation_exists")
                self.assertNotIn(str(invitation.token), str(response.data))
            delivery.assert_not_called()
        self.assertEqual(BusinessInvitation.objects.count(), 1)
        self.assertEqual(BusinessInvitation.objects.values().get(pk=invitation.pk), before)
        self.assertEqual(AuditLog.objects.count(), audits)

    def test_expired_or_revoked_invitation_does_not_claim_active_duplicate(self):
        for state in ("expired", "revoked"):
            with self.subTest(state=state):
                BusinessInvitation.objects.all().delete()
                old = self.invitation()
                if state == "expired":
                    old.expires_at = timezone.now() - timedelta(seconds=1)
                else:
                    old.revoked_at = timezone.now()
                old.save()
                response = self.api.post(self.url, self.payload, format="json")
                self.assertEqual(response.status_code, 201, response.data)
                self.assertEqual(BusinessInvitation.objects.count(), 2)

    def test_other_business_duplicate_does_not_block_own_invitation(self):
        self.invitation()
        other = Business.objects.create(owner=self.owner, name="Other", slug="hint-other")
        response = self.api.post(self.url, {**self.payload, "business": other.pk}, format="json")
        self.assertEqual(response.status_code, 201, response.data)

    def test_denied_role_and_foreign_tenant_do_not_receive_duplicate_reason(self):
        invitation = self.invitation()
        denied = User.objects.create_user(username="hint-denied", email="hint-denied@example.invalid")
        BusinessMember.objects.create(user=denied, business=self.business, role="specialist")
        foreign = User.objects.create_user(username="hint-foreign", email="hint-foreign@example.invalid")
        for actor in (denied, foreign):
            with self.subTest(actor=actor.pk):
                self.api.force_authenticate(actor)
                response = self.api.post(self.url, self.payload, format="json")
                self.assertEqual(response.status_code, 403, response.data)
                self.assertEqual(response.data["code"], "permission_denied")
                self.assertNotIn(str(invitation.token), str(response.data))
        self.assertEqual(BusinessInvitation.objects.count(), 1)

    def test_member_error_is_not_mislabelled_as_pending_invitation(self):
        invited = User.objects.create_user(username="hint-member", email=self.payload["email"])
        BusinessMember.objects.create(user=invited, business=self.business, role="operator")
        response = self.api.post(self.url, self.payload, format="json")
        self.assertEqual(response.status_code, 400)
        self.assertEqual(response.data["code"], "validation_error")
        self.assertFalse(BusinessInvitation.objects.exists())

    def test_duplicate_created_after_initial_validation_is_rechecked_under_lock(self):
        request = APIRequestFactory().post(self.url, self.payload, format="json")
        force_authenticate(request, self.owner)
        request.user = self.owner
        serializer = BusinessInvitationSerializer(data=self.payload, context={"request": request})
        self.assertTrue(serializer.is_valid(), serializer.errors)
        self.invitation()
        with self.assertRaises(PendingInvitationExists):
            issue_invitation(request, serializer)
        self.assertEqual(BusinessInvitation.objects.count(), 1)
