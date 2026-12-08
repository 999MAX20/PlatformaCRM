from dataclasses import dataclass
from decimal import Decimal
import json
import logging
import time
from urllib.error import HTTPError, URLError
from urllib import parse, request as urllib_request
from uuid import UUID

from django.conf import settings
from django.utils import timezone

from apps.core.production_rules import is_safe_public_https_url
from apps.integrations.credential_encryption import ConnectorCredentialError, decrypt_connector_credential
from apps.integrations.models import ConnectorSyncRun
from apps.integrations.sanitization import SAFE_PROVIDER_FAILURE_DETAIL, sanitize_error_text


logger = logging.getLogger(__name__)


MOYSKLAD_EVENT_TYPES = {
    "product": "moysklad_product_imported",
    "stock": "moysklad_stock_imported",
    "sale": "moysklad_sale_imported",
    "client": "moysklad_client_imported",
}

MOYSKLAD_SUPPORTED_ENTITIES = ("products", "stock", "sales", "clients")
MAX_PAGES = 200
MAX_RESPONSE_BYTES = 5 * 1024 * 1024
SYNC_TIMEOUT_SECONDS = 110


class MoySkladError(Exception):
    pass


class MoySkladAccessError(MoySkladError):
    pass


class NoRedirects(urllib_request.HTTPRedirectHandler):
    def redirect_request(self, req, fp, code, msg, headers, newurl):
        return None


@dataclass(frozen=True)
class MoySkladReadOnlyEvent:
    event_type: str
    external_id: str
    payload: dict


def get_moysklad_access_token(connector):
    credential = connector.credentials.filter(business_id=connector.business_id, key="access_token").first()
    if credential:
        try:
            return decrypt_connector_credential(credential)
        except ConnectorCredentialError:
            pass
    return ""


def moysklad_account_id(token, *, deadline=None):
    payload = fetch_moysklad_json("context/employee", token, deadline=deadline)
    try:
        return str(UUID(str(payload.get("accountId"))))
    except ValueError:
        raise MoySkladError("The provider returned no account identifier.") from None


def moysklad_connector_safe_config(connector):
    config = connector.config_json or {}
    entities = config.get("entities") or list(MOYSKLAD_SUPPORTED_ENTITIES)
    if not isinstance(entities, list):
        entities = list(MOYSKLAD_SUPPORTED_ENTITIES)
    entities = [entity for entity in entities if entity in MOYSKLAD_SUPPORTED_ENTITIES]
    return {
        "entities": entities or list(MOYSKLAD_SUPPORTED_ENTITIES),
        "page_size": min(int(config.get("page_size") or 50), 100),
        "read_only": True,
    }


def validate_moysklad_credentials(connector):
    token = get_moysklad_access_token(connector)
    if not token:
        return {"ok": False, "mock": False, "reason": "MoySklad access token is missing."}
    if not settings.MOYSKLAD_ENABLED:
        return {"ok": True, "mock": True, "reason": "MoySklad disabled; token is stored for local real-test activation."}
    try:
        account_id = moysklad_account_id(token)
        if (connector.config_json or {}).get("provider_account_id", account_id) != account_id:
            raise MoySkladAccessError("This access token belongs to a different MoySklad account.")
    except MoySkladError as exc:
        return {"ok": False, "mock": False, "reason": str(exc)}
    return {"ok": True, "mock": False}


def sync_moysklad(connector):
    run = ConnectorSyncRun.objects.create(
        business=connector.business,
        connector=connector,
        mode=ConnectorSyncRun.Modes.PULL,
        status=ConnectorSyncRun.Statuses.RUNNING,
        started_at=timezone.now(),
    )
    try:
        if settings.MOYSKLAD_ENABLED:
            events = fetch_moysklad_events(connector)
        else:
            from apps.integrations.moysklad.mock import build_moysklad_mock_events

            events = [
                MoySkladReadOnlyEvent(
                    event_type=item["event_type"],
                    external_id=item["external_id"],
                    payload=item["payload"],
                )
                for item in build_moysklad_mock_events(prefix=f"moysklad-local-{connector.id}")
            ]
        run.status = ConnectorSyncRun.Statuses.SUCCEEDED
        run.events_received = len(events)
        run.events_processed = len(events)
        run.finished_at = timezone.now()
        run.save(update_fields=["status", "events_received", "events_processed", "finished_at"])
        return {"ok": True, "mock": not settings.MOYSKLAD_ENABLED, "events": events, "run": run}
    except Exception as exc:
        logger.exception("integrations.moysklad.sync_failed", extra={"connector_id": connector.id})
        run.status = ConnectorSyncRun.Statuses.FAILED
        run.error = sanitize_error_text(exc)
        run.finished_at = timezone.now()
        run.save(update_fields=["status", "error", "finished_at"])
        return {"ok": False, "mock": False, "reason": SAFE_PROVIDER_FAILURE_DETAIL, "events": [], "run": run}


def fetch_moysklad_events(connector, *, token=None, deadline=None):
    token = token or get_moysklad_access_token(connector)
    if not token:
        raise MoySkladAccessError("The access token was rejected or lacks permissions.")
    config = moysklad_connector_safe_config(connector)
    deadline = deadline or time.monotonic() + SYNC_TIMEOUT_SECONDS
    events = []
    sources = {
        "products": ("entity/product", build_moysklad_product_events, {}),
        "stock": ("report/stock/all", build_moysklad_stock_events, {"stockMode": "all"}),
        "sales": ("entity/demand", build_moysklad_sale_events, {"expand": "agent"}),
        "clients": ("entity/counterparty", build_moysklad_client_events, {}),
    }
    for entity in dict.fromkeys(config["entities"]):
        path, build_events, filters = sources[entity]
        for page in fetch_moysklad_pages(path, token, config["page_size"], filters, deadline):
            for event in build_events(page):
                if not event.external_id:
                    raise MoySkladError("The provider returned a row without an identifier.")
                events.append(event)
    return events


def fetch_moysklad_pages(path, token, page_size, filters, deadline):
    offset = 0
    for _ in range(MAX_PAGES):
        params = {**filters, "limit": str(page_size), "offset": str(offset)}
        page = fetch_moysklad_json(path, token, params, deadline=deadline)
        rows = page.get("rows")
        meta = page.get("meta") or {}
        if not isinstance(rows, list) or not isinstance(meta, dict):
            raise MoySkladError("The provider returned an invalid collection.")
        yield page
        if not meta.get("nextHref"):
            return
        if not rows:
            raise MoySkladError("The provider returned an empty page with a continuation.")
        # Rebuild the request from known parameters so the token only goes to our configured API.
        offset += len(rows)
    raise MoySkladError("The result exceeded the current synchronization limit.")


def fetch_moysklad_json(path, token, params=None, *, deadline=None):
    base_url = str(settings.MOYSKLAD_API_BASE_URL or "").strip().rstrip("/")
    if not is_safe_public_https_url(base_url):
        raise ValueError("MOYSKLAD_API_BASE_URL must be a public HTTPS URL.")
    url = f"{base_url}/{path.lstrip('/')}"
    if params:
        url = f"{url}?{parse.urlencode(params)}"
    request = urllib_request.Request(
        url,
        headers={
            "Authorization": f"Bearer {token}",
            "Accept": "application/json;charset=utf-8",
            "Accept-Encoding": "gzip",
        },
        method="GET",
    )
    deadline = deadline or time.monotonic() + 25
    opener = urllib_request.build_opener(NoRedirects())
    for attempt in range(3):
        remaining = deadline - time.monotonic()
        if remaining <= 0:
            raise MoySkladError("The provider did not finish in time.")
        try:
            with opener.open(request, timeout=min(20, remaining)) as response:
                return read_moysklad_response(response)
        except HTTPError as exc:
            try:
                if exc.code in (401, 403):
                    raise MoySkladAccessError("The access token was rejected or lacks permissions.") from None
                if exc.code not in (429, 500, 502, 503, 504):
                    raise MoySkladError("The provider rejected the request.") from None
                delay = retry_delay(exc.headers, attempt)
            finally:
                exc.close()
        except (URLError, TimeoutError):
            delay = 2 ** attempt
        if attempt == 2 or time.monotonic() + delay >= deadline:
            raise MoySkladError("The provider is temporarily unavailable. Try again later.")
        time.sleep(delay)


def retry_delay(headers, attempt):
    try:
        return max(2 ** attempt, int(headers.get("X-Lognex-Retry-After", "0")) / 1000)
    except ValueError:
        return 2 ** attempt


def read_moysklad_response(response):
    from gzip import GzipFile

    try:
        if response.headers.get("Content-Encoding") == "gzip":
            with GzipFile(fileobj=response) as stream:
                raw = stream.read(MAX_RESPONSE_BYTES + 1)
        else:
            raw = response.read(MAX_RESPONSE_BYTES + 1)
        if len(raw) > MAX_RESPONSE_BYTES:
            raise MoySkladError("The provider response is too large.")
        payload = json.loads(raw)
    except (ValueError, OSError, EOFError):
        raise MoySkladError("The provider returned an unreadable response.") from None
    if not isinstance(payload, dict):
        raise MoySkladError("The provider returned an invalid response.")
    return payload


def build_moysklad_product_events(payload):
    events = []
    for item in payload.get("rows") or []:
        external_id = str(item.get("id") or "")
        events.append(
            MoySkladReadOnlyEvent(
                event_type=MOYSKLAD_EVENT_TYPES["product"],
                external_id=external_id,
                payload={
                    "product_id": external_id,
                    "name": item.get("name") or "",
                    "sku": item.get("article") or item.get("code") or "",
                    "code": item.get("code") or "",
                    "archived": bool(item.get("archived")),
                    "read_only": True,
                    "source": "moysklad",
                },
            )
        )
    return events


def build_moysklad_stock_events(payload):
    events = []
    for item in payload.get("rows") or []:
        meta = item.get("meta") or {}
        href = parse.urlsplit(str(meta.get("href") or "")).path.rstrip("/")
        external_id = str(item.get("assortmentId") or item.get("id") or (href.rsplit("/", 1)[-1] if href else ""))
        quantity = item.get("stock") if item.get("stock") is not None else item.get("quantity")
        available = item.get("available") if item.get("available") is not None else item.get("quantity")
        events.append(
            MoySkladReadOnlyEvent(
                event_type=MOYSKLAD_EVENT_TYPES["stock"],
                external_id=external_id,
                payload={
                    "assortment_id": external_id,
                    "name": item.get("name") or "",
                    "sku": item.get("article") or item.get("code") or "",
                    "quantity": normalize_moysklad_decimal(quantity),
                    "reserve": normalize_moysklad_decimal(item.get("reserve")),
                    "in_transit": normalize_moysklad_decimal(item.get("inTransit")),
                    "available": normalize_moysklad_decimal(available),
                    "read_only": True,
                    "source": "moysklad",
                },
            )
        )
    return events


def build_moysklad_sale_events(payload):
    events = []
    for item in payload.get("rows") or []:
        external_id = str(item.get("id") or "")
        agent = item.get("agent") or {}
        events.append(
            MoySkladReadOnlyEvent(
                event_type=MOYSKLAD_EVENT_TYPES["sale"],
                external_id=external_id,
                payload={
                    "sale_id": external_id,
                    "name": item.get("name") or "",
                    "amount": normalize_moysklad_minor_money(item.get("sum")),
                    "moment": item.get("moment") or "",
                    "applicable": bool(item.get("applicable")),
                    "client_name": agent.get("name") or "",
                    "read_only": True,
                    "source": "moysklad",
                },
            )
        )
    return events


def build_moysklad_client_events(payload):
    events = []
    for item in payload.get("rows") or []:
        external_id = str(item.get("id") or "")
        events.append(
            MoySkladReadOnlyEvent(
                event_type=MOYSKLAD_EVENT_TYPES["client"],
                external_id=external_id,
                payload={
                    "client_id": external_id,
                    "client_name": item.get("name") or "",
                    "phone": item.get("phone") or "",
                    "email": item.get("email") or "",
                    "read_only": True,
                    "source": "moysklad",
                },
            )
        )
    return events


def normalize_moysklad_decimal(value):
    if value in (None, ""):
        return None
    return str(Decimal(str(value)))


def normalize_moysklad_minor_money(value):
    if value in (None, ""):
        return "0"
    return str(Decimal(str(value)) / Decimal("100"))
