import logging

from celery import shared_task
from kombu.exceptions import OperationalError
from redis.exceptions import RedisError


logger = logging.getLogger(__name__)


@shared_task(name="integrations.process_moysklad_run", queue="integrations", soft_time_limit=145, time_limit=170)
def process_moysklad_run(run_id):
    from apps.integrations.moysklad.pull import process_moysklad_run as process

    process(run_id)


@shared_task(name="integrations.schedule_moysklad_runs", queue="integrations")
def schedule_moysklad_runs():
    from apps.integrations.moysklad.pull import due_moysklad_runs

    for run_id in due_moysklad_runs():
        process_moysklad_run.delay(run_id)


@shared_task(name="integrations.cleanup_google_data", queue="integrations", soft_time_limit=240, time_limit=300)
def cleanup_google_data():
    from django.conf import settings
    from apps.integrations.google_retention import cleanup_google
    if not settings.GOOGLE_RETENTION_ENABLED:
        return {"enabled": False}
    return cleanup_google(apply=True)


@shared_task(name="integrations.process_google_calendars", queue="integrations")
def process_google_calendars():
    from apps.integrations.google_calendar_sync import process_due
    return process_due()


@shared_task(name="integrations.process_ycloud_events")
def process_ycloud_events():
    from apps.core.inbox_scheduler import record_poll
    from apps.integrations.ycloud.events import process_due
    result = process_due()
    record_poll("ycloud-events", "completed")
    return result


@shared_task(name="integrations.process_ycloud_inbound", soft_time_limit=240, time_limit=270)
def process_ycloud_inbound(event_id):
    from apps.integrations.ycloud.events import process

    process(event_id)


def dispatch_ycloud_inbound(event_id):
    try:
        process_ycloud_inbound.apply_async(args=(event_id,), retry=False)
    except (OperationalError, RedisError, OSError):
        logger.warning("ycloud_inbound_dispatch_unavailable", extra={"event_id": event_id})


@shared_task(name="integrations.process_ycloud_media", soft_time_limit=120, time_limit=145)
def process_ycloud_media(job_id=None):
    from apps.integrations.ycloud.client import configured
    from apps.integrations.ycloud.media_jobs import process_due, process_media

    if job_id is None:
        from apps.core.inbox_scheduler import record_poll
        result = process_due()
        record_poll("ycloud-media", "completed")
        return result
    if configured():
        process_media(job_id)


def dispatch_ycloud_media(job_id):
    try:
        process_ycloud_media.apply_async(args=(job_id,), retry=False)
    except (OperationalError, RedisError, OSError):
        logger.warning("ycloud_media_dispatch_unavailable", extra={"job_id": job_id})


@shared_task(name="integrations.process_whatsapp_coexistence_event", queue="integrations",
             autoretry_for=(Exception,), retry_backoff=True, max_retries=5,
             acks_late=True, reject_on_worker_lost=True)
def process_whatsapp_coexistence_event(event_id):
    from apps.integrations.whatsapp.coexistence_events import process_event
    from apps.integrations.models import WhatsAppCoexistenceEvent
    try:
        process_event(event_id)
    except Exception:
        WhatsAppCoexistenceEvent.objects.filter(pk=event_id).update(status="failed", error_code="processing_failed")
        raise


@shared_task(name="integrations.start_whatsapp_coexistence_sync", queue="integrations", acks_late=True, reject_on_worker_lost=True,
             autoretry_for=(Exception,), retry_backoff=True, max_retries=5)
def start_whatsapp_coexistence_sync(sync_id):
    from apps.integrations.whatsapp.coexistence_sync import start_sync
    start_sync(sync_id)
