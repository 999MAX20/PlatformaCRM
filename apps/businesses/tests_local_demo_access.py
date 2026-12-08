from types import SimpleNamespace
from unittest.mock import patch

from django.test import SimpleTestCase, override_settings

from apps.businesses.access import Actions, Resources, can, effective_permissions_for


class LocalDemoAccessTests(SimpleTestCase):
    def setUp(self):
        self.user = SimpleNamespace(id=8, is_authenticated=True, is_active=True,
                                    is_platform_user=False, role="staff", is_superuser=False)
        self.demo = SimpleNamespace(pk=20, slug="dental-demo-local", owner_id=1, business_type="dentistry")
        self.other = SimpleNamespace(pk=21, slug="other", owner_id=1, business_type="other")
        self.member = SimpleNamespace(role="specialist", business_role=None)

    @override_settings(DEV_FULL_ACCESS_BUSINESS="dental-demo-local")
    @patch("apps.businesses.access.user_can_access_business", return_value=True)
    def test_active_member_gets_matching_server_and_frontend_permissions(self, access):
        with patch("apps.businesses.access.get_membership", return_value=self.member):
            self.assertEqual(can(self.user, self.demo, Resources.TEAM, Actions.MANAGE).scope, "business")
            self.assertIn({"resource": "team", "action": "manage", "scope": "business"},
                          effective_permissions_for(self.user, self.demo))
            self.assertFalse(can(self.user, self.demo, Resources.TEAM, Actions.MANAGE,
                                 obj=SimpleNamespace(business_id=self.other.pk)).allowed)
            self.assertFalse(can(self.user, self.other, Resources.TEAM, Actions.MANAGE).allowed)

        with patch("apps.businesses.access.get_membership", return_value=None):
            self.assertFalse(can(self.user, self.demo, Resources.TEAM, Actions.MANAGE).allowed)

    @override_settings(DEV_FULL_ACCESS_BUSINESS="")
    @patch("apps.businesses.access.user_can_access_business", return_value=True)
    def test_disabled_flag_restores_existing_role(self, access):
        with patch("apps.businesses.access.get_membership", return_value=self.member):
            self.assertFalse(can(self.user, self.demo, Resources.TEAM, Actions.MANAGE).allowed)

    @override_settings(DEV_FULL_ACCESS_BUSINESS="dental-demo-local", DEV_FULL_ACCESS_MEMBER_ID=42)
    @patch("apps.businesses.access.user_can_access_business", return_value=True)
    def test_local_grant_can_be_limited_to_one_membership(self, access):
        with patch("apps.businesses.access.get_membership", return_value=SimpleNamespace(pk=41, role="specialist", business_role=None)):
            self.assertFalse(can(self.user, self.demo, Resources.TEAM, Actions.MANAGE).allowed)
        with patch("apps.businesses.access.get_membership", return_value=SimpleNamespace(pk=42, role="specialist", business_role=None)):
            self.assertTrue(can(self.user, self.demo, Resources.TEAM, Actions.MANAGE).allowed)
