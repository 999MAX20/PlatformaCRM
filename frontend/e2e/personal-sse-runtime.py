"""Dedicated ASGI process using the same guarded disposable DB as the API."""
import os
from pathlib import Path
import sys

sys.path.insert(0, str(Path(__file__).resolve().parents[2]))
from scripts.personal_sse_test_runtime import configure_personal_sse_runtime

configure_personal_sse_runtime()
import uvicorn

uvicorn.run("config.notification_asgi:application", host="127.0.0.1",
            port=int(os.environ["E2E_SSE_PORT"]), access_log=False, log_level="warning")
