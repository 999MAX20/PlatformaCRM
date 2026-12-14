from types import SimpleNamespace

from django.test import TestCase, override_settings

from apps.accounts.models import User
from apps.businesses.access import Actions, Resources, can, effective_permissions_for
from apps.businesses.models import Business, BusinessMember


@override_settings(DEV_FULL_ACCESS_BUSINESS="dental-demo-local", DEV_FULL_ACCESS_MEMBER_ID=0)
class LocalDemoAccessTests(TestCase):
    def setUp(self):
        owner = User.objects.create_user(username="demo-owner", email="demo-owner@dental.example")
        self.user = User.objects.create_user(username="demo-employee", email="demo-employee@dental.example", role="staff")
        self.demo = Business.objects.create(owner=owner, slug="dental-demo-local", name="Example", business_type="dentistry")
        self.other = Business.objects.create(owner=owner, slug="other", name="Other", business_type="other")
        self.member = BusinessMember.objects.create(business=self.demo, user=self.user, staff_position="doctor")
        BusinessMember.objects.create(business=self.other, user=self.user)

    def test_active_member_gets_matching_server_and_frontend_permissions(self):
        self.assertEqual(can(self.user, self.demo, Resources.TEAM, Actions.MANAGE).scope, "business")
        permissions = effective_permissions_for(self.user, self.demo)
        self.assertIn({"resource": "team", "action": "manage", "scope": "business"}, permissions)
        self.assertFalse(any(item["resource"].startswith("medical_") for item in permissions))
        self.assertFalse(can(self.user, self.demo, "medical_records", "view").allowed)
        self.assertFalse(can(self.user, self.demo, Resources.TEAM, Actions.MANAGE,
                             obj=SimpleNamespace(business_id=self.other.pk)).allowed)
        self.assertFalse(can(self.user, self.other, Resources.TEAM, Actions.MANAGE).allowed)
        BusinessMember.objects.filter(pk=self.member.pk).update(is_active=False)
        self.assertFalse(can(self.user, self.demo, Resources.TEAM, Actions.MANAGE).allowed)

    @override_settings(DEV_FULL_ACCESS_BUSINESS="")
    def test_disabled_flag_restores_existing_role(self):
        self.assertFalse(can(self.user, self.demo, Resources.TEAM, Actions.MANAGE).allowed)

    def test_local_grant_can_be_limited_to_one_membership(self):
        with self.settings(DEV_FULL_ACCESS_MEMBER_ID=self.member.pk + 1):
            self.assertFalse(can(self.user, self.demo, Resources.TEAM, Actions.MANAGE).allowed)
        with self.settings(DEV_FULL_ACCESS_MEMBER_ID=self.member.pk):
            self.assertTrue(can(self.user, self.demo, Resources.TEAM, Actions.MANAGE).allowed)
