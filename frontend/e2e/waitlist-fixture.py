"""Create synthetic waitlist data inside the Playwright runner's disposable database."""

import json
import os
from pathlib import Path
import sys
from uuid import uuid4

sys.path.insert(0, str(Path(__file__).resolve().parents[2]))
from scripts.browser_test_runtime import configure_browser_runtime

configure_browser_runtime()

import django

django.setup()

from django.db import transaction
from apps.businesses.models import BusinessMember
from apps.scheduling.tests_waitlist import seed_waitlist_clinic
from apps.scheduling.waitlist import add_to_waitlist

with transaction.atomic():
    business, _, areas, day, service = seed_waitlist_clinic(uuid4().hex[:10], os.environ["E2E_PASSWORD"])
    north, south = areas["north"], areas["south"]
    add_to_waitlist(south["actor"], business.pk, branch=south["branch"].pk, client=south["patient"].pk,
                    service=service.pk, from_date=day, to_date=day)
    role = BusinessMember.objects.get(business=business, user=south["actor"]).business_role
    role.permissions.filter(resource="appointments", action="create").update(is_allowed=False)

print(json.dumps({
    "day": day.isoformat(),
    "service": service.pk,
    "north": {"email": north["actor"].email, "patient": north["patient"].full_name},
    "south": {"email": south["actor"].email, "patient": south["patient"].full_name,
              "client": south["wrong_time"].pk, "branch": south["branch"].pk},
}))
