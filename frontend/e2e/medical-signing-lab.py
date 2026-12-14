"""Exercise isolated, synthetic consent signing through the running local Vite UI."""

import argparse
import base64
import hashlib
import json
import os
import secrets
import shutil
import subprocess
import sys
import threading
from contextlib import contextmanager
from pathlib import Path
from types import SimpleNamespace
from unittest.mock import patch
from wsgiref.simple_server import make_server, WSGIRequestHandler

from medical_signing_phone import LocalDevices, checked_test_profile

ROOT = Path(__file__).resolve().parents[2]
sys.path.insert(0, str(ROOT))
FRONTEND = "http://127.0.0.1:5173"


def fixtures(trust, password, devices):
    from apps.core.file_scanning import scan_attachment
    from apps.core.tests_file_scanning import clean_result
    from apps.medical.common_template_services import save_common_template_draft
    from apps.medical.identity_crypto import encrypt_medical_value, iin_digest
    from apps.medical.tests_document_signing_pdf import DocumentSigningPDFTests as Source
    from apps.medical.tests_document_template_source import DocumentTemplateSourceTests
    from apps.medical.tests_encounter_services import PrimaryEncounterDraftTests
    from apps.medical.tests_document_rules import default_rule
    from apps.businesses.models import Business
    from apps.clients.models import Client
    from django.conf import settings

    if Business.objects.exists():
        raise RuntimeError("A new empty isolated database is required.")
    entry = SimpleNamespace()
    # Supply the fictitious name at registration, before the fixture verifies the record.
    create_client = Client.objects.create

    def new_client(**values):
        return create_client(**(values | {"full_name": "Данияр Серикович Алимов", "phone": "+77015550101"}))

    with patch.object(Client.objects, "create", side_effect=new_client):
        Source.setUpTestData.__func__(entry)
    entry.first.name = "Центральный"
    entry.first.save(update_fields=["name"])
    entry.business.name = "Стоматология «Тёплая улыбка»"
    entry.business.timezone = "Asia/Qyzylorda"
    entry.business.save(update_fields=["name", "timezone"])
    settings.MEDICAL_SYNTHETIC_SIGNING_BUSINESS_ID = entry.business.pk
    settings.MEDICAL_EGOV_PILOT_BUSINESS_ID = entry.business.pk
    entry.doctor.full_name = "Мадина Талгатовна Омарова"
    entry.doctor.set_password(password)
    entry.doctor.save(update_fields=["full_name", "password"])
    assert entry.patient.client.normalized_phone == "77015550101"
    entry.patient.iin_digest = iin_digest(trust["iin"], business_id=entry.business.pk)
    entry.patient.iin_encrypted = encrypt_medical_value(
        trust["iin"], business_id=entry.business.pk, subject_id=entry.patient.client_id, purpose="iin",
    )
    entry.patient.save(update_fields=["iin_digest", "iin_encrypted"])
    PrimaryEncounterDraftTests.setUp(entry)
    items = {}
    for method, subject in (("sms", "лечение кариеса"), ("egov", "местную анестезию")):
        title = "ИДС на " + subject
        body = ("УЧЕБНЫЙ ПРИМЕР. Только для локальной проверки.\n"
                "Мне разъяснили цель и порядок процедуры. Мне дали возможность задать вопросы.\n"
                "Я ознакомился с документом и подтверждаю согласие на " + subject + ".")
        entry.template, _ = save_common_template_draft(
            actor=entry.head, business_id=entry.business.pk, title=title,
            text=body, idempotency_key="consent-" + method,
        )
        DocumentTemplateSourceTests.approve(entry)
        Source.rules(entry, idempotency_key="rules-" + method, content={
            "name": title, "default": default_rule(signers=["patient_or_representative"]), "services": [],
        })
        entry.version = Source.save(entry, document_text=body, idempotency_key="document-" + method)
        for revision, state in ((1, "ready_for_review"), (2, "reviewed")):
            Source.change(entry, expected_state_revision=revision, target=state,
                          idempotency_key=f"review-{method}-{revision}")
        artifact, _ = Source.render(entry)
        with patch("apps.core.file_scanning.scan_stream", side_effect=clean_result):
            scan_attachment(artifact.attachment_id, entry.business.pk)
        artifact.attachment.refresh_from_db()
        assert artifact.attachment.scan_status == "clean" and artifact.attachment.scan_sha256 == artifact.sha256
        with artifact.attachment.file.open("rb") as stream:
            assert hashlib.sha256(stream.read()).hexdigest() == artifact.sha256
        devices.allowed.add(artifact.sha256)
        items[method] = dict(document=entry.version.document_id, version=entry.version.pk,
                             artifact=artifact.pk, title=title, sha=artifact.sha256)
    assert len(devices.allowed) == 2
    return dict(business=entry.business.pk, appointment=entry.appointment.pk, patient=entry.patient.pk,
                client=entry.patient.client_id, email=entry.doctor.email, **items)


def verify(items, devices):
    from apps.medical.egov_signing_models import MedicalEgovSigningAttempt
    from apps.medical.identity_crypto import decrypt_medical_value
    from apps.medical.models import MedicalDocumentFinalization, MedicalPatientSigningInvite, MedicalSigningSession
    from apps.medical.patient_signature_status import patient_signatures
    from apps.medical.signing_services import assert_signing_evidence

    sms, egov = items["sms"], items["egov"]
    ids = [sms["version"], egov["version"]]
    states = patient_signatures(items["business"], ids)
    assert [(states[key]["method"], states[key]["state"]) for key in ids] == [("sms", "signed"), ("egov", "signed")]
    assert not MedicalDocumentFinalization.objects.filter(version_id__in=ids).exists()
    session = MedicalSigningSession.objects.get(artifact_id=sms["artifact"], state="completed")
    assert_signing_evidence(session)
    assert session.events.filter(action="signed", actor_id__isnull=True).count() == 1
    invite = MedicalPatientSigningInvite.objects.get(session=session)
    assert invite.accepted_at and not invite.code_hash and invite.previewed
    assert session.artifact.sha256 == sms["sha"]
    attempt = MedicalEgovSigningAttempt.objects.get(artifact_id=egov["artifact"], state="signed")
    proof = json.loads(decrypt_medical_value(attempt.evidence_encrypted, business_id=items["business"],
                                             subject_id=attempt.pk.int, purpose="egov_cms"))
    assert proof["profile"] == "TEST" and proof["document_sha256"] == egov["sha"]
    assert proof["policy_sha256"] == devices.trust["policy_sha256"]
    assert proof["cms_sha256"] == hashlib.sha256(base64.b64decode(proof["cms"], validate=True)).hexdigest()
    assert not attempt.launch_encrypted and not attempt.invite_encrypted and devices.signed_count == 1
    print("PASS trusted TEST CMS, exact SHA-256 for both versions, one patient event, no finalization", flush=True)


@contextmanager
def running(server):
    thread = threading.Thread(target=server.serve_forever, daemon=True)
    thread.start()
    try:
        yield
    finally:
        server.shutdown()
        thread.join(timeout=10)
        server.server_close()


class SilentRequest(WSGIRequestHandler):
    def log_message(self, *args):
        pass


def lab(trust, output, practice):
    from scripts.browser_test_runtime import configure_browser_runtime
    configure_browser_runtime()  # Refuses ordinary databases and blocks external sockets.
    import django
    from django.conf import settings
    from django.core.management import call_command
    from django.core.wsgi import get_wsgi_application
    from django.db import connections
    from django.test import override_settings
    import requests
    django.setup()
    from apps.integrations.providers import smsc

    password = secrets.token_urlsafe(24) + "9Aa"
    directory = Path(settings.DATABASES["default"]["NAME"]).parent
    key = lambda: base64.urlsafe_b64encode(secrets.token_bytes(32)).decode("ascii")
    with LocalDevices(trust, FRONTEND) as devices, override_settings(
        ENVIRONMENT="test", ALLOWED_HOSTS=["127.0.0.1", "localhost"], FRONTEND_URL=FRONTEND,
        CSRF_TRUSTED_ORIGINS=[FRONTEND], CORS_ALLOWED_ORIGINS=[FRONTEND],
        MEDICAL_IDENTITY_INDEX_KEY=key(), MEDICAL_DATA_KEYS={"lab": key()}, MEDICAL_DATA_ACTIVE_KEY_ID="lab",
        MEDIA_ROOT=str(directory / "files"), USE_S3=False,
        MEDICAL_SYNTHETIC_SIGNING_ENABLED=True, MEDICAL_PATIENT_SMS_PILOT_ENABLED=True,
        MEDICAL_EGOV_PILOT_GATEWAY_URL=devices.origin, MEDICAL_EGOV_PILOT_GATEWAY_TOKEN=devices.gateway_key,
        MEDICAL_SMSC_API_KEY=devices.sms_key, MEDICAL_SMSC_SENDER="",
        NCA_IDENTITY_JAVA_PATH=trust["java"], NCA_IDENTITY_CLASSPATH=trust["classpath"],
        NCA_IDENTITY_POLICY_PATH=trust["policy"], NCA_IDENTITY_POLICY_SHA256=trust["policy_sha256"],
    ), patch.object(smsc, "requests", SimpleNamespace(post=devices.receive, RequestException=requests.RequestException)):
        try:
            call_command("migrate", verbosity=0, interactive=False)
            items = fixtures(trust, password, devices)
            print("PASS isolated fixtures, two different consent PDFs", flush=True)
            port = int(os.environ["E2E_DJANGO_PORT"])
            api = make_server("127.0.0.1", port, get_wsgi_application(), handler_class=SilentRequest)
            with running(devices), running(api):
                payload = json.dumps(dict(**items, base=FRONTEND, api=os.environ["E2E_API_BASE_URL"],
                    password=password, phone=devices.origin, deviceKey=devices.phone_key,
                    iin=trust["iin"], output=str(output), practice=practice), ensure_ascii=True)
                subprocess.run([shutil.which("node"), str(Path(__file__).with_suffix(".cjs"))],
                               cwd=ROOT / "frontend", input=payload.encode(), timeout=2100 if practice else 600, check=True)
                if not practice:
                    verify(items, devices)
        finally:
            connections.close_all()


def main():
    from scripts.codex_verify import isolated_runtime
    parser = argparse.ArgumentParser()
    parser.add_argument("--trust", type=Path, required=True, help="Local SDK fixture manifest, TEST profile only")
    parser.add_argument("--output", type=Path, required=True)
    parser.add_argument("--practice", action="store_true", help="Open a disposable practice session for up to 30 minutes")
    parser.add_argument("--isolated-child", action="store_true", help=argparse.SUPPRESS)
    args = parser.parse_args()
    args.output = args.output.resolve()
    args.output.mkdir(exist_ok=True, parents=True)
    if args.isolated_child:
        lab(checked_test_profile(args.trust), args.output, args.practice)
        return
    with isolated_runtime(python=sys.executable) as runtime:
        subprocess.run([sys.executable, __file__, "--isolated-child", "--trust", str(args.trust.resolve()),
                        "--output", str(args.output), *(["--practice"] if args.practice else [])],
                       cwd=ROOT, env=runtime.environment, check=True)


if __name__ == "__main__":
    main()
