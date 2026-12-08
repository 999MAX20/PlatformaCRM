"""Disposable browser backend with an explicit fake ClamD, never a production mode."""
from datetime import datetime, timezone
import base64
import os
from pathlib import Path
import secrets
import socketserver
import struct
import sys
import threading
import time

ROOT = Path(__file__).resolve().parents[2]
sys.path.insert(0, str(ROOT))
from scripts.browser_test_runtime import configure_browser_runtime

configure_browser_runtime()


def receive(sock, length):
    result = b""
    while len(result) < length:
        chunk = sock.recv(length - len(result))
        if not chunk:
            raise EOFError()
        result += chunk
    return result


class FakeClamd(socketserver.BaseRequestHandler):
    def handle(self):
        self.request.settimeout(10)
        command = b""
        while not command.endswith(b"\0"):
            command += receive(self.request, 1)
        if command == b"zVERSION\0":
            stamp = datetime.now(timezone.utc).strftime("%a %b %d %H:%M:%S %Y")
            self.request.sendall(f"ClamAV 1.5.4/1/{stamp}\0".encode("ascii"))
            return
        assert command == b"zINSTREAM\0"
        content = bytearray()
        while size := struct.unpack("!I", receive(self.request, 4))[0]:
            assert len(content) + size <= 10 * 1024 * 1024
            content.extend(receive(self.request, size))
        # Harmless markers exclusively in disposable E2E fixture data.
        if b"E2E_SCAN_DELAY" in content:
            time.sleep(3)
        if b"E2E_SCAN_ERROR" in content:
            reply = b"stream: fixture unavailable ERROR\0"
        elif b"E2E_SCAN_BLOCK" in content:
            reply = b"stream: Test.Fixture FOUND\0"
        else:
            reply = b"stream: OK\0"
        self.request.sendall(reply)


scanner = socketserver.ThreadingTCPServer(("127.0.0.1", 0), FakeClamd)
scanner.daemon_threads = True
os.environ["CLAMD_HOST"] = "127.0.0.1"
os.environ["CLAMD_PORT"] = str(scanner.server_address[1])
os.environ.setdefault("DJANGO_SETTINGS_MODULE", "config.settings")
import django
django.setup()
from django.conf import settings

if not settings.MEDICAL_DATA_KEYS:
    settings.MEDICAL_DATA_ACTIVE_KEY_ID = "browser-test"
    settings.MEDICAL_DATA_KEYS = {"browser-test": base64.urlsafe_b64encode(secrets.token_bytes(32)).decode("ascii")}

# Explicit provider fixtures for the Test Chat walkthrough, scoped to its
# synthetic prompts and this disposable process.
from apps.ai_core import services as ai_services
from apps.ai_core.ai_client import AIClientError, AIClientResult

browser_generate_text = ai_services.generate_text


def generate_browser_text(prompt, **kwargs):
    if kwargs.get("prompt_type") == "conversation_qualification":
        customer_context = " ".join(message["content"] for message in prompt.messages)
        if "e2e-preview-model-outage" in customer_context:
            raise AIClientError(code="provider_timeout")
        intent = ("appointment_request" if "e2e-preview-booking" in customer_context
                  else "price_question" if "e2e-preview-price" in customer_context else None)
        if intent:
            return AIClientResult(
                f'{{"intent":"{intent}","request_kind":"business","confidence":0.99,'
                '"summary":"Preview fixture","requires_human_review":false}',
                "browser-fixture", is_mock=True,
            )
    return browser_generate_text(prompt, **kwargs)


ai_services.generate_text = generate_browser_text

# This file already asserts a disposable quality-gate database above. Never a runtime provider.
if os.environ.get("E2E_BILLING_COMMERCE") == "1":
    from dataclasses import replace
    from apps.billing.tests_commerce import FakeCard
    class IsolatedCard(FakeCard):
        def lookup(self, *, attempt_id):
            return replace(super().lookup(attempt_id=attempt_id), status="confirmed")
    settings.BILLING_COMMERCE_ENABLED = True
    settings.BILLING_CARD_ADAPTER = IsolatedCard()
from django.core.management import call_command
from django.db import close_old_connections, OperationalError
from apps.core.file_scanning import scan_due_attachments

stop = threading.Event()
def worker():
    while not stop.wait(1):
        close_old_connections()
        try:
            scan_due_attachments(10)
        except OperationalError:
            # SQLite write contention: the durable lease will be retried.
            pass
        finally:
            close_old_connections()

threading.Thread(target=scanner.serve_forever, daemon=True).start()
threading.Thread(target=worker, daemon=True).start()
try:
    call_command("runserver", f"127.0.0.1:{os.environ['E2E_DJANGO_PORT']}", use_reloader=False)
finally:
    stop.set()
    scanner.shutdown()
    scanner.server_close()
