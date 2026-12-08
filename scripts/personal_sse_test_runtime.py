"""Explicit private SSE transport extension to the guarded browser runtime."""
import os
import re
from urllib.parse import urlsplit

from scripts.browser_test_runtime import configure_browser_runtime


def event_environment(environment):
    if "E2E_SSE_PORT" not in environment:
        return {}
    value = environment["E2E_SSE_PORT"]
    url = urlsplit(environment.get("NOTIFICATION_EVENTS_REDIS_URL", ""))
    namespace = environment.get("NOTIFICATION_EVENTS_NAMESPACE", "")
    reserved = {8000, 8001, 5173, 6379, int(environment["E2E_DJANGO_PORT"]), int(environment["E2E_FRONTEND_PORT"])}
    if (not value.isdecimal() or not 1024 <= int(value) <= 65535 or int(value) in reserved
            or url.scheme != "redis" or url.hostname != "127.0.0.1" or not url.port
            or not 1024 <= url.port <= 65535 or url.port in reserved | {int(value)}
            or url.username or url.password or url.path != "/0" or url.query or url.fragment
            or not re.fullmatch(r"personal-sse-gate:[a-f0-9]{32}", namespace)):
        raise RuntimeError("SSE browser evidence requires dedicated loopback ports and a private gate namespace.")
    return {"E2E_SSE_PORT": value, "NOTIFICATION_EVENTS_ENABLED": "True", "INBOX_EVENTS_ENABLED": "True",
            "NOTIFICATION_EVENTS_REDIS_URL": environment["NOTIFICATION_EVENTS_REDIS_URL"],
            "NOTIFICATION_EVENTS_NAMESPACE": namespace}


def configure_personal_sse_runtime():
    events = event_environment(dict(os.environ))
    configure_browser_runtime()  # Keeps disposable-DB and external-network guards.
    os.environ.update(events)
