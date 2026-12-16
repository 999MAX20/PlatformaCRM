"""Restricted Inbox Beat. Never load the general schedule or a saved task database."""
from celery.beat import Scheduler
from django.conf import settings
from django.core.exceptions import ImproperlyConfigured

from apps.core.inbox_scheduler import POLLS, record_poll


class InboxScheduler(Scheduler):
    def setup_schedule(self):
        if (settings.CELERY_TASK_ALWAYS_EAGER or self.app.conf.task_always_eager
                or settings.AI_ENABLED or settings.ELEVENLABS_SCRIBE_ENABLED or settings.YCLOUD_ENABLED):
            raise ImproperlyConfigured("Inbox Beat requires a broker and a provider-disabled scheduler process.")
        # Pin both name and callable. No arguments, routing overrides or extra built-ins.
        schedule = {}
        for name, (task, interval) in POLLS.items():
            entry = {"task": task, "schedule": interval}
            if settings.CELERY_BEAT_SCHEDULE.get(name) != entry:
                raise ImproperlyConfigured(f"Unexpected Inbox Beat configuration for {name}.")
            schedule[name] = entry
        self.data = {}
        self.merge_inplace(schedule)

    def apply_async(self, entry, *args, **kwargs):
        if entry.name not in POLLS or entry.task != POLLS[entry.name][0]:
            raise ImproperlyConfigured("Task outside Inbox Beat allowlist.")
        result = super().apply_async(entry, *args, **kwargs)
        record_poll(entry.name, "published")
        return result
