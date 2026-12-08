from django.conf import settings
from django.db.models import F, Max, Q, TextField, Value
from django.db.models.fields.json import KeyTextTransform
from django.db.models.functions import Coalesce, NullIf

from apps.integrations.models import BusinessConnector, BusinessEvent, ConnectorSyncRun
from apps.integrations.moysklad.base import MOYSKLAD_EVENT_TYPES, moysklad_connector_safe_config


PRODUCT = MOYSKLAD_EVENT_TYPES["product"]
STOCK = MOYSKLAD_EVENT_TYPES["stock"]
OWNED_CONFIG_KEYS = frozenset(("provider_account_id", "inventory_snapshots"))


def inventory_connection(business):
    return BusinessConnector.objects.filter(
        business=business, provider=BusinessConnector.Providers.MOYSKLAD,
    ).order_by(F("config_json__provider_account_id").desc(nulls_last=True), "pk").first()


def inventory_state(connector):
    if connector is None:
        return None
    config = moysklad_connector_safe_config(connector)
    snapshots = (connector.config_json or {}).get("inventory_snapshots") or {}
    stock_run = snapshots.get("stock") or {}
    product_run = snapshots.get("products") or {}
    latest = connector.sync_runs.filter(mode=ConnectorSyncRun.Modes.PULL).values("status", "error").first()
    return {
        "id": connector.pk,
        "enabled": settings.MOYSKLAD_ENABLED,
        "available": connector.status not in (BusinessConnector.Statuses.DISABLED, BusinessConnector.Statuses.DEFERRED),
        "stock_selected": "stock" in config["entities"],
        "token_saved": connector.credentials.filter(business_id=connector.business_id, key="access_token").exists(),
        "stock_synced_at": stock_run.get("synced_at"),
        "products_synced_at": product_run.get("synced_at"),
        "latest": latest if settings.MOYSKLAD_ENABLED else None,
    }


def inventory_rows(connector, search=""):
    # Match the active full import in the DB. A failed import never advances these pointers.
    live_products = Q(event_type=PRODUCT, payload_json__inventory_run=F("connector__config_json__inventory_snapshots__products__run"))
    live_stock = Q(event_type=STOCK, payload_json__inventory_run=F("connector__config_json__inventory_snapshots__stock__run"))
    rows = BusinessEvent.objects.filter(
        live_products | live_stock, business_id=connector.business_id, connector_id=connector.pk,
        source=BusinessConnector.Providers.MOYSKLAD,
    ).exclude(external_id="").order_by().values("external_id")
    product = Q(event_type=PRODUCT)
    stock = Q(event_type=STOCK)
    json_null = Value("null", output_field=TextField())
    rows = rows.annotate(
        name=Coalesce(Max(KeyTextTransform("name", "payload_json"), filter=product), Max(KeyTextTransform("name", "payload_json"), filter=stock)),
        sku=Coalesce(
            Max(KeyTextTransform("sku", "payload_json"), filter=product & ~Q(payload_json__sku="")),
            Max(KeyTextTransform("sku", "payload_json"), filter=stock),
        ),
        archived=Max(KeyTextTransform("archived", "payload_json"), filter=product),
        quantity=NullIf(Max(KeyTextTransform("quantity", "payload_json"), filter=stock), json_null),
        reserve=NullIf(Max(KeyTextTransform("reserve", "payload_json"), filter=stock), json_null),
        available=NullIf(Max(KeyTextTransform("available", "payload_json"), filter=stock), json_null),
    ).filter(Q(archived__isnull=True) | ~Q(archived="true"))
    if search:
        rows = rows.annotate(
            name_key=Coalesce(Max(KeyTextTransform("inventory_name_key", "payload_json"), filter=product),
                              Max(KeyTextTransform("inventory_name_key", "payload_json"), filter=stock)),
            sku_key=Coalesce(Max(KeyTextTransform("inventory_sku_key", "payload_json"), filter=product & ~Q(payload_json__sku="")),
                             Max(KeyTextTransform("inventory_sku_key", "payload_json"), filter=stock)),
        ).filter(Q(name_key__contains=search.casefold()) | Q(sku_key__contains=search.casefold()))
    return rows.values("external_id", "name", "sku", "quantity", "reserve", "available").order_by("name", "external_id")
