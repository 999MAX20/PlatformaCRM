"""Read-only local operator check. Do not expose per-customer data in monitoring."""
import json

from django.core.management.base import BaseCommand, CommandError
from django.db.models import Count, Min, Q
from django.utils import timezone

from apps.ai_core.inbox_recovery import STALE_AFTER
from apps.ai_core.models import AgentTurn
from apps.bots.models import BotMessage, InboundMessageBatch
from apps.core.inbox_scheduler import scheduler_health
from apps.integrations.ycloud.models import YCloudDispatch, YCloudEvent, YCloudInboundMedia
from apps.scheduling.models import Appointment


def backlog_summary():
    now = timezone.now()

    def queue(rows, started, due):
        summary = rows.aggregate(total=Count("pk"), due=Count("pk", filter=Q(**{f"{due}__lte": now})),
                                 oldest=Min(started))
        oldest = summary.pop("oldest")
        summary["oldest_seconds"] = max(0, int((now - oldest).total_seconds())) if oldest else None
        return summary

    def counts(rows, field):
        return dict(rows.order_by().values_list(field).annotate(n=Count("pk")))

    events = YCloudEvent.objects.filter(status="pending")
    media = YCloudInboundMedia.objects.filter(state__in=("pending", "notify"))
    batches = InboundMessageBatch.objects.filter(pending=True)
    interrupted = AgentTurn.objects.filter(
        Q(status="preparing") | Q(status="failed", error_code="inbox_interrupted"),
        mode="inbox", updated_at__lt=now - STALE_AFTER, conversation__inbox_conversation__isnull=False,
    )
    # Aggregate snapshots for reconciliation, not proof of individual delivery.
    return {
        "observed_at": now.isoformat(),
        "events": queue(events, "created_at", "next_attempt_at"),
        "event_kinds": counts(events, "kind"),
        "event_retries": counts(events.exclude(error_code=""), "error_code"),
        "event_failures": counts(YCloudEvent.objects.filter(status="failed"), "error_code"),
        "awaiting_reply": events.filter(payload__has_key="inbox_reply").count(),
        "reconciled": counts(YCloudEvent.objects.filter(status="processed", error_code__startswith="inbox_"), "error_code"),
        "media": queue(media, "message__created_at", "due_at"),
        "media_states": counts(media, "state"),
        "batches": queue(batches, "started_at", "due_at"),
        "interrupted": interrupted.count(),
        "dispatch_states": counts(YCloudDispatch.objects.all(), "state"),
        "staff_outbound": BotMessage.objects.filter(direction="outbound", sender_type="manager").count(),
        "inbox_appointments": Appointment.objects.filter(source_conversation__isnull=False).count(),
    }


class Command(BaseCommand):
    help = "Check restricted Beat publications and worker completions independently of HTTP readiness."

    def add_arguments(self, parser):
        parser.add_argument("--backlog-only", action="store_true", help="Report queue counts without checking liveness.")

    def handle(self, *args, **options):
        if options["backlog_only"]:
            self.stdout.write(json.dumps(backlog_summary(), sort_keys=True))
            return
        report = scheduler_health()
        self.stdout.write(json.dumps(report, sort_keys=True))
        if report["status"] != "healthy":
            raise CommandError("Inbox scheduler or worker observations missing or stale.")
