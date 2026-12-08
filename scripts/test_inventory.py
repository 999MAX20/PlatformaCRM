"""Generate the test catalogue from runtime discovery and existing release evidence."""

from __future__ import annotations

import argparse
import hashlib
import json
import re
import subprocess
import sys
from collections import Counter
from pathlib import Path
from unittest import TestLoader, TestSuite

if __package__:
    from . import codex_verify, release_gate, test_evidence
else:
    import codex_verify
    import release_gate
    import test_evidence


ROOT = Path(__file__).resolve().parents[1]
CRITICAL = re.compile(r"auth|role|access|permission|tenant|payment|billing|money|refund|concurren|migration|rollback|integrity", re.I)


def digest(path: Path) -> str:
    return hashlib.sha256(path.read_bytes()).hexdigest()


def operation_reference(path: Path) -> dict:
    row = {"source": path.relative_to(ROOT).as_posix(), "status": "OPEN"}
    if not path.is_file():
        return {**row, "source_status": "MISSING"}
    row["sha256"] = digest(path)
    if path.suffix == ".json":
        try:
            payload = json.loads(test_evidence.read_log(path))
        except ValueError:
            return {**row, "review_required": "Source is not a complete JSON receipt."}
        if isinstance(payload, dict):
            for key in ("status", "exit_code", "duration_seconds", "elapsed_seconds", "started_utc", "finished_utc"):
                if key in payload and isinstance(payload[key], (str, int, float)):
                    row[key] = payload[key]
    if row["status"] == "OPEN":
        row["review_required"] = "Resolve this operational receipt against the original command and candidate plan."
    return row


def flatten(suite: TestSuite):
    for test in suite:
        if isinstance(test, TestSuite):
            yield from flatten(test)
        else:
            yield test


def contract(test_id: str) -> str:
    """The title describes intent. A title alone cannot attest assertion strength."""
    return test_id.rsplit(".", 1)[-1].removeprefix("test_").replace("_", " ")


def risk(label: str) -> str:
    return "critical-review" if CRITICAL.search(label) else "standard-review"


def read_live_receipt(path: Path) -> dict:
    try:
        payload = json.loads(test_evidence.read_log(path))
    except (FileNotFoundError, ValueError):
        # The runner can be writing this file, or it may have been interrupted.
        return {}
    return payload if isinstance(payload, dict) else {}


def release_run(directory: Path, catalogue_input: str | None) -> dict:
    directory = directory.resolve()
    initial = json.loads(test_evidence.read_log(directory / "inputs.json"))
    identity = initial["sha256"]
    result_path = directory / "release-result.json"
    result = read_live_receipt(result_path)
    if not isinstance(result.get("stages"), dict):
        result = {}
    source = result_path if result else directory / "attempts.json"
    stages = result["stages"] if result else read_live_receipt(source)
    postgres_stage = release_gate.POSTGRES_STAGE
    if (not result and postgres_stage not in stages and (directory / release_gate.POSTGRES_LOG).is_file()
            and (directory / release_gate.POSTGRES_SELECTION).is_file()):
        stages[postgres_stage] = {"status": "OBSERVED_ONLY", "log": release_gate.POSTGRES_LOG,
                                  "selection": release_gate.POSTGRES_SELECTION, "input_sha256": identity}
        if not source.is_file():
            source = directory / release_gate.POSTGRES_LOG
    for name in ("Django tests", postgres_stage):
        stage = stages.get(name, {})
        if "tests" not in stage and stage.get("log"):
            path = (directory / stage["log"]).resolve()
            if path.is_relative_to(directory) and path.is_file():
                log = test_evidence.read_log(path)
                stages[name] = {**stage, **test_evidence.django_log(log.rpartition("\n")[0])}
    manifest = None
    manifest_error = None
    if result:
        try:
            manifest = release_gate.recorded_groups(result)
        except ValueError as exc:
            manifest_error = str(exc)
    exact = bool(manifest and catalogue_input == identity == result.get("input_sha256")
                 and release_gate.recorded_inputs_unchanged(result))
    if manifest is None:
        manifest = json.loads(test_evidence.read_log(release_gate.MANIFEST))["groups"]
    recorded_groups = result.get("groups", {})
    groups = {}
    for name, spec in manifest.items():
        recorded = recorded_groups.get(name, {})
        groups[name] = {
            **spec,
            "status": recorded["status"] if exact and recorded else "OPEN",
            "recorded_status": recorded.get("status", "NOT_RECORDED"),
            "reasons": recorded.get("reasons", []),
            "stage_status": {stage: stages.get(stage, {}).get("status", "NOT_RUN")
                             for stage in spec.get("stages", [])},
        }
    return {
        "source": str(source), "input_sha256": identity, "ending_input_sha256": result.get("ending_input_sha256"),
        "finished_receipt": bool(result), "exact_catalogue_inputs": exact,
        "manifest_source_sha256": result.get("manifest_source_sha256"), "manifest_error": manifest_error,
        "environment": result.get("environment"), "environment_unchanged": result.get("environment_unchanged"),
        "duration_seconds": result.get("duration_seconds"), "groups": groups,
        "recorded_groups": recorded_groups, "stages": stages,
        "postgresql_coverage": result.get("postgresql_coverage") or release_gate.postgres_reconciliation(
            stages.get("Django tests", {}), None, identity,
        ),
    }


def link_django_attempts(django: list[dict], attempts: list[dict]) -> None:
    by_id = {row["id"]: row for row in django}
    for index, attempt in enumerate(attempts):
        for stage_name in ("Django tests", release_gate.POSTGRES_STAGE):
            stage = attempt["stages"].get(stage_name, {})
            unmatched = []
            for row in stage.get("tests", []):
                entry = by_id.get(row["id"])
                if entry is None:
                    unmatched.append(row["id"])
                else:
                    entry.setdefault("release_observations", []).append({**row, "run": index, "stage": stage_name})
            if stage:
                stage["observed_ids_absent_from_catalogue"] = sorted(unmatched)


def django_discovery() -> list[dict]:
    import os

    import django
    from django.test.runner import DiscoverRunner

    os.environ.setdefault("DJANGO_SETTINGS_MODULE", "config.settings")
    if os.environ.get("ZANI_QUALITY_GATE") != "1":
        raise RuntimeError("Django discovery requires the isolated catalogue environment.")
    django.setup()
    from inspect import getsourcefile, unwrap

    rows = []
    for test in flatten(DiscoverRunner(verbosity=0).build_suite([])):
        test_id = test.id()
        if not hasattr(test, "_testMethodName") or not hasattr(test, test._testMethodName):
            raise RuntimeError(f"Unresolved Django discovery result: {test}")
        method = unwrap(getattr(test, test._testMethodName))
        filename = getsourcefile(method)
        source = Path(filename).resolve() if filename else None
        rows.append({
            "id": test_id,
            "file": source.relative_to(ROOT).as_posix() if source and source.is_relative_to(ROOT) else None,
            "implementation": f"{method.__module__}.{method.__qualname__}",
            "fixtures": [
                f"{cls.__module__}.{cls.__qualname__}.{name}"
                for cls in type(test).__mro__
                for name in ("setUpClass", "setUpTestData", "setUp", "tearDown", "tearDownClass")
                if name in vars(cls) and getattr(type(test), name, None) == getattr(cls, name, None)
                and not cls.__module__.startswith(("django.", "unittest."))
            ],
            "contract": contract(test_id),
            "risk": risk(test_id),
            "selector": ["manage.py", "test", test_id, "-v", "2", "--noinput"],
            "environment": "isolated Django test DB",
            "decision": "keep",
            "decision_basis": "Retain discovered coverage pending review of assertions and fixture differences.",
            "result": "NOT_RUN_IN_DISCOVERY",
        })
    return rows


def tool_discovery() -> list[dict]:
    loader = TestLoader()
    suites = (
        ("scripts.tests.", loader.discover(str(ROOT / "scripts/tests"))),
        ("", loader.loadTestsFromName("scripts.ai_behavior.test_transport")),
    )
    return [{
        "id": prefix + test.id(),
        "contract": contract(test.id()),
        "selector": ["-m", "unittest", prefix + test.id()],
        "risk": risk(test.id()),
        "environment": "isolated verification tools",
        "decision": "keep",
        "result": "NOT_RUN_IN_DISCOVERY",
    } for prefix, suite in suites for test in flatten(suite)]


def browser_inventory(environment: dict, diagnostics: Path) -> dict:
    browser_cli = ROOT / "frontend/node_modules/playwright/cli.js"
    configs = sorted((ROOT / "frontend").glob("playwright*.config.*"))
    configs += sorted((ROOT / "output").glob("release-server-*/playwright.config.*"))
    found = {}
    node = codex_verify.find_executable("node")
    # Import-time validation needs these fixtures even with --list. The empty
    # metadata is for discovery only: no application, fixture service or DB starts.
    with codex_verify.isolated_runtime(python=environment["E2E_PYTHON"]) as listing:
        stub = listing.database_path.parent
        (stub / "ui-fixture.json").write_text("{}", encoding="utf-8")
        return list_browser_configs(configs, browser_cli, node, {
            **environment, "IMPORT_WORKSPACE_OUTPUT": str(stub),
            "ALERT_APP_URL": environment["E2E_BASE_URL"], "ALERT_APP_ISOLATED": "1",
            "RECORDS_BELL_URL": environment["E2E_BASE_URL"], "RECORDS_BELL_ISOLATED": "1",
            "RECORDS_TOOLBAR_URL": environment["E2E_BASE_URL"], "RECORDS_TOOLBAR_ISOLATED": "1",
        }, diagnostics, found)


def list_browser_configs(configs, browser_cli, node, environment, diagnostics, found):
    for config in configs:
        command = [node, str(browser_cli), "test", "--list", "--reporter=json", "--config", str(config)]
        result = subprocess.run(command, cwd=ROOT / "frontend", env=environment,
                                encoding="utf-8", errors="replace", capture_output=True, check=False)
        relative = config.relative_to(ROOT).as_posix()
        log = diagnostics / f"{relative.replace('/', '__')}.log"
        log.write_text(result.stdout + result.stderr, encoding="utf-8")
        if result.returncode:
            found[relative] = {"exit_code": result.returncode, "diagnostic": str(log), "review_required": True}
            continue
        report = test_evidence.playwright_report(json.loads(result.stdout))
        found[relative] = {
            "sha256": digest(config),
            "tests": [
                {**row, "status": "NOT_RUN_IN_DISCOVERY", "list_reporter_status": row["status"],
                 "contract": row["title"], "risk": risk(row["title"]),
                 "decision": "keep", "environment": "configured Playwright project",
                 "selector": ["playwright", "test", "--config", relative, "--project", row["project"],
                              f"{row['file']}:{row['line']}", "-g", re.escape(row["title"].split(" › ")[-1]) + "$"]}
                for row in report["tests"]
            ],
        }
    return found


def historical_release(date: str, recipe: dict, current_paths: set[str]) -> dict:
    folder = ROOT / "output" / f"release-server-{date}"
    source_manifest = folder / recipe["source_manifest"]
    manifest = read_live_receipt(source_manifest)
    file_hashes = manifest.get("files", manifest)
    runs = []
    for group, filenames in recipe["runs"].items():
        for filename in filenames:
            path = folder / filename
            row = {"group": group, "source": path.relative_to(ROOT).as_posix(), "present": path.is_file()}
            if not path.is_file():
                runs.append(row)
                continue
            row["sha256"] = digest(path)
            if group.startswith("django"):
                row.update(test_evidence.django_log(test_evidence.read_log(path)))
                row["environment"] = group.removeprefix("django-")
                receipt = path.with_name(path.stem + "-result.json")
                if receipt.is_file():
                    result = json.loads(receipt.read_text(encoding="utf-8-sig"))
                    row["command_status"] = result.get("status")
                    row["exit_code"] = result.get("exit_code")
                    row["receipt"] = receipt.relative_to(ROOT).as_posix()
                elif "QUALITY GATE PASSED (" in test_evidence.read_log(path):
                    row["command_status"] = "PASS"
                    row["exit_code"] = 0
                if row["cleanup_failure_observed"] or row["test_summary"] == "FAILED":
                    row["command_status"] = "FAIL"
                for test in row["tests"]:
                    test.update(contract=contract(test["id"]), risk=risk(test["id"]), decision="keep")
            elif group == "node":
                row.update(test_evidence.node_spec_log(test_evidence.read_log(path)))
                row["environment"] = "Node spec reporter; historical file attribution may be missing"
                for test in row["tests"]:
                    test.update(contract=test["title"], risk=risk(test["title"]), decision="keep",
                                review_required="historical reporter omitted source ID")
            else:
                report = json.loads(path.read_text(encoding="utf-8-sig"))
                if "suites" in report and "config" in report:
                    row.update(test_evidence.playwright_report(report))
                else:
                    row["review_required"] = "operator receipt; not a Playwright JSON reporter"
            runs.append(row)
    pg_ids: dict[str, list[dict]] = {}
    for row in runs:
        if row["group"] == "django-postgresql":
            for test in row.get("tests", []):
                pg_ids.setdefault(test["id"], []).append({
                    "source": row["source"], "test_status": test["status"],
                    "command_status": row.get("command_status", "UNKNOWN"),
                    "cleanup_failure_observed": row.get("cleanup_failure_observed", False),
                })
    for row in runs:
        if row["group"] == "django-sqlite":
            for test in row.get("tests", []):
                if test.get("postgres_only"):
                    test["postgres_attempts"] = pg_ids.get(test["id"], [])
    return {
        "candidate": recipe["candidate"],
        "report": f"output/release-server-{date}/REPORT.md",
        "source_manifest": str(source_manifest.relative_to(ROOT).as_posix()),
        "source_manifest_hash": digest(source_manifest) if source_manifest.is_file() else None,
        "source_relation": "Release-level source manifest; individual attempt inputs may differ.",
        "source_comparison_status": "AVAILABLE" if manifest else "OPEN",
        "source_comparison": {
            "changed": sorted(path for path in current_paths & file_hashes.keys()
                              if digest(ROOT / path) != file_hashes[path]),
            "current_only": sorted(current_paths - file_hashes.keys()),
            "historical_missing_now": sorted(path for path in file_hashes
                                             if path.startswith(("apps/", "frontend/", "scripts/"))
                                             and not (ROOT / path).is_file()),
        } if manifest else None,
        "runs": runs,
        "operations": {
            group: [operation_reference(folder / filename) for filename in files]
            for group, files in recipe["operations"].items()
        },
    }


def main() -> None:
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--output", type=Path, required=True)
    parser.add_argument("--browser", action="store_true", help="Also run Playwright --list for each configuration.")
    parser.add_argument("--node-log", type=Path, help="Include a structured Node attempt from the release reporter.")
    parser.add_argument("--release-run", type=Path, action="append", default=[],
                        help="Include evidence from a release runner directory. Repeat to retain multiple attempts.")
    args = parser.parse_args()
    args.output.mkdir(parents=True, exist_ok=True)
    git = codex_verify.find_executable("git")
    discovery_start = release_gate.fingerprint(git)["sha256"] if args.release_run else None
    python = codex_verify.find_python()
    with codex_verify.isolated_runtime(python=python) as runtime:
        result = subprocess.run(
            [python, "-c", "import json; from scripts.test_inventory import django_discovery, tool_discovery; "
             "print(json.dumps([django_discovery(), tool_discovery()]))"],
            cwd=ROOT, env=runtime.environment, capture_output=True, check=False,
        )
        if result.returncode:
            sys.stderr.buffer.write(result.stderr)
            raise SystemExit(result.returncode)
        django, tools = json.loads(result.stdout.splitlines()[-1])
        browser = browser_inventory(runtime.environment, args.output) if args.browser else None
    test_files = {row["file"] for row in django if row["file"]}
    node = sorted(path.relative_to(ROOT).as_posix() for path in (ROOT / "frontend/scripts/tests").glob("*.test.mjs"))
    test_files.update(node)
    tool_tests = sorted(path.relative_to(ROOT).as_posix() for path in (ROOT / "scripts/tests").glob("test_*.py"))
    tool_tests.append("scripts/ai_behavior/test_transport.py")
    test_files.update(tool_tests)
    current_paths = test_files | {path.relative_to(ROOT).as_posix() for path in ROOT.glob("*requirements*") if path.is_file()}
    current_paths.add("frontend/package-lock.json")
    sources = json.loads(Path(__file__).with_name("release_test_sources.json").read_text(encoding="utf-8"))
    decisions = json.loads(Path(__file__).with_name("release_test_decisions.json").read_text(encoding="utf-8"))
    releases = {date: historical_release(date, recipe, current_paths) for date, recipe in sources.items()}
    node_attempt = None
    if args.node_log:
        node_attempt = test_evidence.node_events(test_evidence.read_log(args.node_log))
        node_attempt.update(source=str(args.node_log), sha256=digest(args.node_log))
        for row in node_attempt["tests"]:
            row.update(contract=row["title"], risk=risk(row["title"]), decision="keep")
    for release in releases.values():
        for run in release["runs"]:
            if run["group"] == "django-sqlite" and run.get("complete"):
                current = {row["id"] for row in django}
                previous = {row["id"] for row in run["tests"]}
                run["id_comparison_to_current_discovery"] = {
                    "matched": len(current & previous),
                    "historical_only": sorted(previous - current),
                    "discovered_but_absent_from_run": sorted(current - previous),
                }
    head = codex_verify.git_capture(git, ("rev-parse", "HEAD")).stdout.strip()
    discovery_end = release_gate.fingerprint(git)["sha256"] if args.release_run else None
    attempts = [release_run(directory, discovery_start if discovery_start == discovery_end else None)
                for directory in args.release_run]
    link_django_attempts(django, attempts)
    inventory = {
        "schema": 1,
        "head": head,
        "test_source_sha256": {path: digest(ROOT / path) for path in sorted(test_files)},
        "django": django,
        "inherited_implementations": dict(sorted(
            (name, count) for name, count in Counter(row["implementation"] for row in django).items() if count > 1
        )),
        "coverage_decisions": decisions,
        "node_files": node,
        "node_attempt": node_attempt,
        "playwright": browser,
        "tool_test_files": tool_tests,
        "tool_tests": tools,
        "releases": releases,
    }
    if attempts:
        inventory["release_attempts"] = attempts
        inventory["discovery_inputs"] = {"initial_sha256": discovery_start, "ending_sha256": discovery_end}
    (args.output / "catalog.json").write_text(json.dumps(inventory, ensure_ascii=False, indent=2) + "\n", encoding="utf-8")
    print(f"Django: {len(django)} IDs. Node: {len(node)} files. Tool tests: {len(tool_tests)} files.")


if __name__ == "__main__":
    main()
