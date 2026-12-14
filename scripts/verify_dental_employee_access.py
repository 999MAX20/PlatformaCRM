"""Run the dental employee matrix against disposable data, with no delivery."""
from pathlib import Path
import argparse
import secrets
import shutil
import subprocess
import sys
import time

ROOT = Path(__file__).resolve().parents[1]
sys.path.insert(0, str(ROOT))
from scripts.codex_verify import isolated_runtime


# Each command owns a fresh database. The five-role suite deliberately has
# no legacy assignments. Other suites import older synthetic clinical fixtures.
CLINICAL_SUITES = {
    "roles": ("clinical", "medical-roles.spec.ts", ("ROLES", "TEMPLATES")),
    "rollout": ("clinical", "medical-rollout.spec.ts", ("ROLLOUT", "TEMPLATES")),
    "duty": ("reception-duty", "medical-reception-duty.spec.ts", ("FILES",)),
}


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--suite", choices=("employees", *CLINICAL_SUITES), default="employees")
    suite = parser.parse_args().suite
    node = shutil.which("node")
    if not node:
        raise SystemExit("Node.js is required for the browser check.")
    directory = ROOT / "output" / "dental-employee-access" / str(time.time_ns())
    directory.mkdir(parents=True)
    print(directory, flush=True)
    with isolated_runtime(python=sys.executable) as runtime:
        env = runtime.environment | {
            "E2E_LOGOUT_FIXTURE": "1", "E2E_PASSWORD": secrets.token_urlsafe(24) + "5X",
            "E2E_MEDICAL_OUTPUT_DIR": str(directory / "browser"), "PYTHONUTF8": "1",
            "PYTHONUNBUFFERED": "1",
            "NOTIFICATION_EVENTS_PROXY_TARGET": f"http://127.0.0.1:{runtime.django_port}",
        }
        frontend = ROOT / "frontend"
        browser = [node, "node_modules/@playwright/test/cli.js", "test"]
        if suite == "employees":
            prepare = [sys.executable, "e2e/employee-access-runtime.py", "prepare"]
            browser.append("--config=playwright.employee-access.config.ts")
        else:
            config, spec, flags = CLINICAL_SUITES[suite]
            env.update({"E2E_MEDICAL_" + flag: "1" for flag in flags})
            # Schema creation is independent of the Playwright web server timeout.
            prepare = [sys.executable, str(ROOT / "manage.py"), "migrate", "--noinput"]
            browser.extend(["--config=playwright." + config + ".config.ts", "--timeout=180000", spec])
        for stage, command in (("prepare", prepare), ("browser", browser)):
            with (directory / (stage + ".log")).open("w", encoding="utf8") as log:
                result = subprocess.run(command, cwd=frontend, env=env, stdout=log,
                    stderr=subprocess.STDOUT, creationflags=getattr(subprocess, "CREATE_NO_WINDOW", 0))
            print(stage, "exit", result.returncode, flush=True)
            if result.returncode:
                return result.returncode
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
