"""Loopback devices for the isolated signing test only. No CRM routes and no real delivery."""

import base64
import hashlib
import json
import os
import re
import secrets
import subprocess
import tempfile
import threading
from datetime import datetime, timezone
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer
from pathlib import Path
from types import SimpleNamespace
from uuid import UUID


def now():
    return datetime.now(timezone.utc)


def checked_test_profile(config):
    # Only the SDK's synthetic GOST fixture can sign, never a key supplied by the browser.
    trust = json.loads(Path(config).read_text(encoding="utf-8-sig"))
    policy = Path(trust["policy"]).read_bytes()
    if (hashlib.sha256(policy).hexdigest() != trust["policy_sha256"]
            or not re.search(rb"(?m)^profile=TEST\r?$", policy)
            or not re.fullmatch(r"[0-9]{12}", trust["iin"])):
        raise ValueError("A pinned TEST trust profile is required.")
    return trust


def sign_test_pdf(trust, pdf):
    sdk = Path(trust["sdk"])
    instructions = (sdk / "Keys and Certs/Gost2015/README.txt").read_text(encoding="utf-8-sig")
    password = re.search(r"сертификатам:\s*(\S+)", instructions)
    if not password:
        raise ValueError("The synthetic key fixture is unavailable.")
    with tempfile.TemporaryDirectory(prefix="medical-sdk-fixture-") as work:
        source, result = Path(work) / "document.pdf", Path(work) / "signature.cms"
        source.write_bytes(pdf)
        subprocess.run([
            trust["java"], "-cp", trust["classpath"], "NcaIdentityFixtures", str(sdk),
            str(Path(trust["policy"]).parent), "sign", str(source), str(result), "valid",
        ], env=os.environ | {"NCA_TEST_KEY_PASSWORD": password[1]}, cwd=work, timeout=55,
            stdout=subprocess.DEVNULL, stderr=subprocess.DEVNULL, check=True)
        return base64.b64encode(result.read_bytes()).decode("ascii")


class LocalDevices(ThreadingHTTPServer):
    def __init__(self, trust, frontend):
        super().__init__(("127.0.0.1", 0), Handler)
        self.trust = trust
        self.frontend = frontend
        self.origin = f"http://127.0.0.1:{self.server_port}"
        self.gateway_key = secrets.token_urlsafe(32)
        self.phone_key = secrets.token_urlsafe(32)
        self.sms_key = secrets.token_urlsafe(32)
        self.lock = threading.Lock()
        self.messages = []
        self.sessions = {}
        self.allowed = set()
        self.signed_count = 0

    def receive(self, url, *, json, timeout, allow_redirects):
        text = json["mes"]
        link = re.fullmatch(r"PlatformaCRM: dokument dlya podpisaniya: " + re.escape(self.frontend)
                            + r"/medical-signing#(?:egov\.)?[a-zA-Z0-9_-]{43}", text)
        code = re.fullmatch(r"PlatformaCRM: kod podtverzhdeniya [0-9]{6}", text)
        if not (url == "https://smsc.kz/rest/send/" and json["phones"] == "+77015550101"
                and json["apikey"] == self.sms_key and json["maxsms"] == 1 and not allow_redirects
                and ((link and json["valid"] == "00:20") or (code and json["valid"] == "00:05"))):
            raise ValueError("Unexpected test transport payload")
        with self.lock:
            self.messages.append(text)
            number = len(self.messages)
        return SimpleNamespace(status_code=200, json=lambda: {"id": str(number)})


class Handler(BaseHTTPRequestHandler):
    def log_message(self, *args):
        pass  # A launch path is confidential.

    def reply(self, status, payload, *, html=False):
        body = (payload if html else json.dumps(payload)).encode()
        self.send_response(status)
        self.send_header("Content-Type", "text/html; charset=utf-8" if html else "application/json")
        self.send_header("Content-Length", str(len(body)))
        self.send_header("Cache-Control", "no-store, private")
        self.send_header("Content-Security-Policy", "default-src 'none'; style-src 'unsafe-inline'; "
                         "frame-ancestors 'none'; form-action 'self'; base-uri 'none'")
        self.send_header("Referrer-Policy", "strict-origin")
        self.end_headers()
        self.wfile.write(body)

    def authorized(self, secret):
        return secrets.compare_digest(self.headers.get("Authorization", ""), "Bearer " + secret)

    def handle_request(self):
        server = self.server
        if self.headers.get("Host") != server.origin.split("//")[1]:
            return self.reply(403, {})
        if self.command == "GET" and self.path == "/inbox" and self.authorized(server.phone_key):
            with server.lock:
                return self.reply(200, list(server.messages))
        launch = re.fullmatch(r"/launch/([A-Za-z0-9_-]{43})", self.path)
        if launch and self.command in {"GET", "POST"}:
            return self.launch(launch[1])
        match = re.fullmatch(r"/v1/egov/sessions/([0-9a-f-]{36})", self.path)
        if not match or not self.authorized(server.gateway_key):
            return self.reply(403, {})
        try:
            key = str(UUID(match[1]))
            size = int(self.headers.get("Content-Length", "0"))
            if not 0 <= size <= 140_000:
                return self.reply(413, {})
            data = json.loads(self.rfile.read(size)) if size else {}
            with server.lock:
                item = server.sessions.get(key)
                if self.command == "PUT":
                    raw = base64.b64decode(data["documentBase64"], validate=True)
                    digest = hashlib.sha256(raw).hexdigest()
                    deadline = datetime.fromisoformat(data["expiresAt"])
                    if (digest not in server.allowed or digest != data["documentSha256"]
                            or data["method"] != "EGOV_QR" or data["mimeType"] != "application/pdf"
                            or not 0 < (deadline - now()).total_seconds() <= 601):
                        return self.reply(400, {})
                    if item is None:
                        item = {"state": "pending", "pdf": raw, "hash": digest, "expires": deadline,
                                "token": secrets.token_urlsafe(32)}
                        server.sessions[key] = item
                if not item and self.command == "DELETE" and data.get("documentSha256") in server.allowed:
                    # A lost or delayed PUT must never resurrect a cancelled UUID.
                    item = {"state": "cancelled", "hash": data["documentSha256"], "expires": now(), "token": ""}
                    server.sessions[key] = item
                if not item:
                    return self.reply(404, {})
                if data and item["hash"] != data["documentSha256"]:
                    return self.reply(409, {})
                if self.command == "DELETE":
                    item.update(state="cancelled", pdf=None, cms=None)
                if item["expires"] <= now() and item["state"] == "pending":
                    item.update(state="expired", pdf=None)
                result = {"sessionId": key, "documentSha256": item["hash"], "status": item["state"]}
                if item["state"] == "pending":
                    result["launchUrl"] = server.origin + "/launch/" + item["token"]
                if item["state"] == "signed":
                    result["cmsBase64"] = item["cms"]
                return self.reply(200, result)
        except (KeyError, ValueError, TypeError):
            self.reply(400, {})

    do_PUT = do_DELETE = do_GET = do_POST = handle_request

    def screen(self, confirmed):
        title = "Подпись подготовлена" if confirmed else "Подтвердите действие"
        note = ("Вернитесь к документу. CRM проверит подпись и обновит статус."
                if confirmed else "Будет создана учебная подпись только для открытого PDF. Данные останутся на этом компьютере.")
        form = "" if confirmed else "<form method='post'><button>Подписать учебный PDF</button></form>"
        self.reply(200, f"""<!doctype html><html lang="ru"><meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1">
<title>Учебное подписание</title><style>
body{{font:16px/1.45 system-ui,sans-serif;background:#f5f8f7;color:#182320;margin:0}}
main{{margin:12vh auto;max-width:25rem;padding:24px}} h1{{font-size:1.5rem;line-height:1.2}}
button{{background:#007356;color:white;border:0;border-radius:9px;padding:12px 18px;cursor:pointer;font:inherit}}
</style><main><strong>PlatformaCRM · Локальный имитатор eGov Mobile</strong>
<h1>{title}</h1><p>{note}</p>{form}</main></html>""", html=True)

    def launch(self, token):
        server = self.server
        with server.lock:
            item = next((s for s in server.sessions.values() if secrets.compare_digest(token, s["token"])), None)
            if not item or item["state"] not in {"pending", "signed"} or item["expires"] <= now():
                return self.reply(410, {})
            if self.command == "GET" or item["state"] == "signed":
                return self.screen(item["state"] == "signed")
            if self.headers.get("Origin") != server.origin or item.get("processing"):
                return self.reply(403, {})
            item["processing"] = True
            pdf = item["pdf"]
        try:
            cms = sign_test_pdf(server.trust, pdf)
            with server.lock:
                if item["state"] != "pending" or item["expires"] <= now():
                    return self.reply(410, {})
                item.update(state="signed", cms=cms, pdf=None)
                server.signed_count += 1
            return self.screen(True)
        except (OSError, subprocess.SubprocessError, ValueError):
            return self.reply(503, {})
        finally:
            with server.lock:
                item["processing"] = False
