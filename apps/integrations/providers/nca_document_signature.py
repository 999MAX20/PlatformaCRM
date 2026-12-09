"""Run the shared NCA verifier protocol without returning personal evidence."""

import base64
import hashlib
import json
import os
import re
import subprocess
from concurrent.futures import ThreadPoolExecutor
from dataclasses import dataclass
from datetime import datetime, timedelta, timezone
from hmac import compare_digest
from pathlib import Path
from time import monotonic


MAX_DOCUMENT_BYTES = 98_304
MAX_CMS_BYTES = 1_048_576
MAX_OUTPUT_BYTES = 44_000_000
MAX_CRL_BYTES = 24_000_000
MAX_TOTAL_CRL_BYTES = 32_000_000
VERIFIER_TIMEOUT = 45
KNOWN_REJECTIONS = {
    "INVALID_SIGNATURE", "CERTIFICATE_EXPIRED", "CERTIFICATE_REVOKED",
    "IDENTITY_MISMATCH", "VERIFIER_UNAVAILABLE", "TRUST_INDETERMINATE", "SESSION_EXPIRED",
}


class NcaVerificationError(Exception):
    def __init__(self, code):
        self.code = code
        super().__init__(code)


@dataclass(frozen=True)
class NcaTrustConfig:
    java_path: str
    classpath: str
    policy_path: str
    policy_sha256: str
    production: bool


@dataclass(frozen=True)
class VerifiedDocumentCms:
    trust_profile: str
    original_sha256: str
    cms_sha256: str
    certificate_sha256: str
    timestamp_at: datetime


def _sha256(data):
    return hashlib.sha256(data).hexdigest()


def _is_hash(value):
    return isinstance(value, str) and re.fullmatch(r"[0-9a-f]{64}", value) is not None


def _is_iin(value):
    return isinstance(value, str) and re.fullmatch(r"[0-9]{12}", value) is not None


def _read_policy(config):
    java = Path(config.java_path)
    policy = Path(config.policy_path)
    if (not java.is_absolute() or not java.is_file() or not config.classpath
            or any(not Path(entry).is_absolute() for entry in config.classpath.split(os.pathsep))
            or not policy.is_absolute() or not _is_hash(config.policy_sha256)):
        raise NcaVerificationError("VERIFIER_UNAVAILABLE")
    with policy.open("rb") as source:
        content = source.read(65_537)
    if len(content) > 65_536 or _sha256(content) != config.policy_sha256:
        raise NcaVerificationError("VERIFIER_UNAVAILABLE")


def _write_request(pipe, request):
    try:
        with pipe:
            pipe.write(request)
    except BrokenPipeError:
        pass  # The verifier can reject its configuration before reading input.


def _execute(command, request):
    environment = {"SystemRoot": os.environ["SystemRoot"]} if "SystemRoot" in os.environ else {}
    deadline = monotonic() + VERIFIER_TIMEOUT
    with subprocess.Popen(
        command, stdin=subprocess.PIPE, stdout=subprocess.PIPE, stderr=subprocess.DEVNULL,
        env=environment, creationflags=getattr(subprocess, "CREATE_NO_WINDOW", 0),
    ) as process, ThreadPoolExecutor(max_workers=2) as pipes:
        writer = pipes.submit(_write_request, process.stdin, request)
        reader = pipes.submit(process.stdout.read, MAX_OUTPUT_BYTES + 1)
        try:
            output = reader.result(timeout=max(0, deadline - monotonic()))
            if len(output) > MAX_OUTPUT_BYTES:
                raise NcaVerificationError("VERIFIER_UNAVAILABLE")
            writer.result(timeout=max(0, deadline - monotonic()))
            if process.wait(timeout=max(0, deadline - monotonic())) != 0:
                raise NcaVerificationError("VERIFIER_UNAVAILABLE")
            return output
        finally:
            if process.poll() is None:
                process.kill()


def _time(value):
    result = datetime.fromisoformat(value)
    if result.utcoffset() is None:
        raise ValueError("Verifier timestamps require a timezone")
    return result.astimezone(timezone.utc)


def _instant(value):
    return value.astimezone(timezone.utc).isoformat(timespec="milliseconds").replace("+00:00", "Z")


def _decode(value, limit):
    if not isinstance(value, str) or not 4 <= len(value) <= 4 * ((limit + 2) // 3):
        raise ValueError("Invalid evidence length")
    data = base64.b64decode(value, validate=True)
    if not data or len(data) > limit:
        raise ValueError("Invalid evidence length")
    return data


def _check_trust_receipt(body, *, now, started_at, received_at):
    verified = _time(body["verifiedAt"])
    stamped = _time(body["timestampAt"])
    skew = timedelta(seconds=60)
    if (abs(verified - now) > 2 * skew or not _time(body["validFrom"]) <= now < _time(body["validUntil"])
            or not started_at - skew <= stamped <= received_at + skew):
        raise ValueError("Invalid verification dates")

    certificates = body["certificatesBase64"]
    revocations = body["revocations"]
    if not isinstance(certificates, list) or len(certificates) != 6:
        raise ValueError("Incomplete chain")
    if not isinstance(revocations, list) or len(revocations) != 4:
        raise ValueError("Incomplete revocation evidence")
    chain = [_decode(item, 75_000) for item in certificates]
    if _sha256(chain[0]) != body["certificateSha256"]:
        raise ValueError("Certificate hash differs")

    remaining = MAX_TOTAL_CRL_BYTES
    for item in revocations:
        if not _time(item["thisUpdate"]) <= now < _time(item["nextUpdate"]):
            raise ValueError("Stale revocation evidence")
        content = _decode(item["contentBase64"], min(MAX_CRL_BYTES, remaining))
        if _sha256(content) != item["sha256"]:
            raise ValueError("Revocation list hash differs")
        remaining -= len(content)
    return stamped


def verify_detached_document_cms(config, *, original, cms, expected_sha256, expected_iin,
                                 started_at, received_at):
    if not (0 < len(original) <= MAX_DOCUMENT_BYTES and 0 < len(cms) <= MAX_CMS_BYTES):
        raise NcaVerificationError("UNSUPPORTED_INPUT_SIZE")
    if not _is_hash(expected_sha256) or _sha256(original) != expected_sha256:
        raise NcaVerificationError("DOCUMENT_MISMATCH")
    if not _is_iin(expected_iin):
        raise NcaVerificationError("EXPECTED_IDENTITY_REQUIRED")
    if (started_at.utcoffset() is None or received_at.utcoffset() is None
            or not started_at <= received_at < started_at + timedelta(minutes=10)
            or received_at > datetime.now(timezone.utc)):
        raise NcaVerificationError("SESSION_EXPIRED")
    cms_sha256 = _sha256(cms)
    profile = "PRODUCTION" if config.production else "TEST"
    try:
        _read_policy(config)
        output = _execute(
            [config.java_path, "-Xmx512m", "-cp", config.classpath, "NcaIdentityVerifier",
             config.policy_path, config.policy_sha256, "production" if config.production else "test"],
            b"\n".join((base64.b64encode(original), base64.b64encode(cms),
                        _instant(started_at).encode("ascii"), _instant(received_at).encode("ascii"), b"")),
        )
        body = json.loads(output)
        if not isinstance(body, dict) or type(body.get("protocol")) is not int or body["protocol"] != 1:
            raise ValueError("Unsupported verifier protocol")
        if body.get("status") == "REJECTED" and isinstance(body.get("code"), str):
            if body["code"] in KNOWN_REJECTIONS:
                raise NcaVerificationError(body["code"])
        if (body.get("status") != "VERIFIED" or body.get("trustProfile") != profile
                or body.get("policySha256") != config.policy_sha256
                or body.get("originalSha256") != expected_sha256 or body.get("cmsSha256") != cms_sha256
                or not _is_iin(body.get("iin"))):
            raise ValueError("Unbound verification response")
        stamped = _check_trust_receipt(body, now=datetime.now(timezone.utc),
                                       started_at=started_at, received_at=received_at)
        if not compare_digest(body["iin"], expected_iin):
            raise NcaVerificationError("IDENTITY_MISMATCH")
        return VerifiedDocumentCms(profile, expected_sha256, cms_sha256, body["certificateSha256"], stamped)
    except (OSError, TimeoutError, subprocess.SubprocessError, ValueError, TypeError,
            KeyError, AttributeError, RecursionError):
        raise NcaVerificationError("VERIFIER_UNAVAILABLE") from None
