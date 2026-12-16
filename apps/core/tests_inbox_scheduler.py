import json
from io import StringIO
from unittest.mock import patch

from celery import Celery
from celery.beat import Scheduler
from django.conf import settings
from django.core.cache import cache
from django.core.exceptions import ImproperlyConfigured
from django.core.management import call_command, CommandError
from django.test import TestCase, override_settings
from django.utils import timezone

from apps.bots.tasks import process_due_inbound_batches_task
from apps.core.inbox_scheduler import POLLS, scheduler_health
from apps.integrations import tests_ycloud as fixtures
from apps.integrations.tasks import process_ycloud_events, process_ycloud_media
from apps.integrations.ycloud.models import YCloudConnection, YCloudEvent
from config.inbox_beat import InboxScheduler


@override_settings(AI_ENABLED=False, ELEVENLABS_SCRIBE_ENABLED=False, YCLOUD_ENABLED=False,
                   CELERY_TASK_ALWAYS_EAGER=False,
                   CACHES={"default": {"BACKEND": "django.core.cache.backends.locmem.LocMemCache",
                                        "LOCATION": "inbox-scheduler-tests"}})
class InboxSchedulerTests(TestCase):
    def setUp(self):
        cache.clear()
        self.addCleanup(cache.clear)
        self.app = Celery("scheduler-test", broker="memory://", set_as_current=False)
        self.addCleanup(self.app.close)

    def test_nonempty_queue_starts_and_restarts_with_only_the_pinned_tasks(self):
        fixtures.YCloudOnboardingFixtures.setUp(self)
        with override_settings(YCLOUD_ENABLED=True, YCLOUD_API_KEY="synthetic", YCLOUD_WEBHOOK_SECRET="synthetic"):
            fixtures.YCloudOnboardingFixtures.begin(self)
        binding = YCloudConnection.objects.get()
        event = YCloudEvent.objects.create(connection=binding, external_id="pending", kind="whatsapp.message.updated",
                                          payload={}, next_attempt_at=timezone.now())
        self.assertTrue(YCloudEvent.objects.exclude(status__in=["processed", "failed"]).exists())
        for _ in range(2):
            with self.assertNumQueries(0):
                scheduler = InboxScheduler(self.app, schedule={"other": {}})
            self.assertEqual({key: entry.task for key, entry in scheduler.schedule.items()}, {
                "ycloud-events": "integrations.process_ycloud_events",
                "ycloud-media": "integrations.process_ycloud_media",
                "inbound-message-batches": "bots.process_due_inbound_batches",
            })
        event.refresh_from_db()
        self.assertEqual((event.status, event.attempts), ("pending", 0))
        output = StringIO()
        call_command("inbox_scheduler_check", "--backlog-only", stdout=output)
        report = json.loads(output.getvalue())
        self.assertEqual(report["events"]["due"], 1)
        self.assertEqual(report["events"]["total"], 1)
        self.assertNotIn("external_id", output.getvalue())
        self.assertNotIn("payload", output.getvalue())
        self.assertTrue(YCloudEvent.objects.filter(pk=event.pk, status="pending", attempts=0).exists())

    def test_http_alive_is_not_scheduler_health(self):
        self.assertEqual(self.client.get("/health/").status_code, 200)
        with self.assertRaises(CommandError):
            call_command("inbox_scheduler_check", stdout=StringIO())

    def test_missing_or_substituted_task_and_unsafe_profile_fail_closed(self):
        for changes in ({"AI_ENABLED": True}, {"ELEVENLABS_SCRIBE_ENABLED": True}, {"YCLOUD_ENABLED": True},
                        {"CELERY_TASK_ALWAYS_EAGER": True}, {"CELERY_BEAT_SCHEDULE": {}},
                        {"CELERY_BEAT_SCHEDULE": {**settings.CELERY_BEAT_SCHEDULE, "ycloud-events": {
                            "task": "bots.process_due_outbound_messages", "schedule": 30}}}):
            with self.subTest(changes=changes), override_settings(**changes), self.assertRaises(ImproperlyConfigured):
                InboxScheduler(self.app)

    def test_publish_and_worker_completion_are_independent_and_expire(self):
        scheduler = InboxScheduler(self.app)
        self.assertEqual(scheduler_health()["status"], "critical")
        with patch.object(Scheduler, "apply_async") as publish:
            for name in POLLS:
                scheduler.apply_async(scheduler.schedule[name])
            self.assertEqual(publish.call_count, 3)
        for check in scheduler_health()["polls"].values():
            self.assertEqual(check["missing_or_late"], ["completed"])
        process_ycloud_events.run()
        process_ycloud_media.run()
        process_due_inbound_batches_task.run()
        self.assertEqual(scheduler_health()["status"], "healthy")
        self.assertIs(scheduler_health()["polls"]["ycloud-events"]["worker_provider_configured"], False)
        later = timezone.now() + timezone.timedelta(seconds=100)
        with patch("apps.core.inbox_scheduler.timezone.now", return_value=later):
            self.assertEqual(scheduler_health()["status"], "critical")

    def test_failure_does_not_record_success_or_replay_completed_work(self):
        scheduler = InboxScheduler(self.app)
        with patch.object(Scheduler, "apply_async", side_effect=OSError), self.assertRaises(OSError):
            scheduler.apply_async(scheduler.schedule["ycloud-events"])
        with patch("apps.integrations.ycloud.events.process_due", side_effect=RuntimeError), self.assertRaises(RuntimeError):
            process_ycloud_events.run()
        self.assertEqual(scheduler_health()["polls"]["ycloud-events"]["missing_or_late"], ["published", "completed"])
        with patch.object(cache, "set", side_effect=OSError):
            self.assertEqual(process_ycloud_events.run(), 0)
        with patch.object(cache, "get_many", side_effect=OSError):
            self.assertEqual(scheduler_health()["reason"], "monitor_unavailable")
