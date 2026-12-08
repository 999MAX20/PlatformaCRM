"""Verify the installed frontend runtime used by the release evidence runner."""

import json
from pathlib import Path


def main() -> int:
    frontend = Path(__file__).resolve().parents[1] / "frontend"
    lock = json.loads((frontend / "package-lock.json").read_text(encoding="utf-8"))["packages"]
    installed = json.loads((frontend / "node_modules/.package-lock.json").read_text(encoding="utf-8"))["packages"]
    problems = []
    for package, entry in installed.items():
        target = lock.get(package)
        if not target or any(entry.get(key) != target.get(key) for key in ("version", "resolved", "integrity", "link")):
            problems.append(package)
            continue
        metadata = frontend / package / "package.json"
        if not metadata.is_file() or json.loads(metadata.read_text(encoding="utf-8")).get("version") != entry.get("version"):
            problems.append(package)
    if not installed:
        problems.append("Empty installed lock")
    for group in ("dependencies", "devDependencies"):
        for name in lock[""].get(group, {}):
            if f"node_modules/{name}" not in installed:
                problems.append(f"Missing {group}: {name}")
    for problem in sorted(set(problems)):
        print(problem)
    if not problems:
        print(f"Installed metadata matches the lock for {len(installed)} packages")
    return int(bool(problems))


if __name__ == "__main__":
    raise SystemExit(main())
