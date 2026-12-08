import hashlib
import hmac
import json
from unittest.mock import patch

from django.test import TestCase, TransactionTestCase, override_settings, skipUnlessDBFeature
from django.utils import timezone
from rest_framework.test import APIClient

from apps.accounts.models import User
from apps.bots.models import Bot, BotChannel, BotConversation, BotMessage
from apps.branches.models import Branch, BranchAccess
from apps.businesses.models import Business, BusinessMember
from apps.clients.models import Client
from apps.integrations.models import BusinessEvent, WhatsAppBookContact, WhatsAppCoexistenceEvent, WhatsAppCoexistenceSync
from apps.integrations.whatsapp.coexistence_events import process_event
from apps.integrations.whatsapp.embedded_signup import load_embedded_signup_state
from apps.integrations.ycloud import events
from apps.integrations.ycloud.models import YCloudConnection, YCloudEvent
from apps.notifications.models import Notification
from apps.outreach.models import OutreachConsent, OutreachRecipient


@override_settings(WHATSAPP_ENABLED=False, WHATSAPP_APP_SECRET="test-meta-secret", YCLOUD_ENABLED=True,
                   YCLOUD_API_KEY="fixture-key", YCLOUD_WEBHOOK_SECRET="test-yc-secret")
class WhatsAppContactBookTests(TestCase):
    def setUp(self):
        self.owner = User.objects.create_user(username="book-owner", email="book-owner@example.test")
        self.business = Business.objects.create(owner=self.owner, name="Clinic", slug="test-clinic")
        self.api = APIClient()
        self.api.force_authenticate(self.owner)
        self.webhook = APIClient()
        self.now = timezone.now()
        self.timestamp = int(self.now.timestamp()) - 60

    def channel(self, mode, *, business=None, revision="rev", status="active"):
        return BotChannel.objects.create(bot=Bot.objects.create(business=business or self.business, name=mode),
            channel="whatsapp", status=status, external_id="meta-phone" if mode == "meta_cloud" and status == "active" else "",
            config_json={"provider_mode": mode, "phone_number_id": "meta-phone", "business_account_id": "meta-waba",
                         "display_phone_number": "+77010000000", "onboarding_mode": "coexistence", "setup_revision": revision}
            if status == "active" else {})

    def meta_payload(self, phone, *, action="add", offset=0, name="Imported"):
        return {"entry": [{"id": "meta-waba", "changes": [{"field": "smb_app_state_sync", "value": {
            "metadata": {"phone_number_id": "meta-phone"},
            "state_sync": [{"type": "contact", "action": action, "metadata": {"timestamp": str(self.timestamp + offset)},
                            "contact": {"phone_number": phone, "full_name": name, "user_id": "unused-id"}}],
        }}]}]}

    def meta_post(self, payload):
        body = json.dumps(payload).encode()
        digest = hmac.new(b"test-meta-secret", body, hashlib.sha256).hexdigest()
        return self.webhook.generic("POST", "/api/integrations/whatsapp/webhook/", body,
            content_type="application/json", HTTP_X_HUB_SIGNATURE_256=f"sha256={digest}")

    def ycloud_post(self, event_id, phone, *, action="add", offset=0, name="Partner name", timestamp=None, signed=True):
        body = json.dumps({"id": event_id, "type": "whatsapp.smb.app.state.sync",
            "createTime": self.now.isoformat(), "whatsappSmbAppStateSync": {"wabaId": "yc-waba",
                "phoneNumber": "77010000001", "stateSync": [{"action": action,
                    "timestamp": (self.timestamp + offset) * 1000 if timestamp is None else timestamp,
                    "contact": {"phoneNumber": phone, "fullName": name, "userId": "unneeded-id"}}]}}).encode()
        sent_at = str(int(self.now.timestamp()))
        digest = hmac.new(b"test-yc-secret", sent_at.encode() + b"." + body, hashlib.sha256).hexdigest()
        return self.webhook.generic("POST", "/api/integrations/ycloud/webhook/", body, content_type="application/json",
            HTTP_YCLOUD_SIGNATURE=f"t={sent_at},s={digest}" if signed else "")

    def book(self, business=None, **query):
        business = business or self.business
        return self.api.post(f"/api/outreach/campaigns/workspace-whatsapp-contacts/?business={business.pk}",
                             query, format="json")

    def test_meta_contact_batch_needs_confirmation_and_replay_keeps_one_contact(self):
        channel = self.channel("meta_cloud")
        sync = WhatsAppCoexistenceSync.objects.create(channel=channel, setup_revision="rev",
            phone_number_id="meta-phone", waba_id="meta-waba")
        payload = self.meta_payload("+7 (701) 222-11-44")
        self.assertLess(self.meta_post(payload).status_code, 300)
        self.assertFalse(WhatsAppCoexistenceEvent.objects.exists())
        sync.contacts_confirmed = True
        sync.save(update_fields=["contacts_confirmed"])
        self.assertLess(self.meta_post(payload).status_code, 300)
        self.assertLess(self.meta_post(payload).status_code, 300)
        event = WhatsAppCoexistenceEvent.objects.get()
        process_event(event.pk)
        process_event(event.pk)
        self.meta_post(self.meta_payload("87012221144", name="Updated", offset=1))
        process_event(WhatsAppCoexistenceEvent.objects.latest("pk").pk)
        self.assertEqual(WhatsAppBookContact.objects.get().name, "Updated")
        event.refresh_from_db()
        self.assertEqual(event.payload, {})
        response = self.book(q="Updated")
        self.assertEqual(response.status_code, 200, response.data)
        self.assertEqual(response["Cache-Control"], "private, no-store")
        self.assertEqual([(r["name"], r["whatsapp_tail"]) for r in response.data["contacts"]], [("Updated", "1144")])
        self.assert_no_side_effects()

    def test_ycloud_scopes_signed_replays_and_out_of_order_removal(self):
        channel = self.channel("ycloud")
        connection = YCloudConnection.objects.create(channel=channel, initiated_by=self.owner, setup_revision="rev",
            onboarding_type="WHATSAPP_BUSINESS_APP", expires_at=self.now, status="connected",
            phone_id="yc-phone", waba_id="yc-waba", phone_number="+77010000001")
        self.assertEqual(self.ycloud_post("disabled", "+77012221144").status_code, 204)
        self.assertFalse(YCloudEvent.objects.exists())
        connection.contacts_confirmed = True
        connection.save(update_fields=["contacts_confirmed"])
        self.assertEqual(self.ycloud_post("unsigned", "77012221144", signed=False).status_code, 403)
        for event_id, number in [("first", "77012221144"), ("first", "77012221144"), ("equivalent", "87012221144")]:
            self.assertEqual(self.ycloud_post(event_id, number).status_code, 204)
            events.process(YCloudEvent.objects.get(external_id=event_id).pk)
        self.assertEqual(YCloudEvent.objects.count(), 2)
        self.assertEqual(WhatsAppBookContact.objects.count(), 1)
        self.ycloud_post("remove", "77012221144", action="remove", timestamp=0)
        events.process(YCloudEvent.objects.get(external_id="remove").pk)
        self.ycloud_post("delayed-add", "77012221144", offset=3)
        events.process(YCloudEvent.objects.get(external_id="delayed-add").pk)
        self.assertEqual(self.book().data["contacts"], [])
        self.assertEqual(WhatsAppBookContact.objects.get().name, "")
        self.ycloud_post("old-revision", "77012221155")
        channel.config_json["setup_revision"] = "next"
        channel.save(update_fields=["config_json"])
        connection.setup_revision = "next"
        connection.save(update_fields=["setup_revision"])
        events.process(YCloudEvent.objects.get(external_id="old-revision").pk)
        self.assertEqual(WhatsAppBookContact.objects.count(), 1)
        self.assert_no_side_effects()

    def test_book_deduplicates_channels_and_preserves_ambiguous_patient_identity(self):
        first = self.channel("meta_cloud")
        second = self.channel("ycloud")
        different_owner = User.objects.create_user(username="other-book", email="other-book@example.test")
        different_clinic = Business.objects.create(owner=different_owner, name="Other", slug="other")
        other = self.channel("ycloud", business=different_clinic)
        WhatsAppBookContact.objects.create(channel=first, setup_revision="rev", phone="77012221144", name="Old", source_time_ms=1)
        WhatsAppBookContact.objects.create(channel=second, setup_revision="rev", phone="77012221144", name="Latest", source_time_ms=2)
        WhatsAppBookContact.objects.create(channel=other, setup_revision="rev", phone="77013333333", name="Private")
        patient = Client.objects.create(business=self.business, full_name="CRM name", phone="8 (701) 222 11 44")
        response = self.book()
        self.assertEqual([(r["name"], r["client_id"], r["client_name"]) for r in response.data["contacts"]],
                         [("Latest", patient.pk, "CRM name")])
        Client.objects.create(business=self.business, full_name="Shared number", whatsapp_id="+77012221144")
        self.assertEqual([(r["match_count"], r["client_id"]) for r in self.book().data["contacts"]], [(2, None)])
        self.assertEqual(self.book(different_clinic).status_code, 400)
        admin = User.objects.create_user(username="limited", email="limited@example.test")
        member = BusinessMember.objects.create(business=self.business, user=admin, role=BusinessMember.Roles.ADMIN)
        Branch.objects.create(business=self.business, name="Other branch")
        BranchAccess.objects.create(member=member, all_branches=False)
        self.api.force_authenticate(admin)
        self.assertEqual(self.book().status_code, 403)
        self.assertEqual(patient.full_name, "CRM name")

    def test_opaque_whatsapp_identity_does_not_match_a_phone(self):
        channel = self.channel("ycloud")
        for number in ("77012221144", "77012221155"):
            WhatsAppBookContact.objects.create(channel=channel, setup_revision="rev", phone=number)
        patient = Client.objects.create(business=self.business, full_name="CRM name", phone="+77012221144",
                                        whatsapp_id="US.77012221155")
        rows = {row["whatsapp_tail"]: row for row in self.book().data["contacts"]}
        self.assertEqual(rows["1144"]["client_id"], patient.pk)
        self.assertIsNone(rows["1155"]["client_id"])

    def test_confirmation_is_bound_to_meta_state_and_ycloud_onboarding(self):
        channel = self.channel("meta_cloud", status="draft")
        url = "/api/business-connectors/whatsapp-embedded-signup/start/"
        options = {"business": self.business.pk, "bot_channel": channel.pk,
                   "onboarding_mode": "coexistence", "expected_phone": "+77010000000"}
        response = self.api.post(url, options, format="json")
        self.assertEqual(response.status_code, 200, response.data)
        self.assertFalse(load_embedded_signup_state(response.data["state"])["contacts_confirmed"])
        response = self.api.post(url, {**options, "contacts_confirmed": True}, format="json")
        self.assertTrue(load_embedded_signup_state(response.data["state"])["contacts_confirmed"])
        ycloud = self.channel("ycloud", status="draft")
        with patch("apps.integrations.ycloud.client.create_link", return_value={
            "onboardingUrl": "https://connect.ycloud.com/open/whatsapp/onboard?token=fixture",
            "expiresAt": (self.now + timezone.timedelta(minutes=10)).isoformat(),
        }):
            result = self.api.post(f"/api/integrations/ycloud/channels/{ycloud.pk}/", {
                "onboarding_type": "WHATSAPP_BUSINESS_APP", "expected_phone_number": "+77010000001",
                "contacts_confirmed": True,
            }, format="json")
        self.assertEqual(result.status_code, 200, result.data)
        self.assertTrue(YCloudConnection.objects.get(channel=ycloud).contacts_confirmed)

    def assert_no_side_effects(self):
        for model in (Client, OutreachConsent, OutreachRecipient, Notification, BusinessEvent, BotConversation, BotMessage):
            self.assertFalse(model.objects.exists(), model.__name__)


class ContactBookConcurrencyTests(TransactionTestCase):
    setUp = WhatsAppContactBookTests.setUp
    channel = WhatsAppContactBookTests.channel
    meta_payload = WhatsAppContactBookTests.meta_payload

    @skipUnlessDBFeature("has_select_for_update")
    def test_two_distinct_batches_for_one_number_write_one_latest_contact(self):
        from concurrent.futures import ThreadPoolExecutor
        from threading import Barrier
        from django.db import connections
        from apps.integrations.whatsapp.contact_book import normalize_changes

        channel = self.channel("meta_cloud")
        sync = WhatsAppCoexistenceSync.objects.create(channel=channel, setup_revision="rev",
            phone_number_id="meta-phone", waba_id="meta-waba", contacts_confirmed=True)
        ids = []
        for offset, name in enumerate(("Old", "Latest")):
            batch = self.meta_payload("77012221144", name=name, offset=offset)["entry"][0]["changes"][0]["value"]
            event = WhatsAppCoexistenceEvent.objects.create(sync=sync, digest=str(offset), field="smb_app_state_sync",
                payload={"changes": normalize_changes(batch["state_sync"])})
            ids.append(event.pk)
        ready = Barrier(2)

        def run(event_id):
            try:
                ready.wait(timeout=10)
                process_event(event_id)
            finally:
                connections.close_all()

        with ThreadPoolExecutor(max_workers=2) as workers:
            list(workers.map(run, ids, timeout=25))
        self.assertEqual(WhatsAppBookContact.objects.get().name, "Latest")
