"""Operational connector status and verified accounting coverage are separate."""
from django.db.models import Exists, OuterRef, Subquery

from apps.integrations.models import BusinessConnector, ConnectorSyncRun
from .financial_metrics import financial_report


OPERATIONAL_FILTERS = {
    "pending": {"pending_sync": True},
    "health_failed": {"health_status": ConnectorSyncRun.Statuses.FAILED},
    "sync_failed": {"latest_sync_status": ConnectorSyncRun.Statuses.FAILED},
    "no_sync": {"latest_sync_status__isnull": True},
}


def finance_sources(business, actor, *, start, end, provider, status, operation=None):
    history = ConnectorSyncRun.objects.filter(business=business, connector_id=OuterRef("pk"))
    health = history.filter(mode=ConnectorSyncRun.Modes.HEALTHCHECK).order_by("-created_at", "-pk")
    sync = history.exclude(mode=ConnectorSyncRun.Modes.HEALTHCHECK)
    last_sync = sync.order_by("-created_at", "-pk")
    successful = sync.filter(status=ConnectorSyncRun.Statuses.SUCCEEDED, finished_at__isnull=False).order_by("-finished_at", "-pk")
    source = BusinessConnector.objects.filter(business=business, capability=BusinessConnector.Capabilities.FINANCE)
    selected = (source.filter(pk=business.financial_connector_id).values_list("pk", flat=True).first()
                if business.financial_source_mode == "external" and business.financial_connector_id else None)
    scope = source
    if provider is not None:
        scope = scope.filter(provider=provider)
    if status is not None:
        scope = scope.filter(status=status)
    rows = scope.annotate(
        health_status=Subquery(health.values("status")[:1]),
        health_finished=Subquery(health.values("finished_at")[:1]),
        latest_sync_status=Subquery(last_sync.values("status")[:1]),
        last_successful_sync=Subquery(successful.values("finished_at")[:1]),
        pending_sync=Exists(sync.filter(status__in=(ConnectorSyncRun.Statuses.QUEUED, ConnectorSyncRun.Statuses.RUNNING))),
    ).order_by("provider", "name", "pk")
    if operation is not None:
        rows = rows.filter(**OPERATIONAL_FILTERS[operation])
    accounting = {"state": "manual" if business.financial_source_mode == "manual" else "unavailable",
                  "reason": None if business.financial_source_mode == "manual" else "no_source", "verified_at": None}
    if selected is not None:
        availability = financial_report(business, user=actor, start_date=start, end_date=end)
        accounting = {"state": availability["state"], "reason": availability["reason"],
                      "verified_at": availability["last_successful_sync_at"]}
    return {
        "selected_connector": selected,
        "source_mode": business.financial_source_mode,
        "accounting": accounting,
        "rows": [{
            "id": row.pk, "name": row.name, "provider": row.provider, "status": row.status,
            "health_status": row.health_status, "health_at": row.health_finished.isoformat() if row.health_finished else None,
            "sync_status": row.latest_sync_status,
            "sync_at": row.last_successful_sync.isoformat() if row.last_successful_sync else None,
            "pending": row.pending_sync,
        } for row in rows],
        "providers": sorted(set(source.values_list("provider", flat=True))),
    }
