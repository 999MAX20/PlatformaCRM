import time
from datetime import timedelta

from django.conf import settings
from django.db import transaction
from django.db.models import Q
from django.utils import timezone
from rest_framework.exceptions import ValidationError

from apps.integrations.connectors import business_event_deduplication_key
from apps.integrations.models import BusinessConnector, BusinessEvent, ConnectorSyncRun
from apps.integrations.moysklad.base import (
    MOYSKLAD_EVENT_TYPES, SYNC_TIMEOUT_SECONDS, MoySkladAccessError, MoySkladError,
    fetch_moysklad_events, get_moysklad_access_token, moysklad_account_id, moysklad_connector_safe_config,
)
from apps.integrations.sanitization import SAFE_PROVIDER_FAILURE_DETAIL


RUN_STALE_AFTER = timedelta(minutes=5)
SYNC_INTERVAL = timedelta(hours=6)
ACTIVE_RUNS = (ConnectorSyncRun.Statuses.QUEUED, ConnectorSyncRun.Statuses.RUNNING)
INACTIVE_CONNECTORS = (BusinessConnector.Statuses.DISABLED, BusinessConnector.Statuses.DEFERRED)
INVENTORY_SECTIONS = {
    "products": MOYSKLAD_EVENT_TYPES["product"],
    "stock": MOYSKLAD_EVENT_TYPES["stock"],
}


def lock_connector(connector_id):
    return BusinessConnector.objects.select_for_update().get(pk=connector_id, provider=BusinessConnector.Providers.MOYSKLAD)


def configuration_version(connector):
    credential = connector.credentials.filter(business_id=connector.business_id, key="access_token").values_list("pk", "rotated_at").first()
    return connector.config_json, credential


@transaction.atomic
def queue_moysklad_sync(connector_id, *, scheduled=False):
    connector = lock_connector(connector_id)
    if connector.status in INACTIVE_CONNECTORS or not settings.MOYSKLAD_ENABLED:
        raise ValidationError("MoySklad synchronization is disabled.")
    if scheduled and (connector.next_sync_at is None or connector.next_sync_at > timezone.now()):
        return None
    if not configuration_version(connector)[1]:
        if scheduled:
            return None
        raise ValidationError("MoySklad access token is missing.")
    current = connector.sync_runs.filter(mode=ConnectorSyncRun.Modes.PULL, status__in=ACTIVE_RUNS).first()
    if current:
        return current
    return ConnectorSyncRun.objects.create(business_id=connector.business_id, connector=connector, mode=ConnectorSyncRun.Modes.PULL)


@transaction.atomic
def claim_run(run_id, connector_id):
    connector = lock_connector(connector_id)
    run = connector.sync_runs.get(pk=run_id, mode=ConnectorSyncRun.Modes.PULL)
    now = timezone.now()
    if run.status == ConnectorSyncRun.Statuses.RUNNING and run.started_at and run.started_at > now - RUN_STALE_AFTER:
        return None
    if run.status not in ACTIVE_RUNS:
        return None
    if not settings.MOYSKLAD_ENABLED or connector.status in INACTIVE_CONNECTORS:
        run.status = ConnectorSyncRun.Statuses.DEFERRED
        run.finished_at = now
        run.save(update_fields=["status", "finished_at"])
        return None
    run.status = ConnectorSyncRun.Statuses.RUNNING
    run.started_at = now
    run.save(update_fields=["status", "started_at"])
    return connector, now, configuration_version(connector)


@transaction.atomic
def finish_run(run_id, connector_id, started_at, configuration, *, events=(), account_id="", error="", retry=True):
    connector = lock_connector(connector_id)
    run = connector.sync_runs.get(pk=run_id)
    if run.status != ConnectorSyncRun.Statuses.RUNNING or run.started_at != started_at:
        return
    now = timezone.now()
    if connector.status in INACTIVE_CONNECTORS or configuration_version(connector) != configuration:
        run.status = ConnectorSyncRun.Statuses.DEFERRED
    elif error:
        run.status = ConnectorSyncRun.Statuses.FAILED
        connector.status = BusinessConnector.Statuses.FAILED
        connector.last_error = error
        connector.next_sync_at = now + timedelta(minutes=15) if retry else None
    else:
        inventory = dict((connector.config_json or {}).get("inventory_snapshots") or {})
        sections = moysklad_connector_safe_config(connector)["entities"]
        for section in INVENTORY_SECTIONS:
            if section in sections:
                inventory[section] = {"run": str(run.pk), "synced_at": now.isoformat()}
        upsert_events(connector, events, now, run.pk)
        run.status = ConnectorSyncRun.Statuses.SUCCEEDED
        run.events_received = run.events_processed = len(events)
        connector.status = BusinessConnector.Statuses.CONNECTED
        connector.last_error = ""
        connector.connected_at = connector.connected_at or now
        connector.last_sync_at = now
        connector.next_sync_at = now + SYNC_INTERVAL
        connector.config_json = {
            **(connector.config_json or {}), "provider_account_id": account_id, "inventory_snapshots": inventory,
        }
    if run.status != ConnectorSyncRun.Statuses.DEFERRED:
        connector.save(update_fields=["status", "last_error", "connected_at", "last_sync_at", "next_sync_at", "config_json", "updated_at"])
    run.error = error if run.status == ConnectorSyncRun.Statuses.FAILED else ""
    run.finished_at = now
    run.save(update_fields=["status", "error", "finished_at", "events_received", "events_processed"])


def upsert_events(connector, events, now, run_id):
    snapshots = {}
    for event in events:
        key = business_event_deduplication_key(connector.provider, event.event_type, event.payload, event.external_id)
        payload = event.payload
        if event.event_type in INVENTORY_SECTIONS.values():
            payload = {
                **payload, "inventory_run": str(run_id),
                "inventory_name_key": str(payload.get("name") or "").casefold(),
                "inventory_sku_key": str(payload.get("sku") or "").casefold(),
            }
        snapshots[key] = BusinessEvent(
            business_id=connector.business_id, connector=connector, source=connector.provider,
            event_type=event.event_type, external_id=event.external_id, deduplication_key=key,
            payload_json=payload, occurred_at=now,
        )
    BusinessEvent.objects.bulk_create(
        list(snapshots.values()), batch_size=500, update_conflicts=True,
        unique_fields=["business", "source", "deduplication_key"], update_fields=["payload_json", "connector"],
    )


def process_moysklad_run(run_id):
    connector_id = ConnectorSyncRun.objects.filter(
        pk=run_id, mode=ConnectorSyncRun.Modes.PULL, connector__provider=BusinessConnector.Providers.MOYSKLAD,
    ).values_list("connector_id", flat=True).first()
    if not connector_id:
        return
    claim = claim_run(run_id, connector_id)
    if not claim:
        return
    connector, started_at, configuration = claim
    try:
        token = get_moysklad_access_token(connector)
        if not token:
            raise MoySkladAccessError("The access token was rejected or lacks permissions.")
        deadline = time.monotonic() + SYNC_TIMEOUT_SECONDS
        account_id = moysklad_account_id(token, deadline=deadline)
        if (connector.config_json or {}).get("provider_account_id", account_id) != account_id:
            raise MoySkladAccessError("This access token belongs to a different MoySklad account.")
        events = fetch_moysklad_events(connector, token=token, deadline=deadline)
    except MoySkladError as exc:
        finish_run(run_id, connector_id, started_at, configuration, error=str(exc), retry=not isinstance(exc, MoySkladAccessError))
    except (ValueError, ArithmeticError, TypeError, AttributeError):
        finish_run(run_id, connector_id, started_at, configuration, error=SAFE_PROVIDER_FAILURE_DETAIL)
    else:
        finish_run(run_id, connector_id, started_at, configuration, events=events, account_id=account_id)


def due_moysklad_runs():
    if not settings.MOYSKLAD_ENABLED:
        return []
    now = timezone.now()
    items = BusinessConnector.objects.filter(provider=BusinessConnector.Providers.MOYSKLAD, next_sync_at__lte=now).exclude(
        status__in=INACTIVE_CONNECTORS,
    ).filter(credentials__key="access_token").order_by("next_sync_at", "pk").values_list("pk", flat=True)[:20]
    for connector_id in list(items):
        try:
            queue_moysklad_sync(connector_id, scheduled=True)
        except (BusinessConnector.DoesNotExist, ValidationError):
            continue
    return list(ConnectorSyncRun.objects.filter(
        connector__provider=BusinessConnector.Providers.MOYSKLAD, mode=ConnectorSyncRun.Modes.PULL,
    ).filter(
        Q(status=ConnectorSyncRun.Statuses.QUEUED)
        | Q(status=ConnectorSyncRun.Statuses.RUNNING, started_at__lte=now - RUN_STALE_AFTER)
    ).order_by("created_at").values_list("pk", flat=True)[:20])
