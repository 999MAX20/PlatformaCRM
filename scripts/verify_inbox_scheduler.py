"""Exercise restricted Beat and lost inbound tasks on an owned PostgreSQL/Redis pair."""
import argparse
import json
from pathlib import Path
import subprocess
import sys
import time
from unittest.mock import patch

ROOT = Path(__file__).resolve().parents[1]
sys.path.insert(0, str(ROOT))
from scripts.recovery_runtime import HIDDEN, recovery_runtime, stop_process
from scripts.verify_inbound_batch_recovery import restrict_network
from scripts.verify_recovery_s04 import configured_app, wait_until


PROVIDER = dict(YCLOUD_ENABLED=True, YCLOUD_API_KEY="synthetic", YCLOUD_WEBHOOK_SECRET="synthetic-webhook-secret")


def drill():
    from django.test import override_settings
    from django.utils import timezone
    from apps.bots.models import BotMessage
    from apps.core.inbox_scheduler import scheduler_health
    from apps.integrations.tests_ycloud import YCloudWebhookTests
    from apps.integrations.ycloud.models import YCloudEvent
    from apps.scheduling.models import Appointment

    fixture = YCloudWebhookTests()
    with override_settings(**PROVIDER):
        fixture.setUp()
        fixture.bind()
        # Commit signed events without their immediate delivery tasks.
        for index, minutes in enumerate((1, 16)):
            data = fixture.incoming(wamid=f"wamid.recovery-{index}", **{"from": f"+7701222334{index}"},
                                    sendTime=(timezone.now() - timezone.timedelta(minutes=minutes)).isoformat())
            fixture.accept({**data, "id": f"recovery-{index}"})
    assert YCloudEvent.objects.filter(status="pending").count() == 2
    assert scheduler_health()["status"] == "critical"

    def start(mode):
        return subprocess.Popen([sys.executable, str(Path(__file__).resolve()), mode], cwd=ROOT,
                                stdout=sys.stdout, stderr=subprocess.STDOUT, creationflags=HIDDEN)

    worker = start("--worker")
    try:
        for attempt in range(2):
            before = timezone.now().timestamp()
            beat = start("--beat")
            try:
                def healthy():
                    assert worker.poll() is None and beat.poll() is None, (worker.returncode, beat.returncode)
                    health = scheduler_health()
                    elapsed = timezone.now().timestamp() - before
                    return health["status"] == "healthy" and all(
                        age + 1 < elapsed for poll in health["polls"].values() for age in poll["age_seconds"].values()
                    )
                wait_until(healthy, "three fresh publications and completions", timeout=90)
                assert all(poll.get("worker_provider_configured", True) for poll in scheduler_health()["polls"].values())
                assert YCloudEvent.objects.filter(status="pending").count() == 0
                assert YCloudEvent.objects.filter(status="processed", error_code="inbox_reply_expired").count() == 1
                assert BotMessage.objects.filter(direction="inbound").count() == 2
                assert not BotMessage.objects.filter(direction="outbound").exists()
                assert not Appointment.objects.exists()
                print(json.dumps({"cycle": attempt + 1, "pending": 0, "messages": 2, "health": scheduler_health()}), flush=True)
            finally:
                stop_process(beat)
    finally:
        stop_process(worker)


def main():
    if sys.argv[1:] in (["--beat"], ["--worker"], ["--drill"]):
        with patch("environ.Env.read_env"):
            app, _ = configured_app()
        restrict_network()
        if sys.argv[1] == "--beat":
            from config.inbox_beat import InboxScheduler
            app.Beat(scheduler=InboxScheduler, max_interval=1, loglevel="INFO").run()
        elif sys.argv[1] == "--worker":
            from django.test import override_settings
            with override_settings(**PROVIDER), \
                 patch("apps.bots.outbound_delivery.send_message", side_effect=AssertionError("Unexpected send")):
                app.worker_main(["worker", "--pool=solo", "--concurrency=1", "-Q", "default,integrations",
                                 "--without-gossip", "--without-mingle", "--loglevel=INFO"])
        else:
            drill()
        return
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--pg-bin", required=True, type=Path)
    parser.add_argument("--redis-server", required=True, type=Path)
    args = parser.parse_args()
    output = ROOT / "output" / "inbox-scheduler"
    output.mkdir(parents=True, exist_ok=True)
    path = output / f"drill-{time.time_ns()}.log"
    print(f"Drill log: {path}", flush=True)
    with path.open("w", encoding="utf-8") as log:
        with recovery_runtime(pg_bin=args.pg_bin.resolve(), redis_server=args.redis_server.resolve(),
                              logs=log, migration_timeout=900) as runtime:
            runtime.env["DJANGO_CACHE_URL"] = runtime.env["REDIS_URL"].removesuffix("/0") + "/1"
            runtime.env.update(YCLOUD_ENABLED="False", ELEVENLABS_SCRIBE_ENABLED="False")
            runtime.run([sys.executable, str(Path(__file__).resolve()), "--drill"], timeout=240)
    print("Restricted scheduler restart and cleanup passed.")


if __name__ == "__main__":
    main()
