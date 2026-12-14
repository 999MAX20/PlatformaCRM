import hashlib
import hmac
import json
from datetime import timedelta
from unittest.mock import patch

from django.test import TransactionTestCase, override_settings
from django.utils import timezone

from apps.clients.models import Client
from apps.integrations import tests as foundation
from apps.integrations.ycloud import client
from apps.integrations.ycloud.confirmation_models import YCloudVisitConfirmation
from apps.integrations.ycloud.events import process_due
from apps.integrations.ycloud.models import YCloudConnection
from apps.notifications.channels import available_appointment_channels
from apps.notifications.delivery import deliver_notification, handle_appointment_followup_reply, retry_notification
from apps.notifications.models import Notification
from apps.scheduling.models import Appointment
from apps.scheduling.services import get_appointment_message_setting, queue_appointment_message
from apps.services.models import Service
from rest_framework.exceptions import ValidationError


@override_settings(
    YCLOUD_ENABLED=True, YCLOUD_API_KEY="synthetic-key", YCLOUD_WEBHOOK_SECRET="synthetic-webhook-secret",
    YCLOUD_VISIT_CONFIRMATION_TEMPLATES={"waba-1": {"name": "appointment_confirm", "language": "ru"}},
    WHATSAPP_ENABLED=False, AI_ENABLED=False,
)
class YCloudVisitConfirmationTests(TransactionTestCase):
    def setUp(self):
        foundation.WhatsAppIntegrationFoundationTests.setUp(self)
        self.business.address = "Test address 10"
        self.business.save(update_fields=["address"])
        self.channel.config_json = {"provider_mode": "ycloud", "setup_revision": "r1", "connection_verified": True}
        self.channel.save()
        self.binding = YCloudConnection.objects.create(channel=self.channel, initiated_by=self.owner,
            setup_revision="r1", status="connected", expires_at=timezone.now(), waba_id="waba-1",
            phone_id="phone-1", phone_number="+77010000000")
        self.customer = Client.objects.create(business=self.business, full_name="Тестов Иван", whatsapp_id="+77012223344")
        service = Service.objects.create(business=self.business, name="Consultation", duration_minutes=30)
        self.first, self.second = [
            Appointment.objects.create(business=self.business, client=self.customer, service=service,
                start_at=timezone.now() + timedelta(days=days), end_at=timezone.now() + timedelta(days=days, minutes=30))
            for days in (1, 3)
        ]
        self.event_count = 0

    def send(self, visit, response=None, error=None):
        setting = get_appointment_message_setting(self.business, "confirmation")
        notification = queue_appointment_message(visit, setting)
        self.assertEqual(notification.channel, "whatsapp")
        Notification.objects.filter(pk=notification.pk).update(send_at=timezone.now())
        with patch.object(client, "call", return_value=response or {"id": "yc-visit-1", "status": "accepted"}, side_effect=error) as call:
            deliver_notification(notification)
        call.assert_called_once()
        self.assertEqual(call.call_args.args[:2], ("POST", "/whatsapp/messages"))
        notification.refresh_from_db()
        return notification, notification.ycloud_confirmation, call.call_args.args[2]

    def event(self, kind, data, *, signature_valid=True):
        self.event_count += 1
        key = "whatsappInboundMessage" if kind == "whatsapp.inbound_message.received" else "whatsappMessage"
        body = json.dumps({"id": f"event-{self.event_count}", "type": kind, key: data}).encode()
        stamp = str(int(timezone.now().timestamp()))
        sig = hmac.new(b"synthetic-webhook-secret", stamp.encode() + b"." + body, hashlib.sha256).hexdigest()
        response = self.api.generic("POST", "/api/integrations/ycloud/webhook/", body,
            content_type="application/json", HTTP_YCLOUD_SIGNATURE=f"t={stamp},s={sig if signature_valid else '0' * 64}")
        self.assertEqual(response.status_code, 204 if signature_valid else 403)
        process_due()

    def receipt(self, request, **overrides):
        self.event("whatsapp.message.updated", {"id": "yc-visit-1", "externalId": str(request.pk),
            "wabaId": self.binding.waba_id, "from": self.binding.phone_number, "to": request.recipient,
            "status": "delivered", "wamid": "wamid.visit-1", **overrides})

    def click(self, request, *, signature_valid=True, **overrides):
        self.event("whatsapp.inbound_message.received", {"id": "reply", "wabaId": self.binding.waba_id,
            "from": request.recipient, "to": self.binding.phone_number, "sendTime": timezone.now().isoformat(),
            "type": "button", "context": {"id": "wamid.visit-1"},
            "button": {"payload": "visit_confirm:" + str(request.pk), "text": "Подтвердить"},
            **overrides}, signature_valid=signature_valid)

    def test_private_name_replay_after_intake_does_not_reappear_in_event_payload(self):
        from apps.bots.models import BotConversation, BotMessage
        from apps.conversations.booking_contact import PRIVATE_MESSAGE
        from apps.integrations.ycloud.models import YCloudEvent

        conversation = BotConversation.objects.create(business=self.business, bot=self.channel.bot,
            external_user_id=self.customer.whatsapp_id, channel="whatsapp", metadata_json={"auto_booking": {"status": "booked"}})
        BotMessage.objects.create(conversation=conversation, direction="inbound", text=PRIVATE_MESSAGE,
            external_message_id="wamid.private", payload_json={"booking_contact_input": True})
        for external_id in ("event-one", "event-two"):
            self.event("whatsapp.inbound_message.received", {
                "id": external_id, "wamid": "wamid.private", "wabaId": self.binding.waba_id,
                "from": self.customer.whatsapp_id, "to": self.binding.phone_number,
                "sendTime": timezone.now().isoformat(), "type": "text",
                "text": {"body": "Омарова Алия"}, "customerProfile": {"name": "Омарова Алия"},
            })
        events = YCloudEvent.objects.filter(connection=self.binding)
        self.assertEqual(events.count(), 2)
        for event in events:
            self.assertNotIn("Омарова", json.dumps(event.payload, ensure_ascii=False))
        process_due()
        self.assertEqual(conversation.messages.filter(direction="inbound").count(), 1)
        self.assert_visits()

    def assert_visits(self, first="created", second="created"):
        self.first.refresh_from_db()
        self.second.refresh_from_db()
        self.assertEqual((self.first.status, self.second.status), (first, second))

    def test_inbound_identity_is_scoped_to_verified_connection(self):
        from apps.bots.models import Bot, BotChannel, BotMessage
        from apps.integrations.ycloud.models import YCloudEvent

        self.channel.external_id = self.binding.phone_id
        self.channel.save(update_fields=["external_id"])
        bot = Bot.objects.create(business=self.other_business, name="Другая организация")
        channel = BotChannel.objects.create(bot=bot, channel="whatsapp", status="active", external_id="phone-2",
            config_json={"provider_mode": "ycloud", "setup_revision": "r2", "connection_verified": True})
        second = YCloudConnection.objects.create(channel=channel, initiated_by=self.other_owner,
            setup_revision="r2", status="connected", expires_at=timezone.now(), waba_id="waba-2",
            phone_id="phone-2", phone_number="+77010000002")
        for connection in (self.binding, second, self.binding, second):
            self.event_count = 0
            self.event("whatsapp.inbound_message.received", {
                "id": "shared-id", "wamid": "shared-wamid", "wabaId": connection.waba_id,
                "from": self.customer.whatsapp_id, "to": connection.phone_number,
                "sendTime": timezone.now().isoformat(), "type": "text", "text": {"body": "Здравствуйте"},
            })
        self.assertEqual(YCloudEvent.objects.count(), 2)
        self.assertEqual(YCloudEvent.objects.filter(status="processed").count(), 2)
        for business in (self.business, self.other_business):
            self.assertEqual(BotMessage.objects.filter(conversation__business=business, direction="inbound",
                                                      external_message_id="shared-wamid").count(), 1)

    def test_second_visit_button_confirms_only_that_visit_and_replay_is_safe(self):
        first_notice, first_request, _ = self.send(self.first, response={"id": "yc-visit-first"})
        self.receipt(first_request, id="yc-visit-first", wamid="wamid.visit-first")
        notification, request, body = self.send(self.second)
        self.assertEqual(notification.status, "sending")
        self.assertEqual(body["template"]["name"], "appointment_confirm")
        self.assertEqual(body["template"]["components"][0]["parameters"][-1]["text"], "Test address 10")
        self.assertEqual(body["template"]["components"][1]["parameters"][0]["payload"], "visit_confirm:" + str(request.pk))
        self.receipt(request)
        self.click(request)
        self.assert_visits(second="confirmed")
        version = self.second.updated_at
        self.click(request)
        self.assert_visits(second="confirmed")
        self.assertEqual(self.second.updated_at, version)
        notification.refresh_from_db()
        first_notice.refresh_from_db()
        self.assertEqual(notification.status, "sent")
        self.assertEqual(first_notice.status, "sent")
        self.assertEqual(Notification.objects.filter(appointment=self.second, channel="whatsapp").count(), 1)

    def test_invalid_signature_wrong_recipient_and_wrong_quote_do_not_confirm(self):
        _, request, _ = self.send(self.second)
        self.receipt(request)
        self.click(request, signature_valid=False)
        self.click(request, **{"from": "+77019998877"})
        self.click(request, context={"id": "wamid.other"})
        self.click(request, groupId="other-chat@g.us")
        self.assert_visits()

    def test_rescheduling_invalidates_previously_sent_button(self):
        _, request, _ = self.send(self.second)
        self.receipt(request)
        self.second.start_at += timedelta(hours=1)
        self.second.save(update_fields=["start_at", "updated_at"])
        self.click(request)
        self.assert_visits()

    def test_quoted_yes_confirms_but_unqualified_yes_never_picks_nearest_visit(self):
        _, request, _ = self.send(self.second)
        self.receipt(request)
        result = handle_appointment_followup_reply(business=self.business,
            channel="whatsapp", external_user_id=request.recipient, text="Да")
        self.assertEqual(result["status"], "skipped")
        self.assert_visits()
        self.click(request, type="text", text={"body": "Да"})
        self.assert_visits(second="confirmed")

    def test_uncertain_send_cannot_retry_but_late_signed_click_resolves_it(self):
        notification, request, _ = self.send(self.second, error=client.YCloudError("provider_unavailable", ambiguous=True))
        self.assertEqual(request.state, "unknown")
        Notification.objects.filter(pk=notification.pk).update(status="failed")
        notification.refresh_from_db()
        with patch.object(client, "call") as network, self.assertRaises(ValidationError):
            retry_notification(notification, actor=self.owner)
        network.assert_not_called()
        self.click(request)
        self.assert_visits(second="confirmed")

    def test_whatsapp_through_ycloud_is_offered_only_for_configured_confirmation(self):
        self.assertIn("whatsapp", available_appointment_channels(self.business, scenario="confirmation"))
        self.assertNotIn("whatsapp", available_appointment_channels(self.business, scenario="reminder"))
        with override_settings(YCLOUD_VISIT_CONFIRMATION_TEMPLATES={}):
            self.assertNotIn("whatsapp", available_appointment_channels(self.business, scenario="confirmation"))
