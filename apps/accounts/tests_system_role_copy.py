from django.test import TestCase

from apps.accounts.models import User
from apps.accounts.serializers import CurrentUserSerializer
from apps.businesses.models import Business, BusinessMember, BusinessRole


class SystemRoleCopyTests(TestCase):
    def test_membership_reports_the_employee_position_without_inheriting_a_preset_name(self):
        owner = User.objects.create_user(username="clinic-director", email="clinic-director@dental.example")
        employee = User.objects.create_user(username="clinic-assistant", email="clinic-assistant@dental.example")
        clinic = Business.objects.create(owner=owner, name="Clinic", slug="position-label", business_type="dentistry")
        role = BusinessRole.objects.create(business=clinic, is_system=True, preset_key="manager", name="Менеджер")
        member = BusinessMember.objects.create(business=clinic, user=employee, role="manager",
            business_role=role, staff_position="assistant")
        for custom in (False, True):
            with self.subTest(custom=custom):
                if custom:
                    role.is_system = False
                    role.name = "Our owner"
                    role.save(update_fields=["name", "is_system"])
                self.assertEqual(CurrentUserSerializer().get_memberships(employee), [
                    {"business": clinic.pk, "role": "employee", "staff_position": "assistant", "is_active": True},
                ])
        BusinessMember.objects.filter(pk=member.pk).update(staff_position="", business_role=None)
        self.assertEqual(CurrentUserSerializer().get_memberships(employee), [
            {"business": clinic.pk, "role": "employee", "staff_position": "", "is_active": True},
        ])
        self.assertEqual(CurrentUserSerializer().get_memberships(owner), [
            {"business": clinic.pk, "role": "owner", "is_active": True},
        ])
