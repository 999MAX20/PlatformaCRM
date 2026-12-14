from django.test import TestCase
from rest_framework.test import APIClient

from . import tests_role_services as fixtures
from .models import MedicalRoleAssignment, MedicalRoleRevision


class RemovedMedicalRoleAPITests(TestCase):
    setUpTestData = classmethod(fixtures.MedicalRoleServiceTests.setUpTestData.__func__)

    def test_no_secondary_write_path_even_for_the_director(self):
        api = APIClient()
        body = {"business_id": self.business.pk, "member_id": self.member.pk, "kind": "doctor",
                "permissions": self.rules, "role_id": self.crm_role.pk}
        for actor in (self.owner, self.employee):
            api.force_authenticate(actor)
            for action in ("roles", "assign", "revoke"):
                with self.subTest(actor=actor.pk, action=action):
                    response = api.post(f"/api/medical/role-management/{action}/", body, format="json")
                    self.assertEqual(response.status_code, 404)
        self.assertFalse(MedicalRoleAssignment.objects.exists())
        self.assertFalse(MedicalRoleRevision.objects.exists())
        self.member.refresh_from_db()
        self.assertEqual(self.member.crm_access, {})
