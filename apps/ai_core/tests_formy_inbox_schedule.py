from datetime import datetime, timedelta
from unittest.mock import patch

from django.conf import settings
from django.test import TestCase, override_settings
from rest_framework.test import APIClient

from apps.ai_core.models import AgentConversation, FormyInboxSchedule
from apps.ai_core.tasks import deliver_formy_inbox_summaries_task
from apps.ai_core.tests_voice_inbox_attention import seed_attention_clinic, set_fixture_scope
from apps.bots.models import BotConversation, BotMessage
from apps.notifications.models import Notification


@override_settings(AI_PROVIDER="mock", AI_ENABLED=True, VOICE_INPUT_ENABLED=True, DENTAL_MEDICAL_RELEASE_ENABLED=True)
class FormyInboxScheduleTests(TestCase):
    before = datetime.fromisoformat("2026-12-05T08:59:00+05:00")
    due = datetime.fromisoformat("2026-12-05T09:00:00+05:00")

    def setUp(self):
        self.business, self.owner, self.reception, self.grant, self.dialogues = seed_attention_clinic("schedule")
        self.foreign, self.foreign_owner, _, _, _ = seed_attention_clinic("schedule-foreign")
        self.api = APIClient()
        self.url = f"/api/ai/formy/inbox-schedule/?business={self.business.pk}"
        yesterday = datetime.fromisoformat("2026-12-04T23:55:00+05:00")
        BotMessage.objects.filter(conversation_id__in=(self.dialogues["north_handoff"],
            self.dialogues["south_handoff"])).update(created_at=yesterday)

    def change(self, actor, *, enabled=True, local_time="09:00", now=None):
        self.api.force_authenticate(actor)
        with patch("django.utils.timezone.now", return_value=now or self.before):
            response = self.api.put(self.url, {"enabled": enabled, "local_time": local_time}, format="json")
        self.assertEqual(response.status_code, 200, response.data)
        return response.data

    def tick(self, now):
        with patch("django.utils.timezone.now", return_value=now), patch("apps.ai_core.services.generate_text") as generate:
            result = deliver_formy_inbox_summaries_task.apply().get()
            generate.assert_not_called()
        return result["published"]

    def report(self, notification):
        thread_id = notification.publication_key
        return self.api.get(f"/api/ai/conversations/{thread_id}/")

    def test_schedule_delivers_private_branch_scoped_live_projection_once(self):
        self.assertEqual(settings.CELERY_BEAT_SCHEDULE["formy-inbox-summaries"]["task"],
                         "ai.deliver_formy_inbox_summaries")
        self.api.force_authenticate(self.owner)
        self.assertEqual(self.api.get(self.url).data, {"enabled": False, "local_time": "09:00", "timezone": "Asia/Qyzylorda"})
        for actor in (self.owner, self.reception):
            self.change(actor)
        self.assertEqual(self.tick(self.before), 0)
        self.assertEqual(self.tick(self.due), 2)
        self.assertEqual(self.tick(self.due + timedelta(minutes=2)), 0)
        self.assertEqual(FormyInboxSchedule.objects.filter(next_run_at=self.due + timedelta(days=1)).count(), 2)
        for actor, count in ((self.owner, 2), (self.reception, 1)):
            self.api.force_authenticate(actor)
            notice = Notification.objects.get(recipient=actor, event_code="formy-inbox-morning")
            result = self.report(notice)
            self.assertEqual(result.status_code, 200, result.data)
            turn, = result.data["turns"]
            self.assertIn("Сводка сообщений за 04.12.2026", turn["response"])
            self.assertIn(f"Диалогов с входящими: {count}", turn["response"])
            self.assertEqual({source["inbox_conversation_id"] for source in turn["sources"] if "inbox_conversation_id" in source},
                {self.dialogues["north_handoff"], self.dialogues["south_handoff"]} if count == 2 else {self.dialogues["north_handoff"]})
            self.assertEqual(AgentConversation.objects.get(pk=notice.publication_key).turns.get().response, "")
            with patch("django.utils.timezone.now", return_value=self.due):
                feed = self.api.get(f"/api/notifications/?business={self.business.pk}")
            own = next(item for item in feed.data["results"] if item["id"] == notice.pk)
            self.assertEqual(own["action_url"], f"/app/voice/history?conversation={notice.publication_key}")
            self.assertEqual(own["message_key"], "voice.inboxSchedule.ready")
            self.assertEqual(own["text"], "")

        notice = Notification.objects.get(recipient=self.reception, event_code="formy-inbox-morning")
        set_fixture_scope(self.grant.member, "appointments", "business")
        BotConversation.objects.filter(pk=self.dialogues["north_handoff"]).update(unread_count=0, handoff_required=False)
        self.assertIn("Ещё требуют внимания из этой сводки: 0", self.report(notice).data["turns"][0]["response"])
        set_fixture_scope(self.grant.member, "conversations", "none")
        self.assertTrue(self.report(notice).data["turns"][0]["redacted"])
        self.api.force_authenticate(self.foreign_owner)
        self.assertEqual(self.api.get(self.url).status_code, 403)
        self.assertEqual(self.report(notice).status_code, 404)

    def test_disable_reschedule_and_revocation_are_respected(self):
        self.change(self.owner)
        self.change(self.reception, local_time="10:30")
        self.assertEqual(self.tick(self.due), 1)
        self.change(self.owner, local_time="10:30", now=self.due)
        self.change(self.reception, enabled=False, local_time="10:30", now=self.due)
        self.assertEqual(self.tick(self.due + timedelta(hours=1, minutes=30)), 0)
        self.assertEqual(Notification.objects.filter(event_code="formy-inbox-morning").count(), 1)

        self.change(self.reception, now=self.due + timedelta(days=1, minutes=-1))
        set_fixture_scope(self.grant.member, "conversations", "none")
        self.assertEqual(self.tick(self.due + timedelta(days=1)), 0)
