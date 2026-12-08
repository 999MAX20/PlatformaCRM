"""Real signup server using the shared disposable browser environment."""
import os
from pathlib import Path
import sys

sys.path.insert(0, str(Path(__file__).resolve().parents[2]))
from scripts.browser_test_runtime import configure_browser_runtime

configure_browser_runtime()
import django
django.setup()
from django.conf import settings
from django.core.management import call_command

settings.DENTAL_MEDICAL_RELEASE_ENABLED = True
call_command("migrate", interactive=False, verbosity=0)
call_command("runserver", f"127.0.0.1:{os.environ['E2E_DJANGO_PORT']}", use_reloader=False)
