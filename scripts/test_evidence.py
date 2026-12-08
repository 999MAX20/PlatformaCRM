"""Read test results without turning a partial run or retry into a full pass."""

import json
import re
from pathlib import Path


DJANGO_START = re.compile(r"(test\w*) \(([\w.]+)\) \.\.\. ?")
DJANGO_FAILURE = re.compile(r"^(FAIL|ERROR): (test\w*) \(([\w.]+)\)", re.M)
DJANGO_RESULT = re.compile(r"^Ran (\d+) tests? in ([\d.]+)s\s*\n\s*(OK|FAILED)([^\n]*)", re.M)
NODE_RESULT = re.compile(r"^\s*([✔✖﹣]) (.+) \(([\d.]+)ms\)$", re.M)
PG_SKIP = re.compile(r"postgresql|has_select_for_update", re.I)


def read_log(path: Path) -> str:
    data = path.read_bytes()
    if data.startswith((b"\xff\xfe", b"\xfe\xff")):
        decoded = data.decode("utf-16")
    else:
        decoded = data.decode("utf-8-sig", errors="replace")
    return decoded.replace("\r\n", "\n")


def django_id(method: str, label: str) -> str:
    return label if label.rsplit(".", 1)[-1] == method else f"{label}.{method}"


def django_log(log: str) -> dict:
    # Django may write the outcome on another line after application logging.
    starts = [
        match for match in DJANGO_START.finditer(log)
        if not log[log.rfind("\n", 0, match.start()) + 1:match.start()].startswith(("FAIL:", "ERROR:"))
    ]
    failures = {}
    for state, method, label in DJANGO_FAILURE.findall(log):
        test_id = django_id(method, label)
        failures.setdefault(test_id, []).append(state)

    tests = []
    for index, match in enumerate(starts):
        end = starts[index + 1].start() if index + 1 < len(starts) else len(log)
        output = log[match.end():end]
        test_id = django_id(*match.groups())
        reasons = failures.get(test_id, [])
        skip = re.search(r"(?:^|\n)skipped (['\"])(.*?)\1", output)
        if skip:
            state = "SKIP"
        elif "ERROR" in reasons or re.search(r"^ERROR\b|\nERROR[ \t]*(?:\n|$)", output):
            state = "ERROR"
        elif reasons or re.search(r"^FAIL\b|\nFAIL[ \t]*(?:\n|$)", output):
            state = "FAIL"
        elif re.search(r"(?:^|\n)ok(?:\s|$)", output):
            state = "PASS"
        else:
            state = "UNKNOWN"
        row = {"id": test_id, "status": state}
        if skip:
            row.update(skip_reason=skip[2], postgres_only=bool(PG_SKIP.search(skip[2])))
        if reasons:
            row["failure_records"] = len(reasons)
        tests.append(row)

    summary = DJANGO_RESULT.search(log)
    discovered = re.search(r"Found (\d+) test\(s\)\.", log)
    expected = int(discovered[1]) if discovered else None
    counts = {}
    if summary:
        counts = {key: int(value) for key, value in re.findall(r"(\w+)=(\d+)", summary[4])}
    timings = {}
    for event in re.findall(r"^CRM_TEST_DURATION (.+)$", log, re.M):
        row = json.loads(event)
        timings[row["id"]] = row["seconds"]
    for test in tests:
        if test["id"] in timings:
            test["fixture_and_test_seconds"] = timings[test["id"]]
    phases = {
        phase: float(seconds)
        for phase, seconds in re.findall(r"^(\S[^\n]+?) took ([\d.]+)s\s*$", log, re.M)
        if phase.startswith(("Total database", "Total run", "  Creating"))
    }
    complete = bool(
        summary
        and bool(tests)
        and len(tests) == int(summary[1])
        and (expected is None or len(tests) == expected)
        and all(test["status"] != "UNKNOWN" for test in tests)
        and sum(test["status"] == "SKIP" for test in tests) == counts.get("skipped", 0)
        and len({test["id"] for test in tests}) == len(tests)
    )
    return {
        "tests": tests,
        "discovered_count": expected,
        "reported_count": int(summary[1]) if summary else None,
        "duration_seconds": float(summary[2]) if summary else None,
        "test_summary": summary[3] if summary else None,
        "summary_counts": counts,
        "phase_seconds": phases,
        "complete": complete,
        "cleanup_failure_observed": bool(
            re.search(r"being accessed by other users|Exception .*destroying test database", log, re.I)
        ),
    }


def node_spec_log(log: str) -> dict:
    """Parse historical spec output. The reporter omits paths for passing tests."""
    main = log.split("✖ failing tests:", 1)[0]
    tests = [
        {
            "title": title,
            "status": {"✔": "PASS", "✖": "FAIL", "﹣": "SKIP"}[marker],
            "duration_seconds": float(ms) / 1000,
        }
        for marker, title, ms in NODE_RESULT.findall(main)
    ]
    counts = {
        key: int(value)
        for key, value in re.findall(r"^ℹ (tests|pass|fail|cancelled|skipped|todo) (\d+)$", main, re.M)
    }
    duration = re.search(r"^ℹ duration_ms ([\d.]+)$", main, re.M)
    complete = (
        bool(tests)
        and counts.get("tests") == len(tests)
        and all(sum(test["status"] == state for test in tests) == counts.get(key, 0)
                for state, key in (("PASS", "pass"), ("FAIL", "fail"), ("SKIP", "skipped")))
        and not counts.get("cancelled")
        and not counts.get("todo")
    )
    return {
        "tests": tests,
        "summary_counts": counts,
        "duration_seconds": float(duration[1]) / 1000 if duration else None,
        "complete": complete,
    }


def node_events(log: str) -> dict:
    tests, summaries = [], []
    occurrences = {}
    for line in log.split("\n"):
        try:
            event = json.loads(line)
        except ValueError:
            continue
        if not isinstance(event, dict):
            continue
        if event.get("type") == "test:summary" and "counts" in event:
            summaries.append(event)
        elif event.get("type") in {"test:pass", "test:fail"} and not event.get("suite"):
            state = "SKIP" if event.get("skip") else "TODO" if event.get("todo") else (
                "PASS" if event["type"] == "test:pass" else "FAIL"
            )
            file = (event.get("file") or "").replace("\\", "/").rsplit("/frontend/", 1)[-1]
            key = f'{file}:{event.get("line")}:{event.get("column")}:{event["title"]}'
            occurrences[key] = occurrences.get(key, 0) + 1
            tests.append({
                "id": f"{key}#{occurrences[key]}",
                "instance": occurrences[key],
                "file": file,
                "title": event["title"],
                "status": state,
                "duration_seconds": event["durationSeconds"],
                "skip_reason": event.get("skip"),
            })
    counts = summaries[0]["counts"] if len(summaries) == 1 else {}
    complete = (
        bool(tests)
        and counts.get("tests") == len(tests)
        and counts.get("passed") == sum(row["status"] == "PASS" for row in tests)
        and not counts.get("cancelled")
        and not counts.get("todo")
        and len(tests) == len({row["id"] for row in tests})
    )
    return {"tests": tests, "complete": complete, "summary_counts": counts}


def playwright_report(report: dict) -> dict:
    rows = []
    occurrences = {}

    def visit(suite: dict, parents: tuple[str, ...]) -> None:
        titles = (*parents, suite["title"]) if suite.get("title") and not suite.get("file") == suite["title"] else parents
        for spec in suite.get("specs", []):
            for test in spec.get("tests", []):
                key = f'{test["projectName"]}:{spec["file"]}:{spec["id"]}'
                occurrences[key] = occurrences.get(key, 0) + 1
                rows.append({
                    "id": f"{key}#{occurrences[key]}",
                    "instance": occurrences[key],
                    "project": test["projectName"],
                    "file": spec["file"],
                    "line": spec["line"],
                    "title": " › ".join((*titles, spec["title"])),
                    "status": test["status"],
                    "expected_status": test["expectedStatus"],
                    "attempts": [
                        {"retry": result["retry"], "status": result["status"],
                         "duration_seconds": result["duration"] / 1000}
                        for result in test.get("results", [])
                    ],
                })
        for child in suite.get("suites", []):
            visit(child, titles)

    for suite in report["suites"]:
        visit(suite, ())
    return {"tests": rows, "stats": report.get("stats", {}), "config": report["config"].get("configFile")}
