from django.test import TestCase
from rest_framework.exceptions import NotFound, PermissionDenied, ValidationError
from rest_framework.test import APIClient

from apps.businesses.models import Business, BusinessMember
from . import tests_role_services as fixtures
from .role_reads import read_medical_role_history


class RemovedMedicalRoleReadTests(TestCase):
    setUpTestData = classmethod(fixtures.MedicalRoleServiceTests.setUpTestData.__func__)

    def history(self, **kwargs):
        return read_medical_role_history(**{"actor": self.owner, "business_id": self.business.pk,
            "member_id": self.member.pk, **kwargs})

    def test_no_duplicate_workspace_or_medical_members_routes(self):
        api = APIClient()
        for actor in (self.owner, self.employee):
            api.force_authenticate(actor)
            for section in ("workspace", "roles", "members", "member-context", "branches", "history"):
                with self.subTest(actor=actor.pk, section=section):
                    response = api.get(f"/api/medical/role-management/{section}/", {
                        "business_id": self.business.pk, "member_id": self.member.pk})
                    self.assertEqual(response.status_code, 404)

    def test_archived_history_restricted_to_current_director(self):
        self.assertEqual(self.history()["results"], [])
        with self.assertRaises(PermissionDenied):
            self.history(actor=self.employee)
        Business.objects.filter(pk=self.business.pk).update(owner=self.other)
        with self.assertRaises(PermissionDenied):
            self.history()
        self.assertEqual(self.history(actor=self.other)["results"], [])

    def test_history_tenant_limit_and_pagination_are_strict(self):
        other = Business.objects.create(owner=self.owner, name="Another clinic", slug="other-role-history")
        employee = BusinessMember.objects.create(user=self.other, business=other)
        for member_id in (employee.pk, employee.pk + 100):
            with self.assertRaises(NotFound):
                self.history(member_id=member_id)
        for limit in (0, 100, True):
            with self.assertRaises(ValidationError):
                self.history(limit=limit)
