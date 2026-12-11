from django.test import TestCase

from apps.accounts.models import User
from apps.activities.models import ActivityEvent
from apps.bots import tests as bot_tests
from apps.businesses.models import BusinessMember, Team, TeamMember


class InboxAssignmentCandidatesTests(TestCase):
    def setUp(self):
        bot_tests.InboxBackendTests.setUp(self)
        self.url = f"/api/inbox/conversations/{self.conversation.pk}/assign/"
        self.manager_member = self.business.members.get(user=self.manager)
        self.manager_member.crm_access = {"conversations": {"assign": "business", "view": "own", "update": "own"}}
        self.manager_member.save(update_fields=["crm_access"])

    def receiver(self, name, *, access=True, **fields):
        user = User.objects.create_user(username=name, email=f"{name}@example.test", full_name=name)
        return self.business.members.create(user=user, role=BusinessMember.Roles.OPERATOR,
            crm_access={"conversations": {"assign": "business"}} if access else {}, **fields)

    def candidates(self):
        response = self.api.get(self.url)
        self.assertEqual(response.status_code, 200, response.data)
        return response.data

    def test_lists_minimal_eligible_receivers_and_rechecks_access_on_save(self):
        self.api.force_authenticate(self.owner)
        self.receiver("unqualified", access=False)
        self.receiver("inactive", is_active=False)
        self.receiver("unavailable", availability_status=BusinessMember.AvailabilityStatuses.UNAVAILABLE)
        rows = self.candidates()
        self.assertEqual({row["id"] for row in rows}, {self.owner.pk, self.manager.pk})
        self.assertTrue(all(set(row) == {"id", "name"} for row in rows))
        self.manager_member.crm_access = {}
        self.manager_member.save(update_fields=["crm_access"])
        denied = self.api.post(self.url, {"user_id": self.manager.pk}, format="json")
        self.assertEqual(denied.status_code, 400, denied.data)
        self.conversation.refresh_from_db()
        self.assertNotEqual(self.conversation.assigned_to_id, self.manager.pk)

    def test_only_lists_receivers_allowed_by_personal_and_team_access(self):
        teammate = self.receiver("teammate")
        self.receiver("outside-team")
        team = Team.objects.create(business=self.business, name="Intake")
        TeamMember.objects.create(team=team, member=self.manager_member)
        TeamMember.objects.create(team=team, member=teammate)
        self.conversation.assigned_to = self.manager
        self.conversation.save(update_fields=["assigned_to"])
        self.api.force_authenticate(self.manager)
        self.assertEqual([row["id"] for row in self.candidates()], [self.manager.pk])

        self.manager_member.crm_access["conversations"] = {"assign": "business", "view": "team", "update": "team"}
        self.manager_member.save(update_fields=["crm_access"])
        self.assertEqual({row["id"] for row in self.candidates()}, {self.manager.pk, teammate.user_id})

        self.manager_member.crm_access["conversations"].pop("update")
        self.manager_member.save(update_fields=["crm_access"])
        self.assertEqual(self.api.get(self.url).status_code, 403)
        self.api.force_authenticate(self.other_owner)
        self.assertEqual(self.api.get(self.url).status_code, 404)

    def test_selected_employee_can_be_assigned_without_duplicate_history(self):
        self.api.force_authenticate(self.owner)
        for _ in range(2):
            result = self.api.post(self.url, {"user_id": self.manager.pk}, format="json")
            self.assertEqual(result.status_code, 200, result.data)
            self.assertEqual(result.data["assigned_to"], self.manager.pk)
        self.assertEqual(ActivityEvent.objects.filter(business=self.business, event_type="conversation_assigned",
            metadata__conversation_id=self.conversation.pk, metadata__to_user_id=self.manager.pk).count(), 1)
