import hashlib
import json
import os
import sys
from contextlib import contextmanager
from pathlib import Path
from tempfile import TemporaryDirectory
from types import SimpleNamespace
from unittest import TestCase
from unittest.mock import patch

from scripts.codex_verify import Stage
from scripts.release_gate import (
    MANIFEST, MANIFEST_PATH, POSTGRES_LOG, POSTGRES_SELECTION, POSTGRES_STAGE, collect, environment_snapshot,
    evaluate, fingerprint, main as reconcile_operator_receipts, operator_evidence, postgres_reconciliation,
    prepare_locked_install, recorded_inputs_unchanged, run_logged, run_postgres,
)
from scripts.test_evidence import django_log, node_events, node_spec_log, read_log
from scripts.test_inventory import historical_release, link_django_attempts, list_browser_configs, release_run


TEST_ID = "apps.money.tests.RaceTests.test_once"
IDENTITY = "candidate-inputs"


class ReleaseEvidenceTests(TestCase):
    def setUp(self):
        self.sqlite = django_log(
            "Found 1 test(s).\n"
            f"test_once ({TEST_ID}) ... skipped 'Requires PostgreSQL row locks'\n"
            "Ran 1 test in 0.012s\n\nOK (skipped=1)\n"
        )
        self.postgres = {
            **django_log(f"test_once ({TEST_ID}) ... ok\nRan 1 test in 0.014s\n\nOK\n"),
            "input_sha256": IDENTITY,
            "exit_code": 0,
            "cluster_cleanup_exit_code": 0,
        }

    def test_exact_pass_with_clean_teardown_matches_skip(self):
        coverage = postgres_reconciliation(self.sqlite, self.postgres, IDENTITY)
        self.assertEqual(coverage["proven"], [TEST_ID])
        self.assertEqual(coverage["uncovered"], [])

    def test_pass_from_other_inputs_or_other_test_does_not_match(self):
        for postgres in (
            {**self.postgres, "input_sha256": "older-candidate"},
            {**self.postgres, "tests": [{"id": TEST_ID + "_similar", "status": "PASS"}]},
        ):
            with self.subTest(postgres=postgres):
                self.assertEqual(postgres_reconciliation(self.sqlite, postgres, IDENTITY)["uncovered"], [TEST_ID])

    def test_test_summary_ok_with_database_or_cluster_cleanup_failure_is_not_usable(self):
        for update in (
            {"exit_code": 1, "cleanup_failure_observed": True},
            {"cluster_cleanup_exit_code": 1},
            {"complete": False},
            {"exit_code": None},
        ):
            with self.subTest(update=update):
                self.assertEqual(
                    postgres_reconciliation(self.sqlite, {**self.postgres, **update}, IDENTITY)["uncovered"],
                    [TEST_ID],
                )

    def test_skip_and_partial_result_keep_group_open(self):
        groups = {
            "django-sqlite": {"stages": ["SQLite"]},
            "django-postgresql": {"stages": ["PostgreSQL"]},
            "browser": {"stages": ["Browser"]},
        }
        stages = {"SQLite": {"status": "PASS"}}
        coverage = postgres_reconciliation({**self.sqlite, "complete": False}, None, IDENTITY)
        results = evaluate(groups, stages, coverage, inputs_unchanged=True)
        self.assertEqual({result["status"] for result in results.values()}, {"OPEN"})
        self.assertEqual(coverage["uncovered"], [TEST_ID])

    def test_postgres_pass_stays_observed_without_complete_matching_inputs(self):
        for sqlite, unchanged in ((self.sqlite, False), ({**self.sqlite, "complete": False}, True)):
            with self.subTest(sqlite_complete=sqlite["complete"], inputs_unchanged=unchanged):
                coverage = postgres_reconciliation(sqlite, self.postgres, IDENTITY, inputs_unchanged=unchanged)
                self.assertEqual(coverage["observed_postgres_passes"], [TEST_ID])
                self.assertEqual(coverage["proven"], [])
                self.assertEqual(coverage["uncovered"], [TEST_ID])
                self.assertFalse(coverage["postgres_valid"])

    def test_source_changes_invalidate_a_previously_passing_stage(self):
        groups = {"runner": {"stages": ["Runner"]}}
        stages = {"Runner": {"status": "PASS"}}
        self.assertEqual(evaluate(groups, stages, {}, inputs_unchanged=False)["runner"]["status"], "OPEN")
        self.assertEqual(evaluate(groups, stages, {}, inputs_unchanged=True)["runner"]["status"], "PASS")

    def test_incomplete_log_preserves_failures_printed_after_application_logs(self):
        log = (
            'Found 4 test(s).\n'
            'test_pass (apps.demo.TestCase.test_pass) ... {"level":"ERROR"}\nok\n'
            'test_fail (apps.demo.TestCase.test_fail) ... {"level":"INFO"}\nFAIL\n'
            'test_error (apps.demo.TestCase.test_error) ... {"level":"INFO"}\nERROR\n'
            'test_pending (apps.demo.TestCase.test_pending) ... '
        )
        result = django_log(log)
        self.assertEqual(
            [(row["id"].rsplit(".", 1)[-1], row["status"]) for row in result["tests"]],
            [("test_pass", "PASS"), ("test_fail", "FAIL"), ("test_error", "ERROR"), ("test_pending", "UNKNOWN")],
        )
        self.assertFalse(result["complete"])

    def test_clean_npm_install_receives_only_local_archives_named_in_the_lock(self):
        with TemporaryDirectory() as directory:
            frontend = Path(directory) / "frontend"
            vendor = frontend / "vendor"
            vendor.mkdir(parents=True)
            archive = vendor / "locked package.tgz"
            archive.write_bytes(b"locked archive contents")
            (vendor / "unrelated.tgz").write_bytes(b"not named by the lock")
            (frontend / "package.json").write_text("{}", encoding="utf-8")
            (frontend / "package-lock.json").write_text(json.dumps({"packages": {
                "node_modules/local": {"resolved": "file:vendor/locked%20package.tgz"},
                "node_modules/remote": {"resolved": "https://registry.npmjs.org/remote/-/remote-1.tgz"},
            }}), encoding="utf-8")

            install = Path(directory) / "install"
            prepare_locked_install(frontend, install)

            self.assertEqual((install / "vendor" / archive.name).read_bytes(), archive.read_bytes())
            self.assertFalse((install / "vendor/unrelated.tgz").exists())
            for filename in ("package.json", "package-lock.json"):
                self.assertEqual((install / filename).read_bytes(), (frontend / filename).read_bytes())

    def test_missing_or_external_npm_archive_cannot_create_an_install_tree(self):
        with TemporaryDirectory() as directory:
            frontend = Path(directory) / "frontend"
            frontend.mkdir()
            (frontend.parent / "outside.tgz").write_bytes(b"not a project dependency")
            for resolved in ("file:vendor/missing.tgz", "file:%2e%2e/outside.tgz"):
                with self.subTest(resolved=resolved):
                    (frontend / "package-lock.json").write_text(json.dumps({"packages": {
                        "node_modules/local": {"resolved": resolved},
                    }}), encoding="utf-8")
                    install = Path(directory) / "install"
                    with self.assertRaisesRegex(ValueError, "Locked npm archive is missing or outside frontend"):
                        prepare_locked_install(frontend, install)
                    self.assertFalse(install.exists())

    def test_windows_environment_identity_does_not_depend_on_wmi(self):
        with (
            patch("scripts.release_gate.sys.platform", "win32"),
            patch("scripts.release_gate.sys.getwindowsversion", return_value=SimpleNamespace(
                platform_version=(10, 0, 22631),
            ), create=True),
            patch("scripts.release_gate.platform.platform", side_effect=KeyError("BuildType")),
            patch("scripts.release_gate.subprocess.check_output", side_effect=['["3.12.16", []]', "v24.11.0"]),
        ):
            snapshot = environment_snapshot("python", "node", {})
        self.assertEqual(snapshot["platform"], "Windows NT 10.0.22631")

    def test_operator_result_requires_matching_archive_log_and_complete_receipt(self):
        with TemporaryDirectory() as directory:
            root = Path(directory)
            archive = root / "candidate.tar"
            archive.write_bytes(b"synthetic archive")
            digest = hashlib.sha256(archive.read_bytes()).hexdigest()
            log = root / "stand-smoke.log"
            log.write_bytes(b"synthetic smoke result")
            receipt = {
                "artifact_sha256": digest, "status": "PASS", "exit_code": 0, "command": ["smoke"],
                "coverage": "health and signed-in role", "environment": "synthetic stand",
                "log": log.name, "log_sha256": hashlib.sha256(log.read_bytes()).hexdigest(),
            }
            manifest = root / "operator.json"
            payload = {"archive": archive.name, "input_sha256": IDENTITY,
                       "artifact_sha256": digest, "groups": {"postdeploy-smoke": receipt}}
            manifest.write_text(json.dumps(payload), encoding="utf-8")
            self.assertEqual(operator_evidence(manifest, IDENTITY)["postdeploy-smoke"]["status"], "PASS")
            receipt["coverage"] = ""
            manifest.write_text(json.dumps(payload), encoding="utf-8")
            self.assertEqual(operator_evidence(manifest, IDENTITY)["postdeploy-smoke"]["status"], "OPEN")
            with self.assertRaisesRegex(ValueError, "different source"):
                operator_evidence(manifest, "different")
            log.write_bytes(b"changed")
            with self.assertRaisesRegex(ValueError, "log hash"):
                operator_evidence(manifest, IDENTITY)

    def test_subtest_failure_overrides_interleaved_ok_for_parent(self):
        outcome = django_log(
            f"test_once ({TEST_ID}) ... provider disabled\nok\n"
            f"FAIL: test_once ({TEST_ID}) (role='manager')\n"
            "Ran 1 test in 0.014s\n\nFAILED (failures=1)\n"
        )
        self.assertEqual(outcome["tests"], [{"id": TEST_ID, "status": "FAIL", "failure_records": 1}])
        self.assertTrue(outcome["complete"])

    def test_node_summary_does_not_count_reprinted_failures_as_retries(self):
        outcome = node_spec_log(
            "✔ good (1ms)\n✖ bad (2ms)\nℹ tests 2\nℹ pass 1\nℹ fail 1\n"
            "✖ failing tests:\n✖ bad (2ms)\n"
        )
        self.assertTrue(outcome["complete"])
        self.assertEqual([test["status"] for test in outcome["tests"]], ["PASS", "FAIL"])

    def test_node_jsonl_preserves_unicode_and_parameterized_instances(self):
        event = {"type": "test:pass", "file": "scripts/tests/locale.test.mjs", "line": 10, "column": 1,
                 "title": "render text\u2028with a line separator", "durationSeconds": 0.01}
        summary = {"type": "test:summary", "counts": {"tests": 2, "passed": 2}}
        outcome = node_events("\n".join(json.dumps(row, ensure_ascii=False) for row in (event, event, summary)))
        self.assertTrue(outcome["complete"])
        self.assertEqual([row["instance"] for row in outcome["tests"]], [1, 2])

    def test_wall_time_survives_parsing_suite_duration(self):
        with TemporaryDirectory() as directory:
            stage = SimpleNamespace(name="Django tests", cwd=directory, command=(
                sys.executable, "-c", "print('Ran 0 tests in 0.000s\\n\\nOK')",
            ))
            result = run_logged(stage, os.environ, Path(directory), 1)
            self.assertEqual(result["exit_code"], 0)
            wall = result["duration_seconds"]
            parsed = django_log(read_log(Path(directory) / result["log"]))
            result.update(parsed)
        self.assertEqual(result["duration_seconds"], 0.0)
        self.assertGreater(wall, 0.0)
        self.assertEqual(result["wall_seconds"], wall)

    def test_failed_postgres_start_attempts_stop_on_the_owned_cluster(self):
        def stage_type(name, command):
            return SimpleNamespace(name=name, command=command)

        receipts = [
            {"status": "PASS", "exit_code": 0}, {"status": "FAIL", "exit_code": 1, "log": "91.log"},
            {"status": "FAIL", "exit_code": 1, "wall_seconds": 0.5},
            {"status": "PASS", "exit_code": 0, "wall_seconds": 0.1},
        ]
        with TemporaryDirectory() as directory, patch("scripts.release_gate.run_logged", side_effect=receipts) as run:
            root = Path(directory)
            result = run_postgres(stage_type, self.sqlite, sys.executable, {}, root, IDENTITY, root, 12345)
        stages = [call.args[0] for call in run.call_args_list]
        self.assertEqual([stage.name for stage in stages], [
            "PostgreSQL init", "PostgreSQL start", "PostgreSQL stop", "PostgreSQL emergency stop",
        ])
        self.assertEqual(len({stage.command[2] for stage in stages}), 1)
        self.assertTrue(Path(stages[1].command[2]).parent.name.startswith("crm-release-pg-"))
        self.assertEqual(result["log"], "91.log")
        self.assertEqual(result["cluster_cleanup_exit_code"], 1)
        self.assertEqual(result["cluster_emergency_cleanup_exit_code"], 0)
        self.assertEqual(result["cluster_phases"]["stop"]["wall_seconds"], 0.5)
        self.assertEqual(result["cluster_phases"]["emergency_stop"]["wall_seconds"], 0.1)
        self.assertEqual(result["status"], "FAIL")
        self.assertEqual(postgres_reconciliation(self.sqlite, result, IDENTITY)["uncovered"], [TEST_ID])

    def test_postgres_directory_cleanup_failure_preserves_test_observations(self):
        @contextmanager
        def failing_cleanup(directory):
            yield directory
            raise PermissionError("temporary directory is still in use")

        runtime_result = {**self.postgres, "status": "PASS"}
        with TemporaryDirectory() as directory:
            root = Path(directory)
            with (
                patch("scripts.release_gate.tempfile.TemporaryDirectory", return_value=failing_cleanup(directory)),
                patch("scripts.release_gate.run_postgres_cluster", return_value=runtime_result),
            ):
                result = run_postgres(None, self.sqlite, sys.executable, {}, root, IDENTITY, root, 12345)
        self.assertEqual(result["status"], "FAIL")
        self.assertEqual(result["exit_code"], 0)
        self.assertTrue(result["cleanup_failure_observed"])
        self.assertEqual(result["tests"], self.postgres["tests"])
        self.assertEqual(postgres_reconciliation(self.sqlite, result, IDENTITY)["uncovered"], [TEST_ID])

    def test_dependency_sources_are_part_of_the_release_fingerprint(self):
        files = ("requirements.in", "requirements.txt", "requirements-dev.in", "requirements-dev.txt")

        def git_result(command, **kwargs):
            if "ls-files" in command:
                return "\0".join(name for name in files if name in command).encode("utf-8")
            return "candidate-head\n"

        with TemporaryDirectory() as directory:
            root = Path(directory)
            for name in files:
                (root / name).write_text("package>=1\n", encoding="utf-8")
            with (
                patch("scripts.release_gate.ROOT", root),
                patch("scripts.release_gate.subprocess.check_output", side_effect=git_result),
            ):
                first = fingerprint("git")
                (root / "requirements-dev.in").write_text("package>=2\n", encoding="utf-8")
                second = fingerprint("git")
        self.assertEqual(set(first["files"]), set(files))
        self.assertEqual(first["files"]["requirements-dev.txt"], second["files"]["requirements-dev.txt"])
        self.assertNotEqual(first["sha256"], second["sha256"])

    def test_collector_preserves_postgres_attempt_before_and_after_execution(self):
        for unchanged in (True, False):
            with self.subTest(inputs_unchanged=unchanged):
                self.assert_collector_postgres_attempt(unchanged)

    def assert_collector_postgres_attempt(self, unchanged):
        def fake_command(stage, environment, output, sequence):
            name = f"{sequence:02d}.log"
            result = "skipped 'Requires PostgreSQL'" if stage.name == "Django tests" else "ok"
            summary = "OK (skipped=1)" if stage.name == "Django tests" else "OK"
            (output / name).write_text(
                f"Found 1 test(s).\ntest_once ({TEST_ID}) ... {result}\nRan 1 test in 0.1s\n\n{summary}\n",
                encoding="utf-8",
            )
            return {"status": "PASS", "exit_code": 0, "log": name}

        def fake_postgres(stage_type, sqlite, python, environment, directory, identity, pg_bin, port, **kwargs):
            attempts = json.loads(read_log(directory / "attempts.json"))
            self.assertEqual(attempts["Django tests"]["tests"][0]["status"], "SKIP")
            self.assertEqual(attempts[POSTGRES_STAGE], {
                "status": "RUNNING", "log": POSTGRES_LOG, "selection": POSTGRES_SELECTION, "input_sha256": identity,
            })
            return {**self.postgres, "status": "PASS"}

        with TemporaryDirectory() as directory:
            root = Path(directory)
            frontend = root / "frontend"
            frontend.mkdir()
            for filename in ("package.json", "package-lock.json"):
                (frontend / filename).write_text("{}", encoding="utf-8")
            output = root / "attempt"
            runtime = SimpleNamespace(environment={}, django_port=8010, frontend_port=5180)
            manifest_sha = hashlib.sha256(MANIFEST.read_bytes()).hexdigest()
            inputs = {"sha256": IDENTITY, "files": {MANIFEST_PATH: manifest_sha}}
            ending = inputs if unchanged else {**inputs, "sha256": "changed-during-tests"}
            with (
                patch("scripts.release_gate.ROOT", root),
                patch("scripts.release_gate.shutil.which", return_value="node"),
                patch("scripts.release_gate.fingerprint", side_effect=(inputs, ending)),
                patch("scripts.release_gate.environment_snapshot", return_value={}),
                patch("scripts.release_gate.run_logged", side_effect=fake_command),
                patch("scripts.release_gate.run_postgres", side_effect=fake_postgres),
            ):
                collect([Stage("Django tests", (sys.executable,))], runtime, output, root, python=sys.executable,
                        git="git", stage_type=Stage, find_port=lambda _: 20000, check_ports=lambda _: None)
            recorded = json.loads(read_log(output / "attempts.json"))
            receipt = json.loads(read_log(output / "release-result.json"))
        self.assertEqual(recorded[POSTGRES_STAGE]["status"], "PASS")
        self.assertEqual(receipt["postgresql_coverage"]["observed_postgres_passes"], [TEST_ID])
        self.assertEqual(receipt["postgresql_coverage"]["proven"], [TEST_ID] if unchanged else [])
        self.assertEqual(receipt["manifest_source_sha256"], manifest_sha)
        self.assertTrue(receipt["manifest_matches_input"])
        self.assertIn("django-postgresql", receipt["manifest"]["groups"])

    def test_operator_reconciliation_uses_candidate_manifest_after_current_groups_change(self):
        groups = {"candidate-check": {"stages": ["Original mandatory test"]},
                  "on-stand": {"phase": "after-cutover"}}
        with TemporaryDirectory() as directory:
            root = Path(directory)
            archive, log = root / "candidate.tar", root / "stand.log"
            archive.write_bytes(b"synthetic archive")
            log.write_bytes(b"observed synthetic smoke")
            artifact = hashlib.sha256(archive.read_bytes()).hexdigest()
            operator = root / "operator.json"
            operator.write_text(json.dumps({
                "input_sha256": IDENTITY, "archive": archive.name, "artifact_sha256": artifact,
                "groups": {"on-stand": {
                    "status": "PASS", "exit_code": 0, "command": ["smoke"], "environment": "synthetic stand",
                    "coverage": "health", "artifact_sha256": artifact, "log": log.name,
                    "log_sha256": hashlib.sha256(log.read_bytes()).hexdigest(),
                }},
            }), encoding="utf-8")
            changed_manifest = root / "changed-manifest.json"
            changed_manifest.write_text(json.dumps({"groups": {"on-stand": groups["on-stand"]}}), encoding="utf-8")
            for label in ("embedded", "legacy"):
                with self.subTest(format=label):
                    source = root / f"{label}.json"
                    output = root / f"{label}-reconciled.json"
                    receipt = {"input_sha256": IDENTITY, "ending_input_sha256": IDENTITY, "environment_unchanged": True,
                               "stages": {}, "postgresql_coverage": {},
                               "groups": {name: {**group, "status": "OPEN", "reasons": []} for name, group in groups.items()}}
                    if label == "embedded":
                        receipt.update(manifest={"schema": 1, "groups": groups}, manifest_matches_input=True)
                    source.write_text(json.dumps(receipt), encoding="utf-8")
                    with patch("scripts.release_gate.MANIFEST", changed_manifest):
                        exit_code = reconcile_operator_receipts([str(source), "--operator-receipts", str(operator),
                                                                 "--output", str(output)])
                    outcomes = json.loads(read_log(output))["groups"]
                    self.assertEqual(exit_code, 1)
                    self.assertEqual(outcomes["on-stand"]["status"], "PASS")
                    self.assertEqual(outcomes["candidate-check"]["status"], "OPEN")
                    self.assertEqual(outcomes["candidate-check"]["reasons"], ["Missing results: Original mandatory test"])

    def test_recorded_manifest_mismatch_prevents_replay_of_passing_groups(self):
        self.assertFalse(recorded_inputs_unchanged({
            "input_sha256": IDENTITY, "ending_input_sha256": IDENTITY, "environment_unchanged": True,
            "manifest": {"groups": {"candidate-check": {"stages": ["Original mandatory test"]}}},
            "manifest_matches_input": False,
        }))


class ReleaseInventoryTests(TestCase):
    def setUp(self):
        temporary = TemporaryDirectory()
        self.addCleanup(temporary.cleanup)
        self.root = Path(temporary.name)
        self.write_json("inputs.json", {"sha256": IDENTITY})

    def write_json(self, name, payload):
        (self.root / name).write_text(json.dumps(payload), encoding="utf-8")

    def test_finished_attempt_keeps_postgres_result_for_its_own_input(self):
        self.write_json("release-result.json", {
            "input_sha256": IDENTITY, "ending_input_sha256": IDENTITY, "environment_unchanged": True,
            "groups": {"django-postgresql": {"status": "PASS", "stages": [POSTGRES_STAGE]}},
            "stages": {
                "Django tests": {"status": "PASS", "tests": [{"id": TEST_ID, "status": "SKIP"}]},
                "PostgreSQL-only Django tests": {"status": "PASS", "tests": [
                    {"id": TEST_ID, "status": "PASS"}, {"id": "removed-test", "status": "PASS"},
                ]},
            },
            "postgresql_coverage": {"required": [TEST_ID], "proven": [TEST_ID], "uncovered": []},
        })
        exact = release_run(self.root, IDENTITY)
        drifted = release_run(self.root, "new-inputs")
        self.assertEqual(exact["groups"]["django-postgresql"]["status"], "PASS")
        self.assertEqual(drifted["groups"]["django-postgresql"]["status"], "OPEN")
        self.assertEqual(drifted["groups"]["django-postgresql"]["recorded_status"], "PASS")
        self.assertEqual(drifted["postgresql_coverage"]["proven"], [TEST_ID])
        rows = [{"id": TEST_ID, "result": "NOT_RUN_IN_DISCOVERY"}]
        link_django_attempts(rows, [exact, drifted])
        self.assertEqual(rows[0]["result"], "NOT_RUN_IN_DISCOVERY")
        self.assertEqual([(r["run"], r["status"]) for r in rows[0]["release_observations"]],
                         [(0, "SKIP"), (0, "PASS"), (1, "SKIP"), (1, "PASS")])
        self.assertEqual(exact["stages"]["PostgreSQL-only Django tests"]["observed_ids_absent_from_catalogue"],
                         ["removed-test"])

    def test_live_attempt_preserves_skip_and_waits_for_postgres_and_final_receipt(self):
        self.write_json("attempts.json", {"Django tests": {"status": "RUNNING", "log": "08.log"}})
        (self.root / "08.log").write_text(
            "Found 2 test(s).\n" f"test_once ({TEST_ID}) ... skipped 'Requires PostgreSQL row locks'\n"
            "CRM_TEST_DURATION {\"id\":", encoding="utf-8",
        )
        attempt = release_run(self.root, IDENTITY)
        self.assertFalse(attempt["finished_receipt"])
        self.assertEqual(attempt["groups"]["django-sqlite"]["stage_status"], {"Django tests": "RUNNING"})
        self.assertFalse(attempt["postgresql_coverage"]["sqlite_complete"])
        self.assertEqual(attempt["postgresql_coverage"]["uncovered"], [TEST_ID])
        self.assertEqual({group["status"] for group in attempt["groups"].values()}, {"OPEN"})

    def test_observed_postgres_pass_alone_does_not_cover_a_skip(self):
        (self.root / "08.log").write_text(
            f"test_once ({TEST_ID}) ... skipped 'Requires PostgreSQL'\nRan 1 test in 0.1s\n\nOK (skipped=1)\n",
            encoding="utf-8",
        )
        (self.root / POSTGRES_LOG).write_text(
            f"test_once ({TEST_ID}) ... ok\nRan 1 test in 0.1s\n\nOK\n", encoding="utf-8",
        )
        self.write_json(POSTGRES_SELECTION, [TEST_ID])
        for attempt_status in ("RUNNING", "OBSERVED_ONLY"):
            with self.subTest(attempt_status=attempt_status):
                stages = {"Django tests": {"status": "PASS", "log": "08.log"}}
                if attempt_status == "RUNNING":
                    stages[POSTGRES_STAGE] = {"status": "RUNNING", "log": POSTGRES_LOG}
                self.write_json("attempts.json", stages)
                attempt = release_run(self.root, IDENTITY)
                self.assertEqual(attempt["stages"][POSTGRES_STAGE]["status"], attempt_status)
                self.assertEqual(attempt["stages"][POSTGRES_STAGE]["tests"], [{"id": TEST_ID, "status": "PASS"}])
                self.assertEqual(attempt["groups"]["django-postgresql"]["status"], "OPEN")
                self.assertEqual(attempt["postgresql_coverage"]["uncovered"], [TEST_ID])
        (self.root / "attempts.json").unlink()
        self.assertEqual(release_run(self.root, IDENTITY)["source"], str((self.root / POSTGRES_LOG).resolve()))

    def test_playwright_listing_status_is_discovery_only(self):
        config = self.root / "playwright.config.ts"
        config.write_text("// test fixture\n", encoding="utf-8")
        listing = {"config": {}, "stats": {}, "suites": [{"title": "demo.spec.ts", "file": "demo.spec.ts", "specs": [{
            "title": "dynamically listed case", "line": 10, "file": "demo.spec.ts", "id": "runtime-id",
            "tests": [{"projectName": "mobile", "status": "skipped", "expectedStatus": "passed"}],
        }]}]}
        with (
            patch("scripts.test_inventory.ROOT", self.root),
            patch("scripts.test_inventory.subprocess.run", return_value=SimpleNamespace(
                stdout=json.dumps(listing), stderr="", returncode=0,
            )),
        ):
            out = list_browser_configs([config], self.root / "cli.js", "node", {}, self.root, {})
        row = out[config.name]["tests"][0]
        self.assertEqual(row["status"], "NOT_RUN_IN_DISCOVERY")
        self.assertEqual(row["list_reporter_status"], "skipped")
        self.assertEqual(row["attempts"], [])

    def test_missing_historical_artifacts_leave_evidence_open(self):
        recipe = {"candidate": "previous", "source_manifest": "missing.json",
                  "runs": {"django-sqlite": ["08.log"]}, "operations": {"server-artifact": ["archive.json"]}}
        with patch("scripts.test_inventory.ROOT", self.root):
            summary = historical_release("20261127", recipe, {"apps/example/tests.py"})
        self.assertEqual(summary["source_comparison_status"], "OPEN")
        self.assertIsNone(summary["source_comparison"])
        self.assertFalse(summary["runs"][0]["present"])
        self.assertEqual(summary["operations"]["server-artifact"][0]["source_status"], "MISSING")
