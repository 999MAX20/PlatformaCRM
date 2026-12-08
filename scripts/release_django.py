"""Run exact Django labels from an argument file in an isolated runner session."""

import argparse
import json
import os
import re
import time
from pathlib import Path
from unittest import TextTestResult

from django.core.management import execute_from_command_line
from django.test.runner import DiscoverRunner


class TimedResult(TextTestResult):
    def startTest(self, test):
        self.test_started = time.perf_counter()
        super().startTest(test)

    def stopTest(self, test):
        elapsed = time.perf_counter() - self.test_started
        super().stopTest(test)
        self.stream.writeln("CRM_TEST_DURATION " + json.dumps({"id": test.id(), "seconds": elapsed}))


class TimedRunner(DiscoverRunner):
    def get_resultclass(self):
        return TimedResult


def main() -> None:
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--ids", required=True, type=Path)
    args = parser.parse_args()
    if os.environ.get("ZANI_QUALITY_GATE") != "1":
        parser.error("Requires an isolated verification session.")
    labels = json.loads(args.ids.read_text(encoding="utf-8"))
    if not labels or not all(isinstance(label, str) and re.fullmatch(r"apps\.\w+\.test\w*(?:\.\w+)*", label) for label in labels):
        parser.error("Expected explicit app test modules or Django test IDs.")
    os.environ.setdefault("DJANGO_SETTINGS_MODULE", "config.settings")
    execute_from_command_line(["manage.py", "test", *labels, "-v", "2", "--noinput", "--timing",
                               "--testrunner", "scripts.release_django.TimedRunner"])


if __name__ == "__main__":
    main()
