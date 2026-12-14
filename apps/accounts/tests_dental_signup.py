from uuid import uuid4
from unittest.mock import patch

from django.core.cache import cache
from django.test import TestCase, override_settings
from rest_framework.test import APIClient

from apps.accounts.models import User
from apps.accounts.google_auth import GoogleSignupSerializer
from apps.businesses.models import Business, BusinessCapability, BusinessMember
from apps.medical.models import MedicalRoleAssignment


@override_settings(DENTAL_MEDICAL_RELEASE_ENABLED=True, AUTH_PRIVILEGED_MFA_REQUIRED=False)
class DentalSignupTests(TestCase):
    def setUp(self):
        cache.clear()
        self.client = APIClient()
        self.payload = {
            "email": f"dental-{uuid4().hex}@example.com", "password": "SyntheticDental82!",
            "business_name": f"Synthetic dental {uuid4().hex}", "business_type": "dentistry",
            "accepted_documents": ["terms", "privacy", "personal-data", "company-data"],
            "acceptance_method": "signup_submit",
        }

    def signup(self, **changes):
        return self.client.post("/api/auth/signup/owner/", {**self.payload, **changes}, format="json")

    def test_dental_signup_grants_director_full_access_without_second_assignment(self):
        foreign = User.objects.create_user(username="foreign", email="foreign@example.com")
        existing = Business.objects.create(owner=foreign, name="Existing", slug="existing", business_type="other")
        response = self.signup()
        self.assertEqual(response.status_code, 201, response.data)
        business = Business.objects.get(pk=response.data["business"]["id"])
        self.assertEqual((business.business_type, business.profile_key, business.profile_version), ("dentistry", "dentistry", 2))
        self.assertTrue(business.capabilities.get(module_key="medical_records").is_enabled)
        self.assertFalse(MedicalRoleAssignment.objects.filter(member__business=business).exists())
        self.client = APIClient()
        login = self.client.post("/api/auth/token/", {"email": self.payload["email"], "password": self.payload["password"]}, format="json")
        self.assertEqual(login.status_code, 200, login.data)
        self.client.credentials(HTTP_AUTHORIZATION="Bearer " + login.data["access"])
        me = self.client.get("/api/auth/me/")
        self.assertTrue(me.data["capabilities"][str(business.pk)]["modules"]["medical_records"])
        self.assertNotIn(str(existing.pk), me.data["capabilities"])
        self.assertTrue(me.data["capabilities"][str(business.pk)]["medical_workspace"]["director"])
        access = self.client.get("/api/medical/document-templates/workspace-access/", {"business_id": business.pk})
        self.assertEqual(access.status_code, 200, access.data)
        self.assertEqual(access.data["actions"], {"view": True, "create": True, "update": True, "approve": True})
        self.assertEqual(self.client.get("/api/medical/document-templates/workspace-access/",
                                         {"business_id": existing.pk}).status_code, 403)
        self.assertEqual(self.client.get(f"/api/businesses/{existing.pk}/").status_code, 404)
        existing.refresh_from_db()
        self.assertIsNone(existing.profile_key)
        self.assertFalse(existing.capabilities.exists())

    def test_default_is_dentistry_and_repeat_does_not_duplicate(self):
        del self.payload["business_type"]
        self.assertEqual(self.signup().status_code, 201)
        duplicate = self.signup()
        self.assertEqual(duplicate.status_code, 400)
        self.assertEqual(duplicate.data["errors"]["email"], ["User with this email already exists."])
        self.assertEqual(Business.objects.count(), 1)
        self.assertEqual(User.objects.filter(email=self.payload["email"]).count(), 1)
        self.assertEqual(Business.objects.get().profile_version, 2)

    def test_invalid_industries_and_profile_injection_do_not_create_accounts(self):
        for value in ["other", "beauty", "medical", "sauna", "education", "autoservice", "unknown", "", None]:
            with self.subTest(value=value):
                cache.clear()
                response = self.signup(business_type=value)
                self.assertEqual(response.status_code, 400, response.data)
        self.assertEqual(self.signup(profile={"key": "dentistry", "version": 2}).status_code, 400)
        self.assertFalse(User.objects.exists())
        self.assertFalse(Business.objects.exists())

    @override_settings(DENTAL_MEDICAL_RELEASE_ENABLED=False)
    def test_disabled_release_fails_before_creation_in_both_signup_paths(self):
        self.assertEqual(self.signup().status_code, 503)
        from apps.businesses.profiles import BusinessProfileInvalid
        with self.assertRaises(BusinessProfileInvalid):
            GoogleSignupSerializer(data=self.payload).is_valid(raise_exception=True)
        self.assertFalse(User.objects.exists())
        self.assertFalse(Business.objects.exists())

    def test_profile_failure_rolls_back_and_retry_creates_one_complete_account(self):
        with patch("apps.core.audit.write_actor_audit_log", side_effect=RuntimeError("synthetic audit failure")):
            self.assertEqual(self.signup().status_code, 500)
        self.assertFalse(User.objects.exists())
        self.assertFalse(Business.objects.exists())
        self.assertFalse(BusinessCapability.objects.exists())
        self.assertFalse(BusinessMember.objects.exists())
        response = self.signup()
        self.assertEqual(response.status_code, 201, response.data)
        self.assertEqual(Business.objects.count(), 1)
        self.assertTrue(BusinessCapability.objects.get(module_key="medical_records").is_enabled)

    def test_google_serializer_uses_same_industry_contract(self):
        for value in ["beauty", "other"]:
            serializer = GoogleSignupSerializer(data={**self.payload, "business_type": value})
            self.assertFalse(serializer.is_valid())
            self.assertIn("business_type", serializer.errors)
        serializer = GoogleSignupSerializer(data=self.payload)
        self.assertTrue(serializer.is_valid(), serializer.errors)
        self.assertEqual(serializer.validated_data["business_type"], "dentistry")
