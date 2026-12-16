from unittest.mock import patch

from django.db import connection
from django.test import TransactionTestCase, override_settings
from django.utils import timezone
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

    def test_contact_is_private_in_event_replay_and_technical_logs(self):
        from apps.integrations.models import BusinessEvent, IntegrationEventLog

        self.bind()
        phone, name = "+77012223344", "Ирина Орлова"
        data = self.incoming(customerProfile={"name": name}, text={"body": f"Мой номер {phone}"})
        events = [self.accept({**data, "id": key}) for key in ("one", "two")]
        for event in events:
            self.assertNotIn(phone, str(event.payload))
            self.assertNotIn(name, str(event.payload))
        self.assertEqual(process_due(), 2)
        message = BotMessage.objects.get(direction="inbound")
        self.assertEqual(message.conversation.external_user_id, phone)
        self.assertEqual(message.text, f"Мой номер {phone}")
        received = BusinessEvent.objects.get(event_type="message.received")
        self.assertNotIn(phone, str(received.payload_json))
        logs = IntegrationEventLog.objects.filter(provider="whatsapp", direction="inbound")
        self.assertTrue(logs.filter(payload_json__duplicate=True).exists())
        for log in logs:
            self.assertNotIn(phone, str(log.payload_json))
            self.assertNotIn(name, str(log.payload_json))

    def test_envelope_from_another_signed_event_is_not_processed(self):
        self.bind()
        first = self.accept(self.incoming())
        second = self.accept({**self.incoming(wamid="wamid.second"), "id": "second"})
        YCloudEvent.objects.filter(pk=second.pk).update(payload=first.payload)
        self.assertFalse(_store_event(second.pk))
        second.refresh_from_db()
        self.assertEqual(second.error_code, "binding_conflict")
        self.assertFalse(BotMessage.objects.exists())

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

    def test_recovery_just_before_the_deadline_is_still_eligible_once(self):
        self.bind()
        now = timezone.now()
        sent = now - timezone.timedelta(minutes=14, seconds=59)
        with patch("django.utils.timezone.now", return_value=now), \
             patch("apps.integrations.whatsapp.maybe_run_auto_pipeline",
                   return_value=AutoPipelineDecision(status="qualified_only", reason="")) as agent:
            event = self.accept(self.incoming(sendTime=sent.isoformat()))
            self.assertEqual(process_due(), 1)
            self.assertEqual(process_due(), 0)
            agent.assert_called_once()
        event.refresh_from_db()
        self.assertEqual((event.status, event.error_code), ("processed", ""))

    def test_expired_after_accepted_reply_does_not_request_a_second_answer(self):
        self.bind()
        event = self.accept(self.incoming())
        self.assertTrue(_store_event(event.pk))
        inbound = BotMessage.objects.get()
        BotMessage.objects.create(conversation=inbound.conversation, direction="outbound", sender_type="bot",
                                  status="accepted", payload_json={"in_reply_to_message_id": inbound.pk})
        with patch("django.utils.timezone.now", return_value=timezone.now() + timezone.timedelta(minutes=16)), \
             patch("apps.integrations.whatsapp.maybe_run_auto_pipeline") as agent:
            process_due()
            agent.assert_not_called()
        event.refresh_from_db()
        inbound.conversation.refresh_from_db()
        self.assertEqual(event.error_code, "inbox_already_answered")
        self.assertFalse(inbound.conversation.handoff_required)
        self.assertEqual(BotMessage.objects.count(), 2)

    def test_recovered_inbound_uses_provider_time_not_new_database_time(self):
        self.bind()
        sent = timezone.now() - timezone.timedelta(minutes=16)
        event = self.accept(self.incoming(sendTime=sent.isoformat()))
        with patch("apps.integrations.whatsapp.maybe_run_auto_pipeline") as agent, \
             patch("apps.integrations.whatsapp.run_automations_for_event") as automation:
            self.assertEqual(process_due(), 1)
            self.assertEqual(process_due(), 0)
            agent.assert_not_called()
            automation.assert_not_called()
        event.refresh_from_db()
        self.assertEqual((event.status, event.error_code), ("processed", "inbox_reply_expired"))
        message = BotMessage.objects.get()
        self.assertEqual(message.payload_json["inbox_source_at"], sent.isoformat())
        self.assertTrue(message.conversation.handoff_required)

    def test_pending_private_message_recovers_time_from_signed_event(self):
        self.bind()
        sent = timezone.now() - timezone.timedelta(minutes=16)
        event = self.accept(self.incoming(sendTime=sent.isoformat()))
        self.assertTrue(_store_event(event.pk))
        BotMessage.objects.update(payload_json={"booking_contact_input": True})
        with patch("apps.integrations.whatsapp.maybe_run_auto_pipeline") as agent:
            process_due()
            agent.assert_not_called()
        self.assertEqual(BotMessage.objects.get().payload_json,
                         {"booking_contact_input": True, "inbox_source_at": sent.isoformat()})
        event.refresh_from_db()
        self.assertEqual(event.error_code, "inbox_reply_expired")

    def test_wait_after_inbox_commit_does_not_restart_the_clock(self):
        self.bind()
        event = self.accept(self.incoming())
        self.assertTrue(_store_event(event.pk))
        later = timezone.now() + timezone.timedelta(minutes=15)
        with patch("django.utils.timezone.now", return_value=later), \
             patch("apps.integrations.whatsapp.maybe_run_auto_pipeline") as agent:
            process_due()
            agent.assert_not_called()
        self.assertTrue(BotMessage.objects.get().conversation.handoff_required)

    def test_staff_response_during_worker_interruption_prevents_agent_reentry(self):
        self.bind()
        event = self.accept(self.incoming())
        self.assertTrue(_store_event(event.pk))
        inbox = BotMessage.objects.get().conversation
        BotMessage.objects.create(conversation=inbox, direction="outbound", sender_type="manager", status="sent")
        with patch("apps.integrations.whatsapp.maybe_run_auto_pipeline") as agent:
            process_due()
            agent.assert_not_called()
        event.refresh_from_db()
        self.assertEqual(event.error_code, "inbox_staff_intervened")
        self.assertEqual(inbox.messages.count(), 2)
