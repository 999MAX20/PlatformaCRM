import json
import os
import sys
from datetime import datetime
from getpass import getpass
from pathlib import Path

from django.conf import settings
from django.core.management.base import BaseCommand, CommandError

from apps.integrations.providers.nca_document_signature import (
    MAX_CMS_BYTES,
    MAX_DOCUMENT_BYTES,
    NcaTrustConfig,
    NcaVerificationError,
    verify_detached_document_cms,
)


class Command(BaseCommand):
    help = "Check a synthetic document and one detached CMS using the shared NCA verifier."
    requires_system_checks = []

    def add_arguments(self, parser):
        parser.add_argument("original", type=Path)
        parser.add_argument("cms", type=Path)
        parser.add_argument("--expected-sha256", required=True)
        parser.add_argument("--started-at", required=True, type=datetime.fromisoformat)
        parser.add_argument("--received-at", required=True, type=datetime.fromisoformat)

    def handle(self, *args, **options):
        if settings.ENVIRONMENT not in {"development", "local", "test"}:
            raise CommandError("This verification command is restricted to a local test environment.")
        config = NcaTrustConfig(
            java_path=os.environ.get("NCA_IDENTITY_JAVA_PATH", ""),
            classpath=os.environ.get("NCA_IDENTITY_CLASSPATH", ""),
            policy_path=os.environ.get("NCA_IDENTITY_POLICY_PATH", ""),
            policy_sha256=os.environ.get("NCA_IDENTITY_POLICY_SHA256", ""),
            production=False,
        )
        try:
            with options["original"].open("rb") as source:
                original = source.read(MAX_DOCUMENT_BYTES + 1)
            with options["cms"].open("rb") as source:
                cms = source.read(MAX_CMS_BYTES + 1)
            expected_iin = getpass("Expected test IIN: ") if sys.stdin.isatty() else sys.stdin.readline(32).strip()
            result = verify_detached_document_cms(
                config, original=original, cms=cms, expected_sha256=options["expected_sha256"],
                expected_iin=expected_iin, started_at=options["started_at"], received_at=options["received_at"],
            )
        except OSError:
            raise CommandError("A local input could not be read.") from None
        except NcaVerificationError as error:
            raise CommandError(error.code) from None
        self.stdout.write(json.dumps({
            "status": "verified", "profile": result.trust_profile, "document_sha256": result.original_sha256,
            "cms_sha256": result.cms_sha256, "timestamp_at": result.timestamp_at.isoformat(),
        }, sort_keys=True))
