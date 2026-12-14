"""Client for the local Platforma eGov signing gateway contract."""

import base64
import json
import re
from dataclasses import dataclass
from http.client import HTTPException
from urllib.error import URLError
from urllib.parse import urlsplit
from urllib.request import HTTPRedirectHandler, ProxyHandler, Request, build_opener

from django.conf import settings

from apps.core.domain_errors import ProviderUnavailable
from .nca_document_signature import MAX_CMS_BYTES


class NoRedirect(HTTPRedirectHandler):
    def redirect_request(self, req, fp, code, msg, headers, newurl):
        return None


def _loopback_origin(url):
    if not isinstance(url, str) or not url or any(ord(char) <= 32 or char == "\\" for char in url):
        raise ValueError("Invalid gateway URL")
    parsed = urlsplit(url)
    if (parsed.scheme != "http" or parsed.hostname != "127.0.0.1" or not parsed.port
            or parsed.netloc != f"127.0.0.1:{parsed.port}"):
        raise ValueError("The pilot gateway must use loopback")
    return f"{parsed.scheme}://{parsed.netloc}", parsed


@dataclass(frozen=True)
class EgovSigningStatus:
    state: str
    launch_url: str = ""
    cms: bytes = b""


class EgovSigningGateway:
    def __init__(self):
        try:
            self.origin, parsed = _loopback_origin(settings.MEDICAL_EGOV_PILOT_GATEWAY_URL)
        except ValueError:
            raise ProviderUnavailable() from None
        self.token = settings.MEDICAL_EGOV_PILOT_GATEWAY_TOKEN
        if parsed.path not in {"", "/"} or parsed.query or parsed.fragment or not (
            24 <= len(self.token) <= 200 and self.token.isascii() and self.token.isprintable()
            and not any(char.isspace() for char in self.token)
        ):
            raise ProviderUnavailable()
        self.opener = build_opener(ProxyHandler({}), NoRedirect())

    def launch_url(self, value):
        origin, parsed = _loopback_origin(value)
        if (origin != self.origin or not re.fullmatch(r"/launch/[A-Za-z0-9_-]{1,180}", parsed.path)
                or len(value) > 1024 or parsed.query or parsed.fragment):
            raise ValueError("Invalid launch URL")
        return value

    def _status(self, method, session_id, sha256, payload=None):
        target = f"{self.origin}/v1/egov/sessions/{session_id}"
        request = Request(target, method=method, data=json.dumps(payload).encode() if payload is not None else None,
                          headers={"Accept": "application/json", "Content-Type": "application/json",
                                   "Authorization": f"Bearer {self.token}"})
        try:
            with self.opener.open(request, timeout=8) as response:
                limit = 4 * ((MAX_CMS_BYTES + 2) // 3) + 4096
                raw = response.read(limit + 1)
            if len(raw) > limit:
                raise ValueError("Gateway response too large")
            result = json.loads(raw)
            if (not isinstance(result, dict) or result.get("sessionId") != str(session_id)
                    or result.get("documentSha256") != sha256):
                raise ValueError("Unbound gateway response")
            state = result.get("status")
            if state == "pending":
                return EgovSigningStatus(state, launch_url=self.launch_url(result.get("launchUrl")))
            if state == "signed":
                cms = base64.b64decode(result["cmsBase64"], validate=True)
                if not 0 < len(cms) <= MAX_CMS_BYTES:
                    raise ValueError("Invalid CMS size")
                return EgovSigningStatus(state, cms=cms)
            if state in {"cancelled", "expired"}:
                return EgovSigningStatus(state)
            raise ValueError("Unknown gateway status")
        except (OSError, HTTPException, URLError, ValueError, TypeError, KeyError, RecursionError):
            raise ProviderUnavailable() from None

    def start(self, session_id, sha256, pdf, expires_at):
        return self._status("PUT", session_id, sha256, {
            "documentSha256": sha256, "expiresAt": expires_at.isoformat(),
            "method": "EGOV_QR", "mimeType": "application/pdf",
            "documentBase64": base64.b64encode(pdf).decode("ascii"),
        })

    def read(self, session_id, sha256):
        return self._status("GET", session_id, sha256)

    def cancel(self, session_id, sha256):
        result = self._status("DELETE", session_id, sha256, {"documentSha256": sha256})
        if result.state not in {"cancelled", "expired"}:
            raise ProviderUnavailable()
