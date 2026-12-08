"""Build the regular frontend and widget in an owned release evidence directory."""

import argparse
import os
from pathlib import Path
import subprocess
import time


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("destination", type=Path)
    parser.add_argument("--node", required=True)
    args = parser.parse_args()
    if os.environ.get("ZANI_QUALITY_GATE") != "1":
        parser.error("Requires the isolated release environment.")
    destination = args.destination.resolve()
    destination.mkdir(parents=True, exist_ok=False)
    frontend = Path(__file__).resolve().parents[1] / "frontend"
    vite = "node_modules/vite/bin/vite.js"
    commands = (
        ("i18n", ("scripts/check-i18n.mjs",)),
        ("typescript", ("node_modules/typescript/bin/tsc", "-b")),
        ("application", (vite, "build", "--outDir", str(destination))),
        ("widget", (vite, "build", "--config", "widget/vite.config.ts", "--outDir", str(destination / "widget"))),
    )
    for name, argv in commands:
        start = time.perf_counter()
        result = subprocess.run([args.node, *argv], cwd=frontend, check=False)
        print(f"{name}: exit {result.returncode}, {time.perf_counter() - start:.3f}s", flush=True)
        if result.returncode:
            return result.returncode
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
