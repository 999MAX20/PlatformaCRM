import hashlib
from unittest.mock import patch

from django.test import TestCase, override_settings
from django.utils import timezone
from kombu.exceptions import OperationalError
from rest_framework.exceptions import PermissionDenied, ValidationError

from apps.ai_core.ai_client import AIClientError
from apps.ai_core.models import AgentTurn, BusinessKnowledgeItem
from apps.bots.ai_settings import validate_ai_settings
from apps.bots.models import BotMessage
from apps.core.antivirus import ScanResult
from apps.core.models import FileAttachment
from apps.integrations import tests_ycloud as fixtures
from apps.integrations.tasks import process_ycloud_media
from apps.integrations.ycloud import client, events
from apps.integrations.ycloud.media_jobs import process_media
from apps.integrations.ycloud.media_payload import valid_download_link
from apps.integrations.ycloud.models import YCloudInboundMedia
from apps.services.models import Service


BODY = b"Synthetic file only"
LINK = "https://api.ycloud.com/v2/whatsapp/media/download/123?sig=synthetic"


@override_settings(YCLOUD_ENABLED=True, YCLOUD_API_KEY="synthetic-key", YCLOUD_WEBHOOK_SECRET="synthetic-webhook-secret",
                   YCLOUD_MEDIA_VISION_MODEL="", STORAGES={"default": {"BACKEND": "django.core.files.storage.InMemoryStorage"},
                   "staticfiles": {"BACKEND": "django.contrib.staticfiles.storage.StaticFilesStorage"}})
class YCloudMediaTests(TestCase):
    signed = fixtures.YCloudWebhookTests.signed
    accept = fixtures.YCloudWebhookTests.accept
    bind = fixtures.YCloudWebhookTests.bind
    incoming = fixtures.YCloudWebhookTests.incoming
    begin = fixtures.YCloudOnboardingTests.begin

    def setUp(self):
        fixtures.YCloudOnboardingTests.setUp(self)
        self.connection = self.bind()
        self.bot.settings_json = {"auto_crm_pipeline": {"enabled": True, "mode": "customer_actions"}}
        self.bot.save(update_fields=["settings_json"])
        BusinessKnowledgeItem.objects.create(business=self.business, bot=self.bot,
            title="Hours", content="09:00–18:00", customer_visible=True)

    def media(self, kind="document", *, link=LINK, filename="receipt.txt", mime="text/plain", checksum=None, external_id="inbound-1", **kwargs):
        return self.incoming(type=kind, id=external_id, wamid="wamid." + external_id, **{
            kind: {"link": link, "filename": filename, "mime_type": mime,
                   "sha256": checksum if checksum is not None else hashlib.sha256(BODY).hexdigest()}, **kwargs})

    def receive(self, payload):
        event = self.accept(payload)
        events.process(event.pk)
        event.refresh_from_db()
        self.assertEqual(event.status, "processed", event.error_code)
        return event

    def allow(self, **kwargs):
        self.bot.settings_json.update(kwargs)
        self.bot.save(update_fields=["settings_json"])

    def process(self, job, *, clean=True):
        with patch.object(client, "download_media", return_value=BODY) as download, patch(
            "apps.core.file_scanning.scan_stream", return_value=ScanResult(clean, hashlib.sha256(BODY).hexdigest(), len(BODY), "test")
        ):
            process_media(job.pk)
        job.refresh_from_db()
        return download

    def test_accepted_file_is_visible_before_download_and_deduplicated_with_private_clean_original(self):
        data = self.media()
        event = self.accept(data)
        self.assertNotIn("sig=synthetic", str(event.payload))
        events.process(event.pk)
        event.refresh_from_db()
        self.assertNotIn("media", event.payload["whatsappInboundMessage"])
        data["id"] = "other-delivery-id"
        self.receive(data)
        job = YCloudInboundMedia.objects.get()
        self.assertEqual(BotMessage.objects.count(), 1)
        self.assertEqual(job.message.payload_json["inbound_media"]["status"], "pending")
        self.api.force_authenticate(self.owner)
        inbox = self.api.get("/api/inbox/conversations/", {"bot": self.bot.pk})
        self.assertEqual(inbox.status_code, 200)
        preview = inbox.data["results"][0]["last_message"]
        self.assertEqual(preview["media_kind"], "document")
        self.assertEqual(preview["text"], "")
        download = self.process(job)
        download.assert_called_once()
        self.assertEqual(job.state, "received")
        self.assertEqual(job.attachment.scan_status, "clean")
        process_media(job.pk)
        self.assertEqual(FileAttachment.objects.count(), 1)
        self.api.force_authenticate(self.other_owner)
        download_url = f"/api/file-attachments/{job.attachment_id}/download/"
        self.assertEqual(self.api.get(download_url).status_code, 404)
        self.api.force_authenticate(self.owner)
        response = self.api.get(download_url)
        self.assertEqual(response.status_code, 200)
        self.assertEqual(b"".join(response.streaming_content), BODY)

    def test_files_are_read_for_staff_and_handoff_without_passing_text_to_action_pipeline(self):
        self.allow(supports_files=True)
        self.receive(self.media())
        job = YCloudInboundMedia.objects.get()
        self.process(job)
        self.assertEqual(job.state, "notify")
        self.assertEqual(job.message.payload_json["inbound_media"]["text"], BODY.decode())
        with patch("apps.conversations.inbound_media._run_auto_pipeline") as run:
            process_media(job.pk)
            process_media(job.pk)
        run.assert_not_called()
        job.message.conversation.refresh_from_db()
        self.assertTrue(job.message.conversation.handoff_required)
        self.assertFalse(job.message.conversation.bot_enabled)

    def test_voice_reaches_existing_auto_pipeline_only_after_scan_and_transcription(self):
        self.allow(supports_audio_messages=True)
        self.receive(self.media("audio", filename="", mime="audio/ogg"))
        job = YCloudInboundMedia.objects.get()
        with patch("apps.integrations.ycloud.media_jobs.extract", return_value="Хочу записаться") as extract:
            self.process(job)
        extract.assert_called_once_with("audio", "audio/ogg", "whatsapp-audio.ogg", BODY)
        from apps.conversations.auto_pipeline import AutoPipelineDecision
        with patch("apps.conversations.inbound_media._run_auto_pipeline", return_value=AutoPipelineDecision("booked", "")) as run:
            process_media(job.pk)
            process_media(job.pk)
        run.assert_called_once()
        self.assertEqual(run.call_args.kwargs["message"].text, "Хочу записаться")
        job.message.refresh_from_db()
        self.assertEqual(job.message.text, "")

    @override_settings(INBOX_EVENTS_ENABLED=True, NOTIFICATION_EVENTS_NAMESPACE="test-voice")
    def test_voice_updates_inbox_before_and_after_transcription_and_recovers_catalog_price(self):
        self.allow(supports_audio_messages=True, auto_crm_pipeline={
            "enabled": True, "mode": "customer_actions", "auto_send_reply": True,
        })
        service = Service.objects.create(business=self.business, name="Первичная консультация", price_from=10000)
        self.api.force_authenticate(self.owner)
        phrase = "Сколько стоит первичная консультация"

        with patch.object(process_ycloud_media, "apply_async") as dispatch, patch(
            "apps.notifications.realtime.Redis.from_url"
        ) as redis:
            with self.captureOnCommitCallbacks(execute=True):
                data = self.media("audio", filename="", mime="audio/ogg")
                self.receive(data)
                self.receive({**data, "id": "duplicate-voice-delivery"})
                dispatch.assert_not_called()
            job = YCloudInboundMedia.objects.get()
            dispatch.assert_called_once_with(args=(job.pk,), retry=False)
            conversation = job.message.conversation
            messages_url = f"/api/inbox/conversations/{conversation.pk}/messages/"
            inbox = self.api.get(messages_url).data["results"][0]
            self.assertEqual(inbox["inbound_media"], {"kind": "audio", "status": "pending"})
            self.assertEqual(inbox["attachments"], [])
            transport_updates = redis.return_value.__enter__.return_value.publish
            transport_updates.reset_mock()
            dispatch.reset_mock()

            def transcribe(*_args):
                # The API can already play the clean audio even if recognition is still running.
                current = self.api.get(messages_url).data["results"][0]
                self.assertEqual(current["inbound_media"]["status"], "pending")
                self.assertEqual(current["attachments"][0]["scan_status"], "clean")
                self.assertTrue(current["attachments"][0]["download_url"])
                return phrase

            with patch("apps.integrations.ycloud.media_jobs.extract", side_effect=transcribe):
                with self.captureOnCommitCallbacks(execute=True):
                    self.process(job)
            self.assertEqual(transport_updates.call_count, 2)
            transport_updates.assert_called_with(f"test-voice:inbox:{self.business.pk}", conversation.pk)
            dispatch.assert_called_once_with(args=(job.pk,), retry=False)
            self.assertEqual(self.api.get(messages_url).data["results"][0]["inbound_media"],
                             {"kind": "audio", "status": "ready", "text": phrase})

            with patch("apps.conversations.auto_pipeline.qualify_conversation",
                       side_effect=AIClientError(code="invalid_response")):
                with patch.object(client, "call", return_value={"id": "outbound-voice-price", "wamid": "wamid.outbound-voice-price"}):
                    process_ycloud_media.run(job.pk)
                    process_ycloud_media.run(job.pk)
        conversation.refresh_from_db()
        self.assertTrue(conversation.bot_enabled)
        self.assertFalse(conversation.handoff_required)
        reply = conversation.messages.get(direction="outbound")
        self.assertIn("10 000", reply.text.replace("\xa0", " ").replace("\u202f", " "))
        self.assertEqual(reply.payload_json["price_source"]["id"], service.pk)
        turn = AgentTurn.objects.get(idempotency_key=f"message:{job.message_id}")
        self.assertEqual(turn.plan_json["provider_failure"], {"stage": "qualification", "code": "invalid_response"})

    def test_expired_media_does_not_trigger_a_late_agent_response(self):
        self.allow(supports_audio_messages=True)
        self.receive(self.media("audio", filename="", mime="audio/ogg"))
        job = YCloudInboundMedia.objects.get()
        message = job.message
        message.payload_json["inbound_media"]["status"] = "ready"
        message.save(update_fields=["payload_json"])
        job.state = "notify"
        job.save(update_fields=["state"])
        later = timezone.now() + timezone.timedelta(minutes=16)
        with patch("django.utils.timezone.now", return_value=later), \
             patch("apps.conversations.inbound_media.process_agent_media") as agent:
            self.assertEqual(process_ycloud_media.run(), 1)
            self.assertEqual(process_ycloud_media.run(), 0)
            agent.assert_not_called()
        self.assertTrue(job.message.conversation.handoff_required)

    def test_audio_dispatch_failure_recovers_through_beat(self):
        with patch.object(process_ycloud_media, "apply_async", side_effect=OperationalError("unavailable")):
            with self.captureOnCommitCallbacks(execute=True):
                self.receive(self.media("audio", filename="", mime="audio/ogg"))
        job = YCloudInboundMedia.objects.get(state="pending")
        with patch.object(client, "download_media", return_value=BODY), patch(
            "apps.core.file_scanning.scan_stream", return_value=ScanResult(True, hashlib.sha256(BODY).hexdigest(), len(BODY), "test")
        ):
            self.assertEqual(process_ycloud_media.run(), 1)
            self.assertEqual(process_ycloud_media.run(), 0)
        job.refresh_from_db()
        self.assertEqual(job.state, "received")
        self.assertEqual(FileAttachment.objects.count(), 1)

    def test_scanner_blocks_bytes_and_agent_never_gets_them(self):
        self.allow(supports_files=True)
        self.receive(self.media())
        job = YCloudInboundMedia.objects.get()
        with patch("apps.integrations.ycloud.media_jobs.extract") as extract:
            self.process(job, clean=False)
        extract.assert_not_called()
        self.assertEqual(job.message.payload_json["inbound_media"]["status"], "blocked")
        self.api.force_authenticate(self.owner)
        self.assertEqual(self.api.get(f"/api/file-attachments/{job.attachment_id}/download/").status_code, 423)

    def test_retry_keeps_one_job_and_checks_checksum(self):
        self.receive(self.media(checksum="0" * 64))
        job = YCloudInboundMedia.objects.get()
        with patch.object(client, "download_media", side_effect=client.YCloudError("media_download_failed", retryable=True)):
            process_media(job.pk)
        job.refresh_from_db()
        self.assertEqual(job.attempts, 1)
        self.assertEqual(job.state, "pending")
        self.assertGreater(job.due_at, timezone.now())
        YCloudInboundMedia.objects.filter(pk=job.pk).update(due_at=timezone.now())
        self.process(job)
        self.assertEqual(job.message.payload_json["inbound_media"]["status"], "failed")
        self.assertFalse(FileAttachment.objects.exists())

    def test_disabled_or_superseded_voice_does_not_answer(self):
        self.allow(supports_audio_messages=True)
        self.receive(self.media("audio", mime="audio/ogg"))
        job = YCloudInboundMedia.objects.get()
        with patch("apps.integrations.ycloud.media_jobs.extract", return_value="Хочу записаться"):
            self.process(job)
        BotMessage.objects.create(conversation=job.message.conversation, direction="inbound", text="Спасибо, уже не нужно")
        with patch("apps.conversations.inbound_media._run_auto_pipeline") as run:
            process_media(job.pk)
        run.assert_not_called()
        self.allow(supports_audio_messages=False)
        payload = self.media("audio", mime="audio/ogg", external_id="next")
        payload["id"] = "event-2"
        self.receive(payload)
        with patch("apps.integrations.ycloud.media_jobs.extract") as extract:
            job = YCloudInboundMedia.objects.exclude(pk=job.pk).get()
            self.process(job)
        extract.assert_not_called()
        self.assertEqual(job.state, "received")

    def test_spoofed_media_host_never_reaches_network(self):
        payload = self.media(link="https://api.ycloud.com@foreign.example/v2/whatsapp/media/download/123")
        body, _ = self.signed(payload)
        from apps.integrations.ycloud.webhooks import accept
        with self.assertRaises(PermissionDenied):
            accept(body, "")
        self.receive(payload)
        with patch.object(client.request, "build_opener") as opener:
            process_media(YCloudInboundMedia.objects.get().pk)
        opener.assert_not_called()
        self.assertFalse(valid_download_link("https://api.ycloud.com/v2/whatsapp/media/download/123/../456"))

    def test_toggles_require_real_booleans(self):
        with self.assertRaises(ValidationError):
            validate_ai_settings({"supports_audio_messages": "false"})
        with self.assertRaises(ValidationError):
            validate_ai_settings({"supports_files": 1})
        self.assertEqual(validate_ai_settings({"supports_files": True}), {"supports_files": True})

    def test_profile_configuration_persists_independent_toggles_and_denies_other_tenant(self):
        profile = self.bot.agent_profiles.get()
        payload = {"bot": {"name": self.bot.name, "default_language": "ru", "settings_json": {
            **self.bot.settings_json, "supports_audio_messages": True, "supports_files": False}},
            "profile": {"id": profile.pk, "name": profile.name}}
        url = f"/api/bots/{self.bot.pk}/configuration/"
        self.api.force_authenticate(self.other_owner)
        self.assertEqual(self.api.put(url, payload, format="json").status_code, 404)
        self.api.force_authenticate(self.owner)
        response = self.api.put(url, payload, format="json")
        self.assertEqual(response.status_code, 200, response.data)
        self.bot.refresh_from_db()
        self.assertIs(self.bot.settings_json["supports_audio_messages"], True)
        self.assertIs(self.bot.settings_json["supports_files"], False)
