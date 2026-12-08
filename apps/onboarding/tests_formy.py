from django.contrib.auth import get_user_model
from django.test import TestCase
from django.utils import timezone
from rest_framework.test import APIClient

from apps.businesses.models import Business, BusinessMember
from apps.onboarding.formy_progress import queue_formy_welcome
from apps.onboarding.models import FormyProgress
from apps.clients.models import Client
from apps.scheduling.models import Appointment
from apps.services.models import Service
from datetime import timedelta


class FormyProgressTests(TestCase):
    def setUp(self):
        users = get_user_model()
        self.owner = users.objects.create_user(username="formy-owner", email="formy-owner@example.test")
        self.staff = users.objects.create_user(username="formy-staff", email="formy-staff@example.test")
        self.clinic = Business.objects.create(owner=self.owner, name="Clinic", slug="formy", business_type="dentistry")
        self.other = Business.objects.create(owner=self.owner, name="Other", slug="other-formy")
        self.member = BusinessMember.objects.create(business=self.clinic, user=self.staff, role="specialist")
        self.api = APIClient()
        self.api.force_authenticate(self.staff)
        self.path = f"/api/onboarding/formy-progress/?business={self.clinic.id}"

    def test_new_invitee_progress_is_idempotent_and_private(self):
        queue_formy_welcome(self.clinic, self.staff)
        self.assertTrue(self.api.get(self.path).data["welcome_pending"])
        for _ in range(2):
            result = self.api.patch(self.path, {"step": "booking", "dismiss_welcome": True, "lesson": "calendar"}, format="json")
            self.assertEqual(result.status_code, 200)
        queue_formy_welcome(self.clinic, self.staff)
        self.assertEqual(self.api.get(self.path).data,
                         {"version": 1, "welcome_pending": False, "step": "booking", "lessons": ["calendar"], "medical_role": None})
        self.api.force_authenticate(self.owner)
        self.assertEqual(self.api.get(self.path).data["step"], "")
        self.assertEqual(FormyProgress.objects.count(), 1)

    def test_invalid_changes_foreign_and_revoked_membership_are_rejected(self):
        self.assertEqual(self.api.get(f"/api/onboarding/formy-progress/?business={self.other.id}").status_code, 403)
        self.assertEqual(self.api.patch(self.path, {"lesson": "unregistered"}, format="json").status_code, 400)
        self.member.is_active = False
        self.member.save(update_fields=["is_active"])
        self.assertEqual(self.api.patch(self.path, {"step": "overview"}, format="json").status_code, 403)
        self.assertFalse(FormyProgress.objects.exists())

    def test_setup_observations_are_owner_only_and_business_scoped(self):
        self.assertIsNone(self.api.get(self.path + "&checks=1").data["observed"])
        self.api.force_authenticate(self.owner)
        start = timezone.now() + timedelta(days=1)
        for business, expected in [(self.other, False), (self.clinic, True)]:
            client = Client.objects.create(business=business, full_name="Synthetic client")
            service = Service.objects.create(business=business, name="Synthetic service")
            Appointment.objects.create(business=business, client=client, service=service, start_at=start, end_at=start + timedelta(minutes=30))
            self.assertEqual(self.api.get(self.path + "&checks=1").data["observed"]["booking"], expected)
