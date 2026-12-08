"""Release evidence collection and reconciliation for codex_verify."""

from __future__ import annotations

import argparse
import hashlib
import json
import os
import platform
import shutil
import subprocess
import sys
import tempfile
import time
from contextlib import ExitStack
from datetime import datetime, timezone
from pathlib import Path
from urllib.parse import unquote

if __package__:
    from . import test_evidence
else:
    import test_evidence


ROOT = Path(__file__).resolve().parents[1]
MANIFEST_PATH = "scripts/release_gate_manifest.json"
MANIFEST = ROOT / MANIFEST_PATH
SOURCE_ROOTS = ("apps", "config", "frontend", "scripts", "docs/current", "docs/testing", "actual_docs",
                "archive_docs", "manage.py", "requirements.in", "requirements.txt", "requirements-dev.in",
                "requirements-dev.txt", "pyproject.toml")
BROWSER_SELECTION = (
    "e2e/smoke.spec.ts", "e2e/session-persistence.spec.ts", "--project=mobile-chromium",
    "--project=desktop-chromium", "-g",
    "^mobile-chromium .*mobile (owner|manager) smoke|"
    "^desktop-chromium .*(temporary startup failure|invalid refresh requires login)",
)
REDIS_TEST = "scripts.tests.test_auth_cache.SharedAuthCacheTests.test_distinct_processes_share_quota_and_cache_outage_denies"
POSTGRES_STAGE = "PostgreSQL-only Django tests"
POSTGRES_SEQUENCE = 92
POSTGRES_LOG = f"{POSTGRES_SEQUENCE:02d}.log"
POSTGRES_SELECTION = "postgres-test-ids.json"


def fingerprint(git: str) -> dict:
    """Identify current release inputs, including non-ignored untracked fixtures."""
    paths = subprocess.check_output(
        [git, "ls-files", "-z", "--cached", "--others", "--exclude-standard", "--", *SOURCE_ROOTS], cwd=ROOT
    ).decode("utf-8").split("\0")
    files = {}
    for path in sorted(set(paths) - {""}):
        if path.startswith("docs/testing/task-state/") or any(part.startswith(".env") for part in Path(path).parts):
            continue
        absolute = ROOT / path
        if absolute.is_file():
            files[path] = hashlib.sha256(absolute.read_bytes()).hexdigest()
    metadata = {
        "head": subprocess.check_output([git, "rev-parse", "HEAD"], cwd=ROOT, text=True).strip(),
        "files": files,
    }
    return {**metadata, "sha256": hashlib.sha256(json.dumps(metadata, sort_keys=True).encode()).hexdigest()}


def environment_snapshot(python: str, node: str, environment: dict) -> dict:
    installed = subprocess.check_output([
        python, "-c", "from importlib.metadata import distributions; import json,platform; "
        "print(json.dumps([platform.python_version(), sorted((d.metadata['Name'], d.version) "
        "for d in distributions())]))",
    ], cwd=ROOT, env=environment, encoding="utf-8")
    version, distributions = json.loads(installed)
    installed_lock = ROOT / "frontend/node_modules/.package-lock.json"
    if sys.platform == "win32":
        # A partial WMI response can raise KeyError in platform.platform().
        major, minor, build = sys.getwindowsversion().platform_version
        host = f"Windows NT {major}.{minor}.{build}"
    else:
        host = platform.platform()
    return {
        "python": version, "python_executable": python, "python_distributions": distributions,
        "node": subprocess.check_output([node, "--version"], cwd=ROOT, env=environment, text=True).strip(),
        "installed_node_lock_sha256": hashlib.sha256(installed_lock.read_bytes()).hexdigest()
        if installed_lock.exists() else None,
        "platform": host, "cpu_count": os.cpu_count(),
        "profile": "codex_verify isolated local runtime; synthetic fixtures; mock providers",
        "runtime_config": {name: environment.get(name) for name in (
            "ENVIRONMENT", "DEBUG", "ZANI_QUALITY_GATE", "CELERY_TASK_ALWAYS_EAGER", "AUTOMATIONS_RUN_INLINE",
            "REDIS_URL", "AI_PROVIDER",
        )},
    }


def run_logged(stage, environment: dict, directory: Path, sequence: int) -> dict:
    logfile = directory / f"{sequence:02d}.log"
    structured = stage.name in {"Node tests", "Playwright mobile role smoke"}
    errors = directory / f"{sequence:02d}.stderr.log"
    started = time.perf_counter()
    print(f"==> [{stage.name}] {logfile}", flush=True)
    with ExitStack() as files:
        log = files.enter_context(logfile.open("wb"))
        stderr = files.enter_context(errors.open("wb")) if structured else subprocess.STDOUT
        try:
            code = subprocess.run(stage.command, cwd=stage.cwd, env={**environment, "PYTHONIOENCODING": "utf-8"},
                                  stdout=log, stderr=stderr, check=False).returncode
        except OSError as exc:
            log.write(f"{exc}\n".encode())
            code = None
    elapsed = time.perf_counter() - started
    return {
        "status": "PASS" if code == 0 else "FAIL",
        "exit_code": code,
        "command": list(stage.command),
        "log": logfile.name,
        **({"stderr_log": errors.name} if structured else {}),
        "duration_seconds": elapsed,
        "wall_seconds": elapsed,
    }


def postgres_reconciliation(sqlite: dict, postgres: dict | None, identity: str, *,
                            inputs_unchanged: bool = True) -> dict:
    """Count a PostgreSQL result only if exact test, run and teardown all passed."""
    required = {test["id"] for test in sqlite.get("tests", [])
                if test["status"] == "SKIP" and test.get("postgres_only")}
    other = sorted(test["id"] for test in sqlite.get("tests", [])
                   if test["status"] == "SKIP" and not test.get("postgres_only"))
    sqlite_complete = bool(sqlite.get("complete"))
    observed = {row["id"] for row in (postgres or {}).get("tests", []) if row["status"] == "PASS"}
    valid = bool(
        inputs_unchanged
        and sqlite_complete
        and postgres
        and postgres.get("input_sha256") == identity
        and postgres.get("exit_code") == 0
        and postgres.get("cluster_cleanup_exit_code") == 0
        and postgres.get("complete")
        and postgres.get("test_summary") == "OK"
        and not postgres.get("cleanup_failure_observed")
        and all(test["status"] == "PASS" for test in postgres.get("tests", []))
    )
    proven = required & observed if valid else set()
    return {
        "required": sorted(required),
        "observed_postgres_passes": sorted(required & observed),
        "proven": sorted(proven),
        "uncovered": sorted(required - proven),
        "other_skips": other,
        "sqlite_complete": sqlite_complete,
        "postgres_valid": valid,
    }


def operator_evidence(path: Path, identity: str) -> dict:
    """Validate recorded operator outcomes against the matching local inputs and artifact."""
    payload = json.loads(path.read_text(encoding="utf-8"))
    if payload.get("input_sha256") != identity:
        raise ValueError("Operator evidence belongs to a different source snapshot")
    archive = path.parent / payload["archive"]
    with archive.open("rb") as stream:
        artifact = hashlib.file_digest(stream, "sha256").hexdigest()
    if artifact != payload.get("artifact_sha256"):
        raise ValueError("Operator receipt archive hash does not match")
    rows = {}
    for group, receipt in payload["groups"].items():
        log = path.parent / receipt["log"]
        with log.open("rb") as stream:
            log_hash = hashlib.file_digest(stream, "sha256").hexdigest()
        if log_hash != receipt.get("log_sha256") or receipt.get("artifact_sha256") != artifact:
            raise ValueError(f"{group}: operator log hash or candidate does not match")
        rows[group] = {
            **receipt,
            "status": "PASS" if receipt.get("exit_code") == 0 and receipt.get("status") == "PASS"
            and all(receipt.get(field) for field in ("command", "environment", "coverage")) else "OPEN",
        }
    return rows


def evaluate(groups: dict, stages: dict, reconciliation: dict, *, inputs_unchanged: bool,
             operator: dict | None = None) -> dict:
    results = {}
    for name, group in groups.items():
        required = group.get("stages", [])
        absent = [stage for stage in required if stage not in stages]
        failures = [stage for stage in required if stage in stages and stages[stage]["status"] != "PASS"]
        reasons = []
        if absent:
            reasons.append("Missing results: " + ", ".join(absent))
        if failures:
            reasons.append("Non-passing results: " + ", ".join(failures))
        manual = (operator or {}).get(name)
        if not required and (not manual or manual["status"] != "PASS"):
            reasons.append("Operator evidence required for " + group["phase"])
        if name in {"django-sqlite", "django-postgresql"} and not reconciliation["sqlite_complete"]:
            reasons.append("Incomplete SQLite test ID report")
        if name == "django-sqlite" and reconciliation["other_skips"]:
            reasons.append("SQLite skips require review")
        if name == "django-postgresql":
            if reconciliation["uncovered"]:
                reasons.append("PostgreSQL-only IDs lack a clean matching receipt")
            if not reconciliation["postgres_valid"]:
                reasons.append("PostgreSQL command and teardown are unverified")
        if not inputs_unchanged:
            reasons.append("Candidate inputs changed during execution")
        results[name] = {"status": "OPEN" if reasons else "PASS", "reasons": reasons}
        if manual and not required:
            results[name]["operator_receipt"] = manual
    return results


def recorded_groups(result: dict) -> dict:
    recorded = result.get("manifest", result)
    groups = recorded.get("groups") if isinstance(recorded, dict) else None
    if not isinstance(groups, dict) or not groups or any(
        not isinstance(group, dict) or (not group.get("stages") and not group.get("phase"))
        for group in groups.values()
    ):
        raise ValueError("The release receipt has no complete recorded group definitions")
    if "manifest" in result:
        return groups
    outcome_fields = {"status", "reasons", "operator_receipt"}
    return {name: {key: value for key, value in group.items() if key not in outcome_fields}
            for name, group in groups.items()}


def recorded_inputs_unchanged(result: dict) -> bool:
    return (bool(result.get("input_sha256")) and result["input_sha256"] == result.get("ending_input_sha256")
            and result.get("environment_unchanged") is True
            and result.get("manifest_matches_input", "manifest" not in result) is True)


def run_postgres(stage_type, sqlite: dict, python: str, environment: dict, directory: Path,
                 identity: str, pg_bin: Path, port: int, *, extra_labels=()) -> dict:
    ids = postgres_reconciliation(sqlite, None, identity)["required"]
    if not (ids or extra_labels):
        return {}
    result = {}
    try:
        with tempfile.TemporaryDirectory(prefix="crm-release-pg-") as temporary:
            result = run_postgres_cluster(stage_type, python, environment, directory, pg_bin, port,
                                          Path(temporary) / "data", [*extra_labels, *ids])
    except OSError as exc:
        result.update(status="FAIL", cleanup_failure_observed=bool(result), runtime_error=str(exc))
    result["input_sha256"] = identity
    return result


def run_postgres_cluster(stage_type, python: str, environment: dict, directory: Path,
                         pg_bin: Path, port: int, data: Path, labels: list[str]) -> dict:
    extension = ".exe" if os.name == "nt" else ""

    def pg(name):
        return str(pg_bin.resolve() / f"{name}{extension}")

    prefix = (pg("pg_ctl"), "-D", str(data))
    init = (pg("initdb"), "-D", str(data), "-U", "crm_release", "-A", "trust",
            "--encoding=UTF8", "--locale=C")
    start = (*prefix, "-l", str(directory / "postgres-server.log"),
             "-o", f"-h 127.0.0.1 -p {port}", "-w", "start")
    env = {**environment, "DATABASE_URL": f"postgresql://crm_release@127.0.0.1:{port}/postgres"}
    initialized = run_logged(stage_type("PostgreSQL init", init), env, directory, 90)
    phases = {"init": initialized}
    if initialized["exit_code"] != 0:
        return {**initialized, "cluster_phases": phases}
    try:
        result = run_logged(stage_type("PostgreSQL start", start), env, directory, 91)
        phases["start"] = result
        if result["exit_code"] == 0:
            # A response file avoids the Windows command line length limit.
            selection = directory / POSTGRES_SELECTION
            selection.write_text(json.dumps(labels), encoding="utf-8")
            command = (python, "-m", "scripts.release_django", "--ids", str(selection))
            result = run_logged(stage_type(POSTGRES_STAGE, command), env, directory, POSTGRES_SEQUENCE)
            result.update(test_evidence.django_log(test_evidence.read_log(directory / result["log"])))
    finally:
        cleanup = run_logged(stage_type("PostgreSQL stop", (*prefix, "-m", "fast", "-w", "stop")),
                             env, directory, 93)
        phases["stop"] = cleanup
        if cleanup["exit_code"] != 0:
            phases["emergency_stop"] = run_logged(
                stage_type("PostgreSQL emergency stop", (*prefix, "-m", "immediate", "-w", "stop")), env, directory, 94,
            )
    result = {**result, "cluster_phases": phases}
    result["cluster_cleanup_exit_code"] = cleanup["exit_code"]
    if "emergency_stop" in phases:
        result["cluster_emergency_cleanup_exit_code"] = phases["emergency_stop"]["exit_code"]
    if (cleanup["exit_code"] != 0 or result.get("cleanup_failure_observed") or not result.get("complete")
            or any(row["status"] != "PASS" for row in result.get("tests", []))):
        result["status"] = "FAIL"
    return result


def prepare_locked_install(frontend: Path, install_dir: Path) -> None:
    """Stage npm's candidate lock and its repository-local package archives."""
    frontend = frontend.resolve()
    package_lock = frontend / "package-lock.json"
    packages = json.loads(package_lock.read_text(encoding="utf-8"))["packages"]
    archives = set()
    for entry in packages.values():
        resolved = entry.get("resolved") or ""
        if not resolved.startswith("file:"):
            continue
        relative = Path(unquote(resolved.removeprefix("file:")))
        source = frontend / relative
        if (relative.drive or relative.root or ".." in relative.parts
                or not source.resolve().is_relative_to(frontend) or not source.is_file()):
            raise ValueError(f"Locked npm archive is missing or outside frontend: {resolved}")
        archives.add(relative)

    install_dir.mkdir()
    for relative in (Path("package.json"), Path("package-lock.json"), *sorted(archives)):
        destination = install_dir / relative
        destination.parent.mkdir(parents=True, exist_ok=True)
        shutil.copyfile(frontend / relative, destination)


def collect(stages, runtime, directory: Path, pg_bin: Path | None, *, python: str, git: str,
            stage_type, find_port, check_ports, operator_receipts: Path | None = None) -> int:
    directory = directory.resolve()
    directory.mkdir(parents=True, exist_ok=False)
    manifest_source = MANIFEST.read_bytes()
    manifest = json.loads(manifest_source)
    groups = recorded_groups({"manifest": manifest})
    manifest_hash = hashlib.sha256(manifest_source).hexdigest()
    identity = fingerprint(git)
    manifest_matches_input = identity["files"].get(MANIFEST_PATH) == manifest_hash
    (directory / "inputs.json").write_text(json.dumps(identity, indent=2), encoding="utf-8")
    frontend = ROOT / "frontend"
    node = shutil.which("node")
    if not node:
        raise OSError("Node is required for release checks")
    build_dir = directory / "frontend-build"
    environment_before = environment_snapshot(python, node, runtime.environment)
    node_files = tuple(path.relative_to(frontend).as_posix()
                       for path in sorted((frontend / "scripts/tests").glob("*.test.mjs")))
    sqlite, postgres = {}, None
    receipts = {}
    sequence = 0
    started = time.perf_counter()
    started_utc = datetime.now(timezone.utc)
    expected_smoke = 4
    install_dir = directory / "locked-install"

    def save_attempts():
        (directory / "attempts.json").write_text(json.dumps(receipts, indent=2), encoding="utf-8")

    def record(stage):
        nonlocal sequence
        sequence += 1
        try:
            check_ports(stage.preflight_ports)
            if stage.name == "Frontend deterministic install":
                prepare_locked_install(frontend, install_dir)
        except (RuntimeError, OSError, ValueError, KeyError) as exc:
            receipts[stage.name] = {"status": "FAIL", "exit_code": None, "reason": str(exc),
                                    "command": list(stage.command), "input_sha256": identity["sha256"]}
            save_attempts()
            return receipts[stage.name]
        environment = {**runtime.environment, "BUNDLE_ASSETS_DIR": str(build_dir / "assets")}
        receipts[stage.name] = {"status": "RUNNING", "command": list(stage.command),
                                "log": f"{sequence:02d}.log", "input_sha256": identity["sha256"]}
        save_attempts()
        result = run_logged(stage, environment, directory, sequence)
        result["input_sha256"] = identity["sha256"]
        if stage.name == "Django tests":
            result.update(test_evidence.django_log(test_evidence.read_log(directory / result["log"])))
            if not result["complete"] or result["test_summary"] != "OK" or result["cleanup_failure_observed"]:
                result["status"] = "FAIL"
        if stage.name in {"Verification tool tests", "AI transport verification tool tests"}:
            result.update(test_evidence.django_log(test_evidence.read_log(directory / result["log"])))
            if not result["complete"] or any(
                row["status"] != "PASS" and not (row["status"] == "SKIP" and row["id"] == REDIS_TEST)
                for row in result["tests"]
            ):
                result["status"] = "FAIL"
        if stage.name == "Node tests":
            result.update(test_evidence.node_events(test_evidence.read_log(directory / result["log"])))
            result["missing_files"] = sorted(set(node_files) - {row["file"] for row in result["tests"]})
            if result["missing_files"] or not result["complete"] or any(row["status"] != "PASS" for row in result["tests"]):
                result["status"] = "FAIL"
        if stage.name == "Playwright mobile role smoke":
            try:
                result.update(test_evidence.playwright_report(json.loads(test_evidence.read_log(directory / result["log"]))))
                passed = sum(bool(row["attempts"]) and row["attempts"][-1]["status"] == "passed"
                             for row in result["tests"])
                if passed != expected_smoke or len(result["tests"]) != expected_smoke:
                    result["status"] = "FAIL"
            except (ValueError, KeyError):
                result["status"] = "FAIL"
                result["reason"] = "Missing complete Playwright JSON results"
        receipts[stage.name] = result
        save_attempts()
        return result

    platform_tool_modules = ("test_clean_archive",)
    tool_modules = tuple(
        f"scripts.tests.{path.stem}" for path in sorted((ROOT / "scripts/tests").glob("test_*.py"))
        if path.stem not in platform_tool_modules
    )
    record(stage_type("Verification tool tests", (python, "-m", "unittest", *tool_modules, "-v")))
    record(stage_type("AI transport verification tool tests", (
        python, "-m", "unittest", "scripts.ai_behavior.test_transport", "-v",
    )))
    for stage in stages:
        if stage.name == "Django tests":
            stage = stage_type(stage.name, (*stage.command, "--noinput", "--timing",
                               "--testrunner", "scripts.release_django.TimedRunner"))
        if stage.name == "Playwright mobile role smoke":
            record(stage_type("Playwright fixture preparation", (node, "e2e/django-e2e.mjs", "prepare"), frontend))
            stage = stage_type(stage.name, (
                node, "node_modules/playwright/cli.js", "test", *BROWSER_SELECTION,
                "--reporter=json", "--output", str(directory / "browser"),
            ), stage.cwd, stage.preflight_ports)
        if stage.name == "Frontend deterministic install":
            stage = stage_type(stage.name, stage.command, install_dir)
        if stage.name == "Frontend build and i18n":
            stage = stage_type(stage.name, (python, "-m", "scripts.release_frontend", str(build_dir), "--node", node))
        result = record(stage)
        if stage.name == "Django tests":
            sqlite = result
        if stage.name == "Frontend deterministic install":
            record(stage_type("Frontend installed runtime matches lock", (
                python, "-m", "scripts.release_node_lock",
            )))
            record(stage_type("Node tests", (node, "--test", "--test-concurrency=1",
                            "--test-reporter=./scripts/release-test-reporter.mjs", *node_files), frontend))
    if pg_bin and sqlite.get("complete"):
        # Preserve cross-engine checks from the existing PostgreSQL selection
        # in addition to reconciling every SQLite-only skip by exact ID.
        postgres_modules = [
            ".".join(module.relative_to(ROOT).with_suffix("").parts)
            for module in sorted((ROOT / "apps").glob("*/tests*concurrency.py"))
        ]
        postgres_modules += ["apps.businesses.tests_medical_rollout", "apps.businesses.tests_ownership",
                             "apps.medical.tests_procurement_prompt", "apps.accounts.tests_refresh_recovery"]
        receipts[POSTGRES_STAGE] = {"status": "RUNNING", "log": POSTGRES_LOG, "selection": POSTGRES_SELECTION,
                                    "input_sha256": identity["sha256"]}
        save_attempts()
        postgres = run_postgres(stage_type, sqlite, python, runtime.environment, directory, identity["sha256"],
                                pg_bin, find_port((runtime.django_port, runtime.frontend_port)),
                                extra_labels=postgres_modules)
        if postgres:
            receipts[POSTGRES_STAGE] = postgres
            save_attempts()
    end_identity = fingerprint(git)
    operator = {}
    operator_error = None
    if operator_receipts:
        try:
            operator = operator_evidence(operator_receipts, identity["sha256"])
        except (ValueError, OSError, KeyError, TypeError) as exc:
            operator_error = str(exc)
    environment_after = environment_snapshot(python, node, runtime.environment)
    environment_unchanged = environment_before == environment_after
    inputs_unchanged = identity == end_identity and environment_unchanged and manifest_matches_input
    reconciliation = postgres_reconciliation(sqlite, postgres, identity["sha256"], inputs_unchanged=inputs_unchanged)
    results = evaluate(groups, receipts, reconciliation,
                       inputs_unchanged=inputs_unchanged, operator=operator)
    result = {
        "input_sha256": identity["sha256"],
        "ending_input_sha256": end_identity["sha256"],
        "manifest": manifest,
        "manifest_source_sha256": manifest_hash,
        "manifest_matches_input": manifest_matches_input,
        "started_utc": started_utc.isoformat(),
        "finished_utc": datetime.now(timezone.utc).isoformat(),
        "duration_seconds": time.perf_counter() - started,
        "environment": environment_before,
        "ending_environment": environment_after,
        "environment_unchanged": environment_unchanged,
        "stages": receipts,
        "postgresql_coverage": reconciliation,
        "operator_receipt_error": operator_error,
        "groups": {name: {**groups[name], **status} for name, status in results.items()},
    }
    (directory / "release-result.json").write_text(json.dumps(result, indent=2), encoding="utf-8")
    local_open = [name for name, state in results.items() if state["status"] == "OPEN" and "stages" in groups[name]]
    print(f"Local release groups open: {', '.join(local_open) or 'none'}. Operator evidence remains separate.", flush=True)
    return int(bool(local_open) or bool(operator_error))


def main(argv: list[str] | None = None):
    parser = argparse.ArgumentParser(description="Reconcile existing release evidence; no test or server commands run.")
    parser.add_argument("release_result", type=Path)
    parser.add_argument("--operator-receipts", type=Path, required=True)
    parser.add_argument("--output", type=Path, required=True)
    args = parser.parse_args(argv)
    previous = json.loads(args.release_result.read_text(encoding="utf-8"))
    identity = previous["input_sha256"]
    groups = recorded_groups(previous)
    operator = operator_evidence(args.operator_receipts, identity)
    results = evaluate(groups, previous["stages"], previous["postgresql_coverage"],
                       inputs_unchanged=recorded_inputs_unchanged(previous), operator=operator)
    previous["groups"] = {name: {**groups[name], **status} for name, status in results.items()}
    previous["reconciled_from"] = str(args.release_result)
    with args.output.open("x", encoding="utf-8") as output:
        json.dump(previous, output, indent=2)
    open_groups = [name for name, state in results.items() if state["status"] == "OPEN"]
    print("Release groups open: " + (", ".join(open_groups) or "none"))
    return int(bool(open_groups))


if __name__ == "__main__":
    raise SystemExit(main())
