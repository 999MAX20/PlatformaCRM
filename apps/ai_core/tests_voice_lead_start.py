from unittest.mock import patch

from django.test import TestCase, override_settings

from apps.accounts.models import User
from apps.activities.models import ActivityEvent
from apps.activities.taxonomy import ActivityEvents
from apps.ai_core import tests as foundation
from apps.ai_core.conversation_access import create_voice_conversation
from apps.ai_core.conversation_actions import confirm_turn
from apps.businesses.models import BusinessMember
from apps.clients.models import Client
from apps.leads.models import Lead


@override_settings(AI_PROVIDER="mock", AI_ENABLED=True, VOICE_INPUT_ENABLED=True, AI_QUEUE_LIVE_REQUESTS=False)
class VoiceLeadStartTests(TestCase):
    def setUp(self):
        foundation.AICoreFoundationTests.setUp(self)
        self.select_actor(self.owner)
        patient = Client.objects.create(business=self.business, full_name="Synthetic client")
        self.lead = Lead.objects.create(business=self.business, client=patient, message="Customer message stays in CRM")

    def select_actor(self, actor):
        self.api.force_authenticate(actor)
        self.thread = create_voice_conversation(business=self.business, user=actor)

    def ask(self, key, message="Возьми этот лид в работу", selected=None, expected_status=200):
        payload = {"message": message, "idempotency_key": key, "origin": "voice", "execution": "direct"}
        if selected:
            payload["current_entity"] = {"entity": "leads", "id": selected.pk}
        with patch("apps.ai_core.conversation_preparation.route_turn") as route:
            response = self.api.post(f"/api/ai/conversations/{self.thread.pk}/turns/", payload, format="json")
            route.assert_not_called()
        self.assertEqual(response.status_code, expected_status, response.data)
        return response.data

    def test_confirm_selected_lead_once_without_provider_or_customer_message(self):
        self.assertEqual(self.ask("missing")["status"], "clarifying")
        turn = self.ask("selected", selected=self.lead)
        self.assertEqual(turn["status"], "awaiting_confirmation", turn)
        self.lead.refresh_from_db()
        self.assertEqual(self.lead.status, "new")
        action, = turn["actions"]
        self.assertEqual(action["input_json"]["before"], {"status": "new"})
        arguments = {"conversation_id": self.thread.pk, "turn_id": turn["id"], "user": self.owner,
                     "expected_revision": turn["sequence"], "actions": [{"id": action["id"], "fingerprint": action["fingerprint"]}]}
        self.assertEqual(confirm_turn(**arguments)[0].status, "completed")
        self.assertEqual(confirm_turn(**arguments)[0].status, "completed")
        self.lead.refresh_from_db()
        self.assertEqual(self.lead.status, "in_progress")
        self.assertEqual(ActivityEvent.objects.filter(business=self.business, entity_type="Lead", entity_id=str(self.lead.pk),
            event_type=ActivityEvents.LEAD_TAKEN_IN_WORK).count(), 1)
        history = self.api.get(f"/api/ai/conversations/{self.thread.pk}/").data
        self.assertNotIn(self.lead.message, str(history))

    def test_foreign_record_closed_status_and_missing_update_right_leave_leads_unchanged(self):
        foreign_client = Client.objects.create(business=self.other_business, full_name="Other clinic")
        foreign = Lead.objects.create(business=self.other_business, client=foreign_client)
        self.ask("foreign", message="Start working on this lead", selected=foreign, expected_status=403)
        self.lead.status = "lost"
        self.lead.save(update_fields=["status"])
        self.assertEqual(self.ask("lost", selected=self.lead)["actions"], [])
        self.lead.status = "new"
        self.lead.save(update_fields=["status"])
        limited = User.objects.create_user(username="lead-read-only", email="lead-read-only@example.test", role="staff")
        BusinessMember.objects.create(business=self.business, user=limited, role="operator", crm_access={
            "ai_assistant": {"suggest": "business"}, "leads": {"view": "business", "update": "none"},
        })
        self.select_actor(limited)
        denied = self.ask("reader", message="Осы өтінімді жұмысқа алыңыз", selected=self.lead)
        self.assertEqual((denied["error_code"], denied["actions"]), ("access_changed", []))
        self.lead.refresh_from_db()
        foreign.refresh_from_db()
        self.assertEqual((self.lead.status, foreign.status), ("new", "new"))
