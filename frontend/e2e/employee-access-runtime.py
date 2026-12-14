"""Five real authorization paths on an isolated, synthetic dental clinic."""
import base64
import json
import os
from pathlib import Path
import secrets
import sys
from datetime import timedelta

ROOT = Path(__file__).resolve().parents[2]
sys.path.insert(0, str(ROOT))
from scripts.browser_test_runtime import configure_browser_runtime

configure_browser_runtime()
import django
from django.conf import settings

# Parallel page queries each append a medical read audit. Reserve the write
# lock at transaction entry on this disposable SQLite database. A deferred
# read-to-write upgrade can otherwise fail immediately on competing readers.
assert settings.DATABASES["default"]["ENGINE"] == "django.db.backends.sqlite3"
settings.DATABASES["default"].setdefault("OPTIONS", {}).update(transaction_mode="IMMEDIATE", timeout=25)
django.setup()

from django.core.management import call_command
from django.db import transaction
from django.utils import timezone

from apps.accounts.models import User
from apps.branches.models import Branch, BranchAccess
from apps.businesses.capabilities import PROFILE_MODULES
from apps.businesses.models import Business, BusinessMember, BusinessCapability
from apps.clients.models import Client
from apps.medical.assistant_invitations import invite_appointment_assistant
from apps.medical.identity_crypto import encrypt_medical_value
from apps.medical.models import DentalMedicalRecord, MedicalRoleAssignment, PatientProfile
from apps.payments.cash_models import CashRegister, CashShift
from apps.scheduling.models import Appointment, Resource
from apps.services.models import Service

directory = Path(settings.DATABASES["default"]["NAME"]).parent
assert not settings.DEV_FULL_ACCESS_BUSINESS and not settings.DEV_FULL_ACCESS_MEMBER_ID
settings.DENTAL_MEDICAL_RELEASE_ENABLED = True
settings.DENTAL_FINANCIAL_EVENTS_ENABLED = True
settings.MEDICAL_SYNTHETIC_SIGNING_ENABLED = False
settings.MEDICAL_SYNTHETIC_ISSUANCE_ENABLED = False
key_file = directory / "employee-browser-keys.json"
if not key_file.exists():
    key_file.write_text(json.dumps([base64.urlsafe_b64encode(secrets.token_bytes(32)).decode("ascii") for _ in range(2)]))
keys = json.loads(key_file.read_text())
settings.MEDICAL_DATA_KEYS = {"browser": keys[0]}
settings.MEDICAL_DATA_ACTIVE_KEY_ID = "browser"
settings.MEDICAL_IDENTITY_INDEX_KEY = keys[1]


@transaction.atomic
def seed():
    assert not Business.objects.exists()
    def account(slug, name):
        return User.objects.create_user(username=slug, email=slug+"@dental.example", full_name=name,
            role="business_owner" if slug == "director" else "staff", password=os.environ["E2E_PASSWORD"])

    owner = account("director", "Лидия Орлова")
    clinic = Business.objects.create(name="Белый клён", owner=owner, slug="white-maple", business_type="dentistry",
        profile_key="dentistry", profile_version=2, profile_assigned_at=timezone.now(), financial_source_mode="manual",
        timezone="Asia/Almaty", currency="KZT")
    for module in PROFILE_MODULES:
        BusinessCapability.objects.update_or_create(business=clinic, module_key=module, defaults={"is_enabled": True})
    central = Branch.objects.create(business=clinic, name="Центральный", uses_business_defaults=True)
    north = Branch.objects.create(business=clinic, name="Северный")
    director = BusinessMember.objects.create(user=owner, business=clinic, role="owner")

    def employee(position, name, permissions):
        member = BusinessMember.objects.create(user=account(position, name), business=clinic, staff_position=position,
            crm_access={resource: {action: "own" if position in ("doctor", "assistant") else "business"
                                   for action in actions.split()} for resource, actions in permissions.items()})
        if position != "accountant":
            BranchAccess.objects.create(member=member).branches.add(central)
        return member

    doctor = employee("doctor", "Даниил Сафин", {"appointments": "view", "clients": "view",
        "medical_patients": "view", "medical_records": "view create update", "medical_documents": "view create update",
        "medical_participation": "view create approve", "medical_files": "view create",
        "medical_prescriptions": "view create update"})
    admin = employee("administrator", "Алина Лебедева", {"appointments": "view update create", "clients": "view create update",
        "medical_patients": "view create update approve", "medical_documents": "print_ready", "payments": "view create"})
    assistant = employee("assistant", "Мира Тен", {"medical_records": "view create update", "medical_patients": "view",
        "medical_prescriptions": "create update", "medical_files": "view create", "medical_documents": "create update"})
    accountant = employee("accountant", "Роман Волков", {"cash_accounting_reports": "view"})
    # Two empty registers exercise clinic-wide reporting and the shift filter.
    # There are no patient payments or real-world cash operations in this fixture.
    for branch in (central, north):
        register = CashRegister.objects.create(branch=branch, name="Касса " + branch.name)
        CashShift.objects.create(register=register, opened_by=owner, opening_amount=0)
    service = Service.objects.create(business=clinic, name="Консультация")
    now = timezone.now()
    start = (now + timedelta(hours=5)).replace(hour=10, minute=0, second=0, microsecond=0) - timedelta(hours=5)
    def visit(member, branch, name, index):
        resource, _ = Resource.objects.get_or_create(business=clinic, linked_user=member.user,
            defaults={"name": member.user.full_name, "resource_type": "staff"})
        client = Client.objects.create(business=clinic, full_name=name)
        patient = PatientProfile.objects.create(business=clinic, client=client, created_by=admin.user,
            identity_status="verified", verified_at=now, verified_by=admin.user, verification_evidence_encrypted="synthetic-only",
            demographics_encrypted=encrypt_medical_value("{}", purpose="demographics", business_id=clinic.pk, subject_id=client.pk))
        record = DentalMedicalRecord.objects.create(business=clinic, patient=patient, number=str(2420+index), opened_by=member.user)
        time = start + timedelta(hours=index)
        visit = Appointment.objects.create(business=clinic, branch=branch, resource=resource, client=client, service=service,
            start_at=time, end_at=time+timedelta(minutes=45), status="confirmed")
        return {"appointment": visit.pk, "patient": patient.pk, "client": client.pk, "record": record.pk}

    own = visit(doctor, central, "Сергей Миронов", 1)
    other = visit(director, central, "Ирина Левина", 2)
    distant = visit(doctor, north, "Андрей Карпов", 3)
    invitation, _ = invite_appointment_assistant(actor=doctor.user, business_id=clinic.pk,
        patient_id=own["patient"], appointment_id=own["appointment"], target_member_id=assistant.pk,
        expected_updated_at=Appointment.objects.get(pk=own["appointment"]).updated_at,
        idempotency_key="consultation-assistant")
    assert not MedicalRoleAssignment.objects.exists()
    return {"business": clinic.pk, "central": central.pk, "north": north.pk,
        "members": {member.staff_position or "director": member.pk for member in (director, doctor, admin, accountant, assistant)},
        "own": own, "directorVisit": other, "northVisit": distant, "invitation": invitation.pk}


if __name__ == "__main__":
    if sys.argv[1:] == ["prepare"]:
        call_command("migrate", interactive=False, verbosity=1)
        (directory / "employee-access.json").write_text(json.dumps(seed()), encoding="utf8")
    elif sys.argv[1:] == ["serve"]:
        assert (directory / "employee-access.json").exists() and not MedicalRoleAssignment.objects.exists()
        call_command("runserver", "127.0.0.1:" + os.environ["E2E_DJANGO_PORT"], use_reloader=False, verbosity=0)
    else:
        raise SystemExit("Expected prepare or serve")
