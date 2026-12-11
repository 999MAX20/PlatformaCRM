from datetime import datetime, time, timedelta
from zoneinfo import ZoneInfo

from django.db.models import OuterRef, Q, Subquery
from django.utils import timezone

from apps.branches.access import has_all_branch_access
from apps.businesses.access import Actions, Resources, assert_can
from apps.core.crm_read_scope import readable_queryset
from apps.outreach.models import OutreachCampaign, OutreachRecipient
from apps.scheduling.models import Appointment


def restrict_campaigns_for_branch_access(queryset, actor, limited_business_ids):
    return queryset.exclude(Q(business_id__in=limited_business_ids, workspace__isnull=False) & ~Q(created_by=actor))


def _latest_event_in_range(clients, events, *, field, bounds, business):
    start, end = bounds
    zone = ZoneInfo(business.timezone or "UTC")
    latest = events.order_by(f"-{field}", "-pk").values(field)[:1]
    # Find the latest event independently of the date range, then test its date.
    alias = f"last_audience_{field}"
    clients = clients.alias(**{alias: Subquery(latest)})
    if start:
        clients = clients.filter(**{f"{alias}__gte": datetime.combine(start, time.min, zone)})
    if end:
        clients = clients.filter(**{f"{alias}__lt": datetime.combine(end + timedelta(days=1), time.min, zone)})
    return clients


def filter_by_history(clients, visits, *, business, actor, filters):
    if bounds := filters.get("last_visit"):
        assert_can(actor, business, Resources.APPOINTMENTS, Actions.VIEW)
        completed = readable_queryset(visits, actor=actor, business=business, resource=Resources.APPOINTMENTS).filter(
            status=Appointment.Statuses.COMPLETED, start_at__lte=timezone.now(),
        )
        clients = _latest_event_in_range(clients, completed, field="start_at", bounds=bounds, business=business)
    if bounds := filters.get("last_campaign"):
        campaigns = readable_queryset(OutreachCampaign.objects.all(), actor=actor, business=business, resource=Resources.NOTIFICATIONS)
        campaigns = campaigns.filter(channel=OutreachCampaign.Channels.WHATSAPP)
        if not has_all_branch_access(actor, business):
            campaigns = restrict_campaigns_for_branch_access(campaigns, actor, [business.pk])
        sent = OutreachRecipient.objects.filter(
            business=business, campaign__in=campaigns, client_id=OuterRef("pk"),
            status=OutreachRecipient.Statuses.SENT, sent_at__isnull=False,
        )
        clients = _latest_event_in_range(clients, sent, field="sent_at", bounds=bounds, business=business)
    return clients
