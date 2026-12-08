"""Read-only direct transport for operator-approved 1C publications."""
import json
from time import monotonic
from urllib.parse import quote, urlsplit
from uuid import UUID

import requests

from .base import OneCReadError


class DirectOData:
    def __init__(self, base_url, *, allowed_hosts, auth=None):
        try:
            target = urlsplit(base_url)
            valid = (
                target.scheme == "https" and target.hostname in allowed_hosts
                and target.username is None and target.password is None and target.port in (None, 443)
                and not target.query and not target.fragment and "\\" not in base_url
                and target.path.rstrip("/").endswith("/odata/standard.odata")
            )
        except ValueError:
            valid = False
        if not valid:
            raise OneCReadError("publication_not_allowed")
        self._base_url = base_url.rstrip("/")
        self._auth = auth

    def metadata(self):
        return self._get("$metadata", accept="application/xml", limit=8 * 1024 * 1024)

    def sample(self, entity, *, fields, limit, scope_filter):
        if not entity.isidentifier() or not fields or not 1 <= limit <= 10 or any(not field.isidentifier() for field in fields):
            raise OneCReadError("invalid_query")
        params = {"$format": "json", "$top": limit, "$select": ",".join(fields)}
        if scope_filter:
            field, guid = scope_filter
            if not field.isidentifier():
                raise OneCReadError("invalid_query")
            try:
                guid = UUID(str(guid))
            except ValueError:
                raise OneCReadError("invalid_query") from None
            params["$filter"] = f"{field} eq guid'{guid}'"
        document = self._get(quote(entity), accept="application/json", limit=1024 * 1024, params=params)
        try:
            rows = json.loads(document)["value"]
        except (KeyError, TypeError, ValueError, UnicodeError):
            raise OneCReadError("unexpected_json") from None
        if not isinstance(rows, list) or len(rows) > limit or any(not isinstance(row, dict) for row in rows):
            raise OneCReadError("unexpected_json")
        return rows

    def _get(self, resource, *, accept, limit, params=None):
        deadline = monotonic() + 25
        try:
            with requests.Session() as session:
                session.trust_env = False
                with session.get(f"{self._base_url}/{resource}", params=params, auth=self._auth,
                                 allow_redirects=False, stream=True, timeout=(5, 15),
                                 headers={"Accept": accept}) as response:
                    code = response.status_code
                    if code != 200:
                        error = {401: "credentials_required", 403: "rights_required", 404: "odata_not_found"}.get(code, "unexpected_http_status")
                        raise OneCReadError(error, status=code,
                            retryable=code in {408, 429, 500, 502, 503, 504})
                    content = bytearray()
                    for chunk in response.iter_content(32768):
                        if monotonic() > deadline:
                            raise OneCReadError("transport_unavailable", retryable=True)
                        content.extend(chunk)
                        if len(content) > limit:
                            raise OneCReadError("response_too_large")
                    return bytes(content)
        except requests.exceptions.SSLError:
            raise OneCReadError("invalid_tls") from None
        except UnicodeError:
            raise OneCReadError("unsupported_credential_encoding") from None
        except requests.RequestException:
            raise OneCReadError("transport_unavailable", retryable=True) from None
