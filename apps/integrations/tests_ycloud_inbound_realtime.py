from unittest.mock import patch

from django.db import connection
from django.test import TransactionTestCase, override_settings
from kombu.exceptions import OperationalError

from apps.bots.models import BotMessage
from apps.conversations.auto_pipeline import AutoPipelineDecision
from apps.integrations.tasks import process_ycloud_inbound
from apps.integrations.tests_ycloud import YCloudOnboardingFixtures, YCloudWebhookTests
from apps.integrations.ycloud.events import _store_event, process_due
from apps.integrations.ycloud.models import YCloudEvent


@override_settings(YCLOUD_ENABLED=True, YCLOUD_API_KEY="synthetic-key", YCLOUD_WEBHOOK_SECRET="synthetic-webhook-secret")
class YCloudInboundRealtimeTests(TransactionTestCase):
    setUp = YCloudOnboardingFixtures.setUp
    begin = YCloudOnboardingFixtures.begin
    signed = YCloudWebhookTests.signed
    accept = YCloudWebhookTests.accept
    bind = YCloudWebhookTests.bind
    incoming = YCloudWebhookTests.incoming

    def post(self, data, *, valid=True):
        body, signature = self.signed(data)
        return self.api.generic("POST", "/api/integrations/ycloud/webhook/", body,
            content_type="application/json", HTTP_YCLOUD_SIGNATURE=signature if valid else "invalid")

    @override_settings(INBOX_EVENTS_ENABLED=True, NOTIFICATION_EVENTS_NAMESPACE="test-inbox")
    def test_signed_webhook_dispatches_committed_event_and_agent_sees_committed_inbox(self):
        self.bind()
        payload = self.incoming()

        def queued(*, args, retry):
            self.assertFalse(connection.in_atomic_block)
            self.assertFalse(retry)
            self.assertEqual(YCloudEvent.objects.get(pk=args[0]).status, "pending")

        with patch.object(process_ycloud_inbound, "apply_async", side_effect=queued) as enqueue:
            self.assertEqual(self.post(payload, valid=False).status_code, 403)
            self.assertEqual(self.post(payload).status_code, 204)
            self.assertEqual(self.post(payload).status_code, 204)
            enqueue.assert_called_once()
        event = YCloudEvent.objects.get(external_id=payload["id"])
        self.assertFalse(BotMessage.objects.exists())

        def agent_waiting(*, conversation, message, channel):
            self.assertFalse(connection.in_atomic_block)
            publish.assert_called_once_with(f"test-inbox:inbox:{conversation.business_id}", conversation.pk)
            self.api.force_authenticate(self.owner)
            response = self.api.get(f"/api/inbox/conversations/{conversation.pk}/messages/")
            self.assertEqual(response.status_code, 200)
            self.assertEqual([(item["id"], item["direction"]) for item in response.data["results"]],
                             [(message.pk, "inbound")])
            return AutoPipelineDecision(status="qualified_only", reason="")

        with patch("apps.notifications.realtime.Redis.from_url") as redis, \
             patch("apps.integrations.whatsapp.maybe_run_auto_pipeline", side_effect=agent_waiting) as agent:
            publish = redis.return_value.__enter__.return_value.publish
            process_ycloud_inbound.run(event.pk)
            process_ycloud_inbound.run(event.pk)
            distinct_delivery = self.accept({**payload, "id": "second-delivery"})
            process_ycloud_inbound.run(distinct_delivery.pk)
            agent.assert_called_once()
        event.refresh_from_db()
        self.assertEqual((event.status, event.attempts), ("processed", 1))
        self.assertNotIn("inbox_reply", event.payload)

    def test_signed_delivery_receipt_is_queued_once_without_waiting_for_periodic_sweep(self):
        self.bind()
        inbound = self.incoming()["whatsappInboundMessage"]
        receipt = {"id": "receipt-read", "type": "whatsapp.message.updated", "whatsappMessage": {
            "id": "provider-message", "wabaId": inbound["wabaId"], "from": inbound["to"],
            "to": inbound["from"], "status": "read",
        }}

        def queued(*, args, retry):
            self.assertFalse(connection.in_atomic_block)
            self.assertFalse(retry)
            self.assertEqual(YCloudEvent.objects.get(pk=args[0]).kind, "whatsapp.message.updated")

        with patch.object(process_ycloud_inbound, "apply_async", side_effect=queued) as enqueue:
            self.assertEqual(self.post(receipt, valid=False).status_code, 403)
            self.assertEqual(self.post(receipt).status_code, 204)
            self.assertEqual(self.post(receipt).status_code, 204)
            enqueue.assert_called_once()

    def test_publish_failure_keeps_ack_and_periodic_recovery(self):
        self.bind()
        with patch.object(process_ycloud_inbound, "apply_async", side_effect=OperationalError("offline")):
            self.assertEqual(self.post(self.incoming()).status_code, 204)
        self.assertFalse(BotMessage.objects.exists())
        self.assertEqual(process_due(), 1)
        self.assertEqual(BotMessage.objects.filter(direction="inbound").count(), 1)
        self.assertEqual(process_due(), 0)

    def test_periodic_recovery_resumes_after_inbox_commit_without_saving_again(self):
        self.bind()
        event = self.accept(self.incoming())
        with patch("apps.integrations.whatsapp.maybe_run_auto_pipeline",
                   return_value=AutoPipelineDecision(status="qualified_only", reason="")) as agent:
            self.assertTrue(_store_event(event.pk))
            message = BotMessage.objects.get(direction="inbound")
            agent.assert_not_called()
            self.assertEqual(process_due(), 1)
            self.assertEqual(process_due(), 0)
        self.assertEqual(agent.call_args.kwargs["message"].pk, message.pk)
        self.assertEqual(BotMessage.objects.filter(direction="inbound").count(), 1)
