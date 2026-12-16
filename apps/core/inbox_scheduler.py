"""Operational signals for the restricted scheduler, independent of web readiness."""
import logging

from django.core.cache import cache
from django.utils import timezone


POLLS = {
    "ycloud-events": ("integrations.process_ycloud_events", 30),
    "ycloud-media": ("integrations.process_ycloud_media", 15),
    "inbound-message-batches": ("bots.process_due_inbound_batches", 1),
}
logger = logging.getLogger(__name__)


def _key(name, phase):
    return f"inbox-beat:{name}:{phase}"


def record_poll(name, phase):
    # An unavailable monitor must never trigger a retry of already completed work.
    try:
        cache.set(_key(name, phase), timezone.now().timestamp(), timeout=86400)
        if phase == "completed" and name.startswith("ycloud-"):
            from apps.integrations.ycloud.client import configured
            cache.set(_key(name, "enabled"), configured(), timeout=86400)
    except Exception:
        logger.warning("inbox_poll_observation_unavailable", extra={"poll": name, "phase": phase})


def scheduler_health():
    now = timezone.now().timestamp()
    phases = ("published", "completed")
    try:
        stamps = cache.get_many([_key(name, phase) for name in POLLS for phase in (*phases, "enabled")])
    except Exception:
        return {"status": "critical", "reason": "monitor_unavailable"}
    checks = {}
    for name, (_, interval) in POLLS.items():
        ages = {}
        for phase in phases:
            last = stamps.get(_key(name, phase))
            ages[phase] = int(now - last) if isinstance(last, (int, float)) else None
        # Allow three missed periods, with a floor for transient worker delays.
        limit = max(30, interval * 3)
        checks[name] = {"age_seconds": ages, "limit_seconds": limit,
                        "missing_or_late": [key for key, age in ages.items() if age is None or not 0 <= age < limit]}
        if name.startswith("ycloud-"):
            checks[name]["worker_provider_configured"] = stamps.get(_key(name, "enabled"))
    critical = any(check["missing_or_late"] for check in checks.values())
    return {"status": "critical" if critical else "healthy", "polls": checks}
