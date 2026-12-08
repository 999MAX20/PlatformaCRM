"""Real personal SSE browser gate. Synthetic DB and a private Redis process only."""
from pathlib import Path
import os
import shutil
import subprocess
import sys
import time
from uuid import uuid4

ROOT = Path(__file__).resolve().parents[1]
sys.path.insert(0, str(ROOT))
from scripts.codex_verify import find_available_port, isolated_runtime
from redis import Redis


def main():
    output = ROOT / "output/search-notifications-fix-20261204/sse"
    output.mkdir(parents=True, exist_ok=True)
    binary = ROOT / "output/crm-s04-20261014/deps/redis/Redis-7.4.9-Windows-x64-msys2/redis-server.exe"
    if not binary.is_file():
        raise RuntimeError("The existing local Redis binary is required; no installation attempted.")
    with isolated_runtime(python=sys.executable) as runtime:
        baseline = output.parent / "browser-fixture.sqlite3"
        if baseline.is_file():
            shutil.copyfile(baseline, runtime.database_path)
        redis_port = find_available_port((6379, runtime.django_port, runtime.frontend_port))
        events_port = find_available_port((8001, redis_port, runtime.django_port, runtime.frontend_port))
        runtime.environment.update({
            "NOTIFICATION_EVENTS_ENABLED": "True", "INBOX_EVENTS_ENABLED": "True",
            "NOTIFICATION_EVENTS_REDIS_URL": f"redis://127.0.0.1:{redis_port}/0",
            "NOTIFICATION_EVENTS_NAMESPACE": f"personal-sse-gate:{uuid4().hex}",
            "NOTIFICATION_EVENTS_PROXY_TARGET": f"http://127.0.0.1:{events_port}",
            "E2E_SSE_PORT": str(events_port), "PYTHONUNBUFFERED": "1",
        })
        with (output / "redis.log").open("wb") as redis_log, (output / "browser.log").open("w", encoding="utf-8") as log:
            broker = subprocess.Popen([str(binary), "--bind", "127.0.0.1", "--port", str(redis_port),
                "--save", "", "--appendonly", "no", "--dir", str(runtime.database_path.parent)],
                cwd=ROOT, stdout=redis_log, stderr=subprocess.STDOUT,
                creationflags=subprocess.CREATE_NO_WINDOW if os.name == "nt" else 0)
            try:
                deadline = time.monotonic() + 20
                with Redis(host="127.0.0.1", port=redis_port, socket_timeout=1) as client:
                    while True:
                        if broker.poll() is not None:
                            raise RuntimeError("Private Redis exited; inspect the gate log.")
                        try:
                            if client.ping():
                                break
                        except OSError:
                            pass
                        except Exception as error:
                            from redis.exceptions import ConnectionError
                            if not isinstance(error, ConnectionError):
                                raise
                        if time.monotonic() >= deadline:
                            raise RuntimeError("Private Redis did not become ready.")
                        time.sleep(0.1)
                result = subprocess.run(["node", "node_modules/@playwright/test/cli.js", "test",
                    "--config=playwright.personal-sse.config.ts", *sys.argv[1:]], cwd=ROOT / "frontend",
                    env=runtime.environment, stdout=log, stderr=subprocess.STDOUT)
                return result.returncode
            finally:
                broker.terminate()
                try:
                    broker.wait(timeout=10)
                except subprocess.TimeoutExpired:
                    broker.kill(); broker.wait(timeout=5)


if __name__ == "__main__":
    result = main()
    print(f"Personal SSE browser gate exit: {result}")
    raise SystemExit(result)
