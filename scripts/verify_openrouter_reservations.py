"""Two independent processes, one disposable Redis and an in-memory provider."""
import argparse
import io
import json
import multiprocessing
import os
from pathlib import Path
import sys
from unittest.mock import patch
from urllib.error import HTTPError

ROOT = Path(__file__).resolve().parents[1]
sys.path.insert(0, str(ROOT))
from scripts.recovery_runtime import RecoveryRuntime, isolated_runtime


def worker(environment, port, stage, barrier):
    os.environ.clear()
    os.environ.update(environment, DJANGO_SETTINGS_MODULE="config.settings",
                      DJANGO_CACHE_URL=f"redis://127.0.0.1:{port}/1",
                      OPENROUTER_API_KEY="synthetic-reservation-key", OPENROUTER_BASE_URL="https://provider.invalid",
                      OPENROUTER_MONTHLY_CAP_USD="1", OPENROUTER_RESERVE_BUDGET="True",
                      OPENROUTER_AUDIO_RESERVE_USD="0.06", OPENROUTER_TEXT_RESERVE_USD="0.05",
                      AI_ENABLED="True", VOICE_INPUT_ENABLED="True", VOICE_TRANSCRIPTION_PROVIDER="openrouter",
                      VOICE_TRANSCRIPTION_MODEL="elevenlabs/scribe-v2")
    import django
    from redis import Redis
    with patch("environ.Env.read_env"):
        django.setup()
    from apps.ai_core.providers.base import AIProviderError
    from apps.ai_core.providers.openrouter import OpenRouterProvider
    from apps.ai_core.speech import transcribe_audio
    from apps.ai_core.tests_speech import audio_bytes

    broker = Redis(host="127.0.0.1", port=port, socket_timeout=3)

    def provider(request, **kwargs):
        if request.get_method() == "GET":
            assert request.data is None
            if stage == "audio":
                barrier.wait(timeout=60)  # Hold the lease while the other process tries to enter.
                barrier.wait(timeout=60)
            # Deliberately stale after audio. Both workers see the original balance.
            return io.BytesIO(b'{"data":{"limit":1,"limit_remaining":0.10,"limit_reset":"monthly"}}')
        assert request.get_method() == "POST"
        broker.rpush("posts", stage)
        if stage == "reject":
            raise HTTPError(request.full_url, 402, "credits", {}, None)
        if stage == "audio":
            broker.incrby("cents", 6)
            return io.BytesIO(b'{"text":"Clinic hours","usage":{"cost":0.06}}')
        broker.incrby("cents", 5)
        return io.BytesIO(b'{"choices":[{"message":{"content":"Answer"}}],"usage":{"cost":0.05}}')

    def attempt():
        try:
            if stage == "audio":
                transcribe_audio(audio_bytes())
            else:
                OpenRouterProvider().generate_text("Clinic hours", model="synthetic", temperature=0, timeout_seconds=3)
        except AIProviderError as exc:
            assert not exc.retryable
            return exc.code
        return "sent"

    with patch("urllib.request.urlopen", side_effect=provider):
        if stage == "retry":
            barrier.wait(timeout=60)
        result = attempt()
        if stage == "audio":
            assert result == "sent"
            barrier.wait(timeout=60)
        elif stage == "retry":
            assert result == "budget_unverified"
            barrier.wait(timeout=60)
            barrier.wait(timeout=60)
            assert attempt() == "budget_limited"
        else:
            assert result == "budget_limited"
            assert attempt() == "budget_limited"


def run(runtime, scenario):
    ctx = multiprocessing.get_context("spawn")
    stages = ["audio", "retry"] if scenario == "overlap" else ["reject"]
    barrier = ctx.Barrier(len(stages))
    processes = []
    broker = runtime.broker
    try:
        for stage in stages:
            process = ctx.Process(target=worker, args=(runtime.env, runtime.redis_port, stage, barrier))
            process.start()
            processes.append(process)
        for process in processes:
            process.join(timeout=90)
            assert process.exitcode == 0
        assert broker.lrange("posts", 0, -1) == [stages[0].encode()]
        total = int(broker.get("cents") or 0)
        assert total == (6 if scenario == "overlap" else 0)
        print(json.dumps({"scenario": scenario, "posts": 1, "synthetic_cents": total}), flush=True)
    finally:
        for process in processes:
            if process.is_alive():
                process.terminate()
                process.join(timeout=10)


if __name__ == "__main__":
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--redis-server", type=Path, required=True)
    args = parser.parse_args()
    for scenario in ("overlap", "refusal"):
        with isolated_runtime(python=sys.executable) as isolated:
            runtime = RecoveryRuntime(isolated.database_path.parent, dict(isolated.environment), None,
                                      args.redis_server.resolve(), sys.stderr)
            try:
                runtime.start_redis()
                run(runtime, scenario)
            finally:
                runtime.close()
