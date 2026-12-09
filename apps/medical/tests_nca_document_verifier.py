import base64
import hashlib
import json
import os
import sys
from dataclasses import replace
from datetime import datetime, timedelta, timezone
from io import StringIO
from pathlib import Path
from tempfile import TemporaryDirectory
from unittest.mock import patch

from django.core.management import call_command
from django.core.management.base import CommandError
from django.test import SimpleTestCase, override_settings

from apps.integrations.providers import nca_document_signature as verifier


def digest(content):
    return hashlib.sha256(content).hexdigest()


class NcaDocumentVerifierTests(SimpleTestCase):
    def setUp(self):
        directory = TemporaryDirectory()
        self.addCleanup(directory.cleanup)
        self.root = Path(directory.name)
        self.policy = self.root / "trust.properties"
        self.policy.write_bytes(b"profile=TEST")
        self.config = verifier.NcaTrustConfig(
            sys.executable, str(self.root), str(self.policy), digest(self.policy.read_bytes()), False,
        )
        self.now = datetime.now(timezone.utc)
        self.original = b"%PDF-1.7 synthetic document"
        self.cms = b"synthetic detached CMS"
        self.iin = "123456789012"
        self.inputs = dict(
            original=self.original, cms=self.cms, expected_sha256=digest(self.original),
            expected_iin=self.iin, started_at=self.now - timedelta(seconds=5), received_at=self.now,
        )
        cert = base64.b64encode(b"synthetic certificate").decode("ascii")
        crl = dict(
            contentBase64=base64.b64encode(b"synthetic CRL").decode("ascii"),
            sha256=digest(b"synthetic CRL"), thisUpdate=(self.now - timedelta(hours=1)).isoformat(),
            nextUpdate=(self.now + timedelta(hours=1)).isoformat(),
        )
        self.receipt = dict(
            protocol=1, status="VERIFIED", trustProfile="TEST", policySha256=self.config.policy_sha256,
            originalSha256=digest(self.original), cmsSha256=digest(self.cms), iin=self.iin,
            certificateSha256=digest(b"synthetic certificate"), verifiedAt=self.now.isoformat(),
            validFrom=(self.now - timedelta(hours=1)).isoformat(),
            validUntil=(self.now + timedelta(hours=1)).isoformat(), timestampAt=self.now.isoformat(),
            certificatesBase64=[cert] * 6, revocations=[crl.copy() for _ in range(4)],
        )

    def test_accepts_bound_receipt_without_returning_personal_data(self):
        with patch.object(verifier, "_execute", return_value=json.dumps(self.receipt).encode()) as run:
            result = verifier.verify_detached_document_cms(self.config, **self.inputs)
        self.assertEqual(result.original_sha256, digest(self.original))
        self.assertEqual(result.cms_sha256, digest(self.cms))
        self.assertEqual(result.trust_profile, "TEST")
        self.assertNotIn(self.iin, repr(result))
        command, request = run.call_args.args
        self.assertNotIn(self.iin, str(command))
        self.assertEqual(base64.b64decode(request.splitlines()[0]), self.original)
        self.assertEqual(base64.b64decode(request.splitlines()[1]), self.cms)

    def test_rejects_invalid_inputs_before_running_verifier(self):
        cases = (
            (dict(original=self.original + b" changed"), "DOCUMENT_MISMATCH"),
            (dict(cms=b"x" * (verifier.MAX_CMS_BYTES + 1)), "UNSUPPORTED_INPUT_SIZE"),
            (dict(expected_iin="external"), "EXPECTED_IDENTITY_REQUIRED"),
            (dict(started_at=self.now - timedelta(minutes=10)), "SESSION_EXPIRED"),
        )
        with patch.object(verifier, "_execute") as run:
            for overrides, code in cases:
                with self.subTest(code=code), self.assertRaisesRegex(verifier.NcaVerificationError, code):
                    verifier.verify_detached_document_cms(self.config, **(self.inputs | overrides))
            run.assert_not_called()

    def test_rejects_mismatched_receipts(self):
        cases = (
            (dict(iin="999999999999"), "IDENTITY_MISMATCH"),
            (dict(originalSha256="f" * 64), "VERIFIER_UNAVAILABLE"),
            (dict(cmsSha256="f" * 64), "VERIFIER_UNAVAILABLE"),
            (dict(policySha256="f" * 64), "VERIFIER_UNAVAILABLE"),
            (dict(status="SIGNED"), "VERIFIER_UNAVAILABLE"),
            (dict(revocations=[]), "VERIFIER_UNAVAILABLE"),
            (dict(protocol=True), "VERIFIER_UNAVAILABLE"),
        )
        for overrides, code in cases:
            with self.subTest(overrides=overrides), patch.object(
                verifier, "_execute", return_value=json.dumps(self.receipt | overrides).encode(),
            ), self.assertRaisesRegex(verifier.NcaVerificationError, code):
                verifier.verify_detached_document_cms(self.config, **self.inputs)

    def test_test_trust_rejected_when_production_profile_required(self):
        with patch.object(verifier, "_execute", return_value=json.dumps(self.receipt).encode()) as run:
            with self.assertRaisesRegex(verifier.NcaVerificationError, "VERIFIER_UNAVAILABLE"):
                verifier.verify_detached_document_cms(replace(self.config, production=True), **self.inputs)
        self.assertEqual(run.call_args.args[0][-1], "production")

    def test_policy_tampering_never_runs_verifier(self):
        self.policy.write_bytes(b"profile=PRODUCTION")
        with patch.object(verifier, "_execute") as run:
            with self.assertRaisesRegex(verifier.NcaVerificationError, "VERIFIER_UNAVAILABLE"):
                verifier.verify_detached_document_cms(self.config, **self.inputs)
            run.assert_not_called()

    def test_rejection_and_transport_failure_have_safe_results(self):
        with patch.object(verifier, "_execute", return_value=b'{"protocol":1,"status":"REJECTED","code":"CERTIFICATE_REVOKED"}'):
            with self.assertRaisesRegex(verifier.NcaVerificationError, "CERTIFICATE_REVOKED"):
                verifier.verify_detached_document_cms(self.config, **self.inputs)
        with patch.object(verifier, "_execute", side_effect=TimeoutError("private path")):
            with self.assertRaisesRegex(verifier.NcaVerificationError, "^VERIFIER_UNAVAILABLE$"):
                verifier.verify_detached_document_cms(self.config, **self.inputs)

    def test_process_output_limit_and_timeout(self):
        with patch.object(verifier, "MAX_OUTPUT_BYTES", 16):
            with self.assertRaisesRegex(verifier.NcaVerificationError, "VERIFIER_UNAVAILABLE"):
                verifier._execute([sys.executable, "-c", "print('x' * 10000)"], b"")
        with patch.object(verifier, "VERIFIER_TIMEOUT", 0.2):
            with self.assertRaises(TimeoutError):
                verifier._execute([sys.executable, "-c", "import time; time.sleep(3)"], b"x" * 100_000)

    @override_settings(ENVIRONMENT="test")
    def test_management_command_prints_safe_result_and_refuses_production(self):
        original = self.root / "a.pdf"
        original.write_bytes(self.original)
        cms = self.root / "a.cms"
        cms.write_bytes(self.cms)
        args = (
            str(original), str(cms), "--expected-sha256", digest(self.original),
            "--started-at", self.inputs["started_at"].isoformat(),
            "--received-at", self.now.isoformat(),
        )
        environment = {
            "NCA_IDENTITY_JAVA_PATH": self.config.java_path,
            "NCA_IDENTITY_CLASSPATH": self.config.classpath,
            "NCA_IDENTITY_POLICY_PATH": self.config.policy_path,
            "NCA_IDENTITY_POLICY_SHA256": self.config.policy_sha256,
        }
        output = StringIO()
        with patch.dict(os.environ, environment), patch("sys.stdin", StringIO(self.iin)), patch.object(
            verifier, "_execute", return_value=json.dumps(self.receipt).encode(),
        ):
            call_command("verify_medical_cms", *args, stdout=output)
        self.assertEqual(json.loads(output.getvalue())["profile"], "TEST")
        self.assertNotIn(self.iin, output.getvalue())
        with override_settings(ENVIRONMENT="production"), self.assertRaisesRegex(CommandError, "local test"):
            call_command("verify_medical_cms", *args)
