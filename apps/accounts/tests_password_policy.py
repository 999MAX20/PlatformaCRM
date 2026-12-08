from django.contrib.auth.tokens import default_token_generator
from django.core.cache import cache
from django.test import TestCase, override_settings
from django.utils.encoding import force_bytes
from django.utils.http import urlsafe_base64_encode
from rest_framework.test import APIClient

from apps.accounts.models import User
from apps.businesses.models import Business


@override_settings(DENTAL_MEDICAL_RELEASE_ENABLED=True)
class PasswordPolicyTests(TestCase):
    def setUp(self):
        cache.clear()
        self.client = APIClient()
        self.user = User.objects.create_user(
            username="policy-owner", email="policy-owner@example.com", password="Original928!"
        )

    def tearDown(self):
        cache.clear()

    def signup(self, password, suffix):
        return self.client.post("/api/auth/signup/owner/", {
            "email": f"policy-{suffix}@example.com",
            "password": password,
            "business_name": "Synthetic policy business",
            "accepted_documents": ["terms", "privacy", "personal-data", "company-data"],
        }, format="json")

    def reset(self, password, token):
        return self.client.post("/api/auth/password-reset/confirm/", {
            "uid": urlsafe_base64_encode(force_bytes(self.user.pk)),
            "token": token,
            "password": password,
        }, format="json")

    def test_both_endpoints_reject_invalid_passwords_without_mutation(self):
        token = default_token_generator.make_token(self.user)
        old_hash = self.user.password
        for index, password in enumerate((
            "Abcdef1", "OnlyLetters", "92764183", "!@#$%^&*",
            "Abcdef1 ", " Abcdef12", "Abcd ef12", "Abcd\tef12", "Abcd\nef12",
            "Abcd\u00a0ef12", "Abcd\u0085ef12", "Abcd\u001cef12", "Abcd\ufeffef12",
            "A1😀😀😀😀", "password123",
        )):
            with self.subTest(password=password):
                cache.clear()
                response = self.signup(password, index)
                self.assertEqual(response.status_code, 400, response.data)
                self.assertIn("password", response.data["errors"])
                self.assertFalse(User.objects.filter(email=f"policy-{index}@example.com").exists())
                self.assertFalse(Business.objects.exists())
                response = self.reset(password, token)
                self.assertEqual(response.status_code, 400, response.data)
                self.assertIn("password", response.data["errors"])
                self.user.refresh_from_db()
                self.assertEqual(self.user.password, old_hash)
                self.assertTrue(default_token_generator.check_token(self.user, token))

    def test_both_endpoints_accept_valid_passwords_and_reset_token_is_single_use(self):
        for index, password in enumerate(("Qm7vR2zx", "qmvtrz8x", "Құпиясөз7", "Әріптер٢", "A7😀😀😀😀😀😀")):
            with self.subTest(password=password):
                cache.clear()
                response = self.signup(password, f"valid-{index}")
                self.assertEqual(response.status_code, 201, response.data)
                created = User.objects.get(email=f"policy-valid-{index}@example.com")
                self.assertTrue(created.check_password(password))
                self.user.refresh_from_db()
                token = default_token_generator.make_token(self.user)
                response = self.reset(password, token)
                self.assertEqual(response.status_code, 200, response.data)
                self.user.refresh_from_db()
                self.assertTrue(self.user.check_password(password))
                self.assertEqual(self.reset(password, token).status_code, 400)
                login = self.client.post("/api/auth/token/", {
                    "email": self.user.email, "password": password,
                }, format="json")
                self.assertEqual(login.status_code, 200, login.data)
