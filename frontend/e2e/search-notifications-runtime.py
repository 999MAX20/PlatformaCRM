"""Synthetic three-role browser evidence. Only the disposable quality-gate DB."""
import json
import os
from pathlib import Path
import sys
import time
from datetime import timedelta

ROOT = Path(__file__).resolve().parents[2]
sys.path.insert(0, str(ROOT))
from scripts.personal_sse_test_runtime import configure_personal_sse_runtime
configure_personal_sse_runtime()
import django
django.setup()
from apps.medical.employee_test_data import import_employee_fixtures
from django.conf import settings
from django.core.management import call_command
from django.utils import timezone
from apps.accounts.models import User, UserPreference
from apps.businesses.models import Business, BusinessCapability, BusinessMember, BusinessRole, RolePermission
from apps.businesses.profiles import PROFILE_MODULES
from apps.branches.models import BranchAccess
from apps.medical.models import MedicalRoleAssignment
from apps.medical.tests_encounter_open import OpenPrimaryEncounterTests
from apps.medical.tests_patient_services import key
from apps.notifications.models import Notification
from apps.scheduling.models import Appointment
from apps.tasks.models import Task

settings.MEDICAL_DATA_KEYS = {"test": key(7)}
settings.MEDICAL_DATA_ACTIVE_KEY_ID = "test"
settings.MEDICAL_IDENTITY_INDEX_KEY = key(8)

if len(sys.argv) > 1 and sys.argv[1] == "ensure-tasks":
    kind = sys.argv[2]
    actor = User.objects.get(email=f"arrival-{kind}@example.test")
    business = Business.objects.get(slug="medical-role")
    UserPreference.objects.update_or_create(user=actor, defaults={"language": sys.argv[3] if len(sys.argv) > 3 else "ru"})
    if kind != "reception":
        role = MedicalRoleAssignment.objects.get(member__user=actor, member__business=business).business_role
        for resource in ("medical_participation", "medical_records"):
            RolePermission.objects.update_or_create(business_role=role, resource=resource, action="view",
                defaults={"scope": "own" if kind == "doctor" else "business", "is_allowed": True})
    import_employee_fixtures()
    for index in range(65):
        Task.objects.get_or_create(business=business, title=f"Проверить запись {kind} {index}",
            defaults={"assignee": actor, "created_by": business.owner})
    sys.exit(0)

if len(sys.argv) > 1 and sys.argv[1] == "arrive":
    kind = sys.argv[2]
    actor = User.objects.get(email=f"arrival-{kind}@example.test")
    appointment = Appointment.objects.filter(business__slug="medical-role").first()
    notice = Notification.objects.create(business=appointment.business, recipient=actor,
        appointment=appointment, category="appointments", priority=sys.argv[3] if len(sys.argv) > 3 else "high", channel="system",
        text="Изменилось время приёма. Проверьте расписание.", send_at=timezone.now() + timedelta(seconds=float(sys.argv[4]) if len(sys.argv) > 4 else 0),
        action_url=f"/app/appointments/{appointment.pk}", action_label="Открыть приём")
    print(json.dumps({"id": notice.pk, "committed_ms": time.time() * 1000, "due_ms": notice.send_at.timestamp() * 1000})); sys.exit(0)

call_command("migrate", interactive=False, verbosity=0)
if not Business.objects.filter(slug="medical-role").exists():
    fixture = type("ArrivalBrowserFixture", (), {})
    OpenPrimaryEncounterTests.setUpTestData.__func__(fixture)
    for module in PROFILE_MODULES:
        BusinessCapability.objects.update_or_create(business=fixture.business, module_key=module, defaults={"is_enabled": True})
    for kind in ("reception", "doctor", "head"):
        if kind == "doctor":
            actor, member, role, assignment = fixture.doctor, fixture.member, fixture.role, fixture.assignment
        else:
            actor = User.objects.create_user(username=f"arrival-{kind}", email=f"arrival-{kind}@example.test")
            role = BusinessRole.objects.create(business=fixture.business, name=f"Arrival {kind}")
            member = BusinessMember.objects.create(business=fixture.business, user=actor, role="operator" if kind == "reception" else "specialist")
            assignment = MedicalRoleAssignment.objects.create(member=member, business_role=role, kind=kind, granted_by=fixture.owner)
            assignment.branches.add(fixture.first)
            BranchAccess.objects.create(member=member, all_branches=True)
        actor.email = f"arrival-{kind}@example.test"
        actor.full_name = {"reception": "Тест · Ресепшен", "doctor": "Тест · Врач", "head": "Тест · Медруководитель"}[kind]
        actor.set_password(os.environ["E2E_PASSWORD"]); actor.save()
        member.business_role = role; member.save(update_fields=["business_role"])
        for resource in ("clients", "appointments", "tasks", "medical_patients"):
            RolePermission.objects.update_or_create(business_role=role, resource=resource, action="view",
                defaults={"scope": "own" if kind == "doctor" else "business", "is_allowed": True})
        if kind != "reception":
            for resource in ("medical_participation", "medical_records"):
                RolePermission.objects.update_or_create(business_role=role, resource=resource, action="view",
                    defaults={"scope": "own" if kind == "doctor" else "business", "is_allowed": True})
        RolePermission.objects.update_or_create(business_role=role, resource="conversations", action="view",
            defaults={"scope": "business" if kind != "doctor" else "none", "is_allowed": kind != "doctor"})
        RolePermission.objects.update_or_create(business_role=role, resource="notifications", action="view",
            defaults={"scope": "none", "is_allowed": False})
        import_employee_fixtures()
        for index in range(65):
            Task.objects.create(business=fixture.business, title=f"Проверить запись {kind} {index}", assignee=actor, created_by=fixture.owner)

# Synthetic-only baseline for repeated browser verification; never a working DB.
import sqlite3
from django.db import connection
connection.ensure_connection()
with sqlite3.connect(ROOT / "output/search-notifications-fix-20261204/browser-fixture.sqlite3") as target:
    connection.connection.backup(target)
settings.REST_FRAMEWORK["DEFAULT_THROTTLE_RATES"]["auth_login"] = "200/min"
call_command("runserver", f"127.0.0.1:{os.environ['E2E_DJANGO_PORT']}", use_reloader=False, use_threading=True)
