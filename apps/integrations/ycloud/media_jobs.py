import base64
from functools import partial
import hashlib
import hmac
from uuid import uuid4

from django.conf import settings
from django.core.files.base import ContentFile
from django.db import transaction
from django.db.models import F
from django.utils import timezone
from rest_framework.exceptions import ValidationError

from apps.bots.models import BotMessage
from apps.bots.runtime_configuration import agent_runtime_fingerprint
from apps.conversations.booking_contact import intake_pending, seal_intake_message
from apps.core.file_scanning import FileQuarantined, open_clean_attachment, scan_attachment
from apps.core.models import FileAttachment
from apps.integrations.credential_encryption import decrypt_credential_value
from apps.integrations.ycloud import client
from apps.integrations.ycloud.media_extract import ExtractionError, extract
from apps.integrations.ycloud.media_payload import FILE_KINDS
from apps.integrations.ycloud.models import YCloudInboundMedia
from apps.notifications.realtime import notify_inbox_change


SETTING_BY_KIND = {"audio": "supports_audio_messages"}
SAFE_MIME = {"audio/ogg": "ogg", "audio/mpeg": "mp3", "audio/mp4": "m4a", "audio/wav": "wav",
             "audio/amr": "amr", "image/jpeg": "jpg", "image/png": "png", "image/webp": "webp",
             "image/gif": "gif", "video/mp4": "mp4", "application/pdf": "pdf",
             "text/plain": "txt", "text/csv": "csv"}


def enqueue(connection, message, descriptor):
    conversation = message.conversation
    kind = descriptor["kind"]
    if kind not in FILE_KINDS:
        message.payload_json["inbound_media"]["status"] = "received" if kind in {"contacts", "location"} else "unsupported"
        message.save(update_fields=["payload_json"])
        return
    job, created = YCloudInboundMedia.objects.get_or_create(message=message, defaults={
        "connection": connection, "setup_revision": connection.setup_revision, "kind": kind,
        "descriptor": {key: descriptor[key] for key in ("filename", "mime", "sha256", "link")},
        "staff_message_id": conversation.messages.filter(sender_type="manager").order_by("-pk").values_list("pk", flat=True).first() or 0,
        "runtime_fingerprint": agent_runtime_fingerprint(conversation), "due_at": timezone.now(),
    })
    if created and kind == "audio":
        _dispatch_after_commit(job.pk)


def _dispatch_after_commit(job_id):
    from apps.integrations.tasks import dispatch_ycloud_media

    transaction.on_commit(partial(dispatch_ycloud_media, job_id))


def _valid_route(job):
    from apps.integrations.ycloud.events import current_channel

    channel = current_channel(job.connection, active=False)
    conversation = job.message.conversation
    if (job.connection.status != "connected" or job.setup_revision != job.connection.setup_revision
            or channel.bot_id != conversation.bot_id or channel.bot.business_id != conversation.business_id):
        raise client.YCloudError("binding_conflict")
    return channel


def _load(jobs):
    return jobs.select_related("attachment", "connection__channel__bot__business", "message__conversation__bot",
                               "message__conversation__business").first()


def _ai_enabled(job):
    from apps.ai_core.inbox_recovery import reply_expired, review_overdue
    from apps.conversations.auto_pipeline import resolve_auto_pipeline_config
    from apps.bots.lifecycle import conversation_ai_block_reason

    channel = _valid_route(job)
    if reply_expired(job.message):
        review_overdue(job.message)
        return False
    conversation = job.message.conversation
    config = resolve_auto_pipeline_config(conversation=conversation, channel=channel)
    return (conversation.bot.settings_json.get(SETTING_BY_KIND.get(job.kind, "supports_files")) is True
            and config.enabled and config.mode != "off" and not conversation_ai_block_reason(conversation)
            and job.runtime_fingerprint == agent_runtime_fingerprint(conversation))


def _download(job, jobs):
    from apps.billing.storage import assert_storage_quota_allows
    from apps.integrations.channel_boundary import lock_channel_business

    item = job.descriptor
    link = decrypt_credential_value(item["link"]) if item.get("link") else ""
    limit = settings.MAX_UPLOAD_SIZE_MB * 1024 * 1024
    content = client.download_media(link, limit=limit)
    checksum = item.get("sha256")
    if checksum:
        digest = hashlib.sha256(content)
        if not checksum.isascii() or not any(hmac.compare_digest(checksum, expected) for expected in
                                             (digest.hexdigest(), base64.b64encode(digest.digest()).decode())):
            raise client.YCloudError("media_integrity")
    mime = item.get("mime", "")
    name = item.get("filename") or f"whatsapp-{job.kind}.{SAFE_MIME.get(mime, 'bin')}"
    business = job.message.conversation.business
    attachment = None
    try:
        with transaction.atomic():
            lock_channel_business(business.pk)
            current = _load(jobs.select_for_update(of=("self",)))
            if current is None:
                return None
            _valid_route(current)
            assert_storage_quota_allows(business, len(content))
            attachment = FileAttachment(business=business, entity_type="bot_message", entity_id=str(job.message_id),
                original_name=name, content_type=mime if mime in SAFE_MIME else "application/octet-stream", size=len(content))
            attachment.file.save(name, ContentFile(content), save=False)
            attachment.save(force_insert=True)
            current.attachment = attachment
            current.descriptor = {"mime": mime}
            current.save(update_fields=["attachment", "descriptor"])
    except Exception:
        if attachment and attachment.file._committed:
            attachment.file.delete(save=False)
        raise
    return attachment


def _finish(jobs, state, text=""):
    with transaction.atomic():
        job = _load(jobs.select_for_update(of=("self",)))
        if job is None:
            return
        message = BotMessage.objects.select_for_update().get(pk=job.message_id)
        payload = dict(message.payload_json)
        details = {"kind": job.kind, "status": state}
        if text:
            if payload.get("booking_contact_input"):
                if job.kind == "audio" and intake_pending(job.message.conversation):
                    payload["booking_contact_encrypted"] = seal_intake_message(job.message.conversation, text)
            else:
                details["text"] = text
        payload["inbound_media"] = details
        message.payload_json = payload
        message.save(update_fields=["payload_json"])
        notify_inbox_change(job.message.conversation.business_id, message.conversation_id)
        job.state, job.lease, job.descriptor = state, None, {}
        job.save(update_fields=["state", "lease", "descriptor"])
        # The same durable sweep recovers a crash between extraction and AI admission.
        if state in {"ready", "failed", "unreadable", "unsupported", "blocked"}:
            job.state = "notify"
            job.due_at = timezone.now()
            job.attempts = 0
            job.save(update_fields=["state", "due_at", "attempts"])
            if job.kind == "audio":
                _dispatch_after_commit(job.pk)


def process_media(job_id):
    now = timezone.now()
    lease = uuid4()
    active = YCloudInboundMedia.objects.filter(pk=job_id, state__in=["pending", "notify"], due_at__lte=now)
    if not active.update(lease=lease, due_at=now + timezone.timedelta(minutes=3), attempts=F("attempts") + 1):
        return
    jobs = YCloudInboundMedia.objects.filter(pk=job_id, lease=lease)
    job = _load(jobs)
    if job is None:
        return
    try:
        _valid_route(job)
        if job.state == "notify":
            from apps.conversations.inbound_media import process_agent_media
            if job.attempts <= 3 and _ai_enabled(job):
                process_agent_media(job)
            jobs.update(state=job.message.payload_json["inbound_media"]["status"], lease=None)
            return
        if job.attempts > 6:
            _finish(jobs, "failed")
            return
        attachment = job.attachment or _download(job, jobs)
        if attachment is None:
            return
        if attachment.scan_status != "clean":
            scan_attachment(attachment.pk, attachment.business_id)
            attachment.refresh_from_db()
        if attachment.scan_status == "infected":
            _finish(jobs, "blocked")
            return
        if attachment.scan_status != "clean":
            raise client.YCloudError("scanner_unavailable", retryable=True)
        if job.kind == "audio":
            notify_inbox_change(attachment.business_id, job.message.conversation_id)
        current = _load(jobs)
        if current is None:
            return
        if not _ai_enabled(current):
            _finish(jobs, "received")
            return
        if job.kind == "audio" or (settings.YCLOUD_MEDIA_VISION_MODEL and job.kind in {"image", "sticker", "video", "gif"}):
            from apps.billing.entitlements import EntitlementMetrics, assert_entitlement_allows
            from apps.billing.models import UsageCounter
            from apps.billing.usage import increment_usage
            from apps.bots.safety_state import reserve_call

            conversation = current.message.conversation
            assert_entitlement_allows(conversation.business, EntitlementMetrics.AI_REQUESTS)
            if not reserve_call(conversation=conversation, stage="inbound_media"):
                _finish(jobs, "received")
                return
            increment_usage(conversation.business, UsageCounter.Metrics.AI_REQUESTS)
        with open_clean_attachment(attachment) as source:
            text = extract(job.kind, current.descriptor.get("mime", attachment.content_type), attachment.original_name, source.read())
        current = _load(jobs)
        if current and _ai_enabled(current):
            _finish(jobs, "ready", text)
        else:
            _finish(jobs, "received")
    except ExtractionError as exc:
        _finish(jobs, exc.state)
    except (FileQuarantined, client.YCloudError, ValidationError, OSError) as exc:
        retryable = isinstance(exc, (OSError, FileQuarantined)) or getattr(exc, "retryable", False)
        if retryable and job.attempts < 6:
            jobs.update(lease=None, due_at=now + timezone.timedelta(seconds=15 * 2 ** (job.attempts - 1)))
        elif job.state == "notify":
            jobs.update(state="failed", lease=None, descriptor={})
        else:
            _finish(jobs, "failed")


def process_due(limit=10):
    if not client.configured():
        return 0
    ids = list(YCloudInboundMedia.objects.filter(state__in=["pending", "notify"], due_at__lte=timezone.now())
               .order_by("due_at", "pk").values_list("pk", flat=True)[:limit])
    for job_id in ids:
        process_media(job_id)
    return len(ids)
