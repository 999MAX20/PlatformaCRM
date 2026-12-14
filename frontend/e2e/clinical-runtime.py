"""Synthetic medical browser fixture; refuses every non-disposable database."""
import base64
import json
import os
from pathlib import Path
import secrets
import sys

ROOT = Path(__file__).resolve().parents[2]
sys.path.insert(0, str(ROOT))
from scripts.browser_test_runtime import configure_browser_runtime

signing_fixture = os.environ.get("E2E_MEDICAL_SIGNING") == "1"
issuance_fixture = os.environ.get("E2E_MEDICAL_ISSUANCE") == "1"
participation_fixture = os.environ.get("E2E_PARTICIPATION") == "1"
proposal_fixture = os.environ.get("E2E_PROPOSAL") == "1"
roles_fixture = os.environ.get("E2E_MEDICAL_ROLES") == "1"
templates_fixture = os.environ.get("E2E_MEDICAL_TEMPLATES") == "1"
template_docx_fixture = os.environ.get("E2E_TEMPLATE_DOCX_SCAN") == "1"
orders_fixture = os.environ.get("E2E_MEDICAL_ORDERS") == "1"
files_fixture = os.environ.get("E2E_MEDICAL_FILES") == "1"
plan_links_fixture = os.environ.get("E2E_MEDICAL_PLAN_LINKS") == "1"
plan_booking_fixture = os.environ.get("E2E_MEDICAL_PLAN_BOOKING") == "1"
rollout_fixture = os.environ.get("E2E_MEDICAL_ROLLOUT") == "1"
booking_printables_fixture = os.environ.get("E2E_BOOKING_PRINTABLES") == "1"
configure_browser_runtime()
import django
django.setup()
from apps.medical.employee_test_data import import_employee_fixtures
from django.conf import settings
from django.core.management import call_command

if signing_fixture:
    settings.MEDICAL_SYNTHETIC_SIGNING_ENABLED = True

if issuance_fixture:
    settings.MEDICAL_SYNTHETIC_ISSUANCE_ENABLED = True

if rollout_fixture or roles_fixture:
    settings.DENTAL_MEDICAL_RELEASE_ENABLED = True

if booking_printables_fixture or roles_fixture:
    settings.DENTAL_FINANCIAL_EVENTS_ENABLED = True

directory = Path(settings.DATABASES["default"]["NAME"]).parent
key_file = directory / "medical-browser-keys.json"
if not key_file.exists():
    key_file.write_text(json.dumps([base64.urlsafe_b64encode(secrets.token_bytes(32)).decode("ascii") for _ in range(2)]), encoding="ascii")
keys = json.loads(key_file.read_text(encoding="ascii"))
if templates_fixture:
    from threading import Lock

    class SerialTemplateBrowserMiddleware:
        """Keep SQLite UI fixtures serial without blocking independent browser sockets."""
        lock = Lock()

        def __init__(self, get_response):
            self.get_response = get_response

        def __call__(self, request):
            with self.lock:
                return self.get_response(request)

    settings.MIDDLEWARE = ["__main__.SerialTemplateBrowserMiddleware", *settings.MIDDLEWARE]
settings.MEDICAL_DATA_KEYS = {"browser": keys[0]}
settings.MEDICAL_DATA_ACTIVE_KEY_ID = "browser"
settings.MEDICAL_IDENTITY_INDEX_KEY = keys[1]
settings.MEDICAL_TOOTH_SURFACE_POLICIES = {"1": {
    "reference": "synthetic-browser-v1", "approval_reference": "synthetic-test-only",
    "teeth": {"11": ["a", "b", "constructor"]},
    "labels": {code: {lang: f"Synthetic {code.upper()} {lang.upper()}" for lang in ("ru", "kk", "en")} for code in ("a", "b", "constructor")},
}}
call_command("migrate", interactive=False, verbosity=0)

if files_fixture and len(sys.argv) > 1 and sys.argv[1].startswith("participation-closure-"):
    from participation_closure_fixture import prepare, resolve
    print(json.dumps(prepare(with_head=sys.argv[1].endswith("-head")) if sys.argv[1] in
        ("participation-closure-prepare", "participation-closure-prepare-head") else resolve(int(sys.argv[2]))))
    sys.exit(0)

if files_fixture and len(sys.argv) > 1 and sys.argv[1] == "order-completion-prepare":
    from order_completion_fixture import prepare
    print(json.dumps(prepare()))
    sys.exit(0)

if files_fixture and len(sys.argv) > 1 and sys.argv[1] == "plan-booking-prepare":
    from completion_fixture import prepare_completion
    from apps.businesses.models import BusinessCapability
    from apps.scheduling.models import Appointment
    entry = prepare_completion(actual=True, follow_up=True, open_encounter=False)
    appointment = Appointment.objects.get(pk=entry["appointment_id"])
    BusinessCapability.objects.create(business=appointment.business, module_key="visit_plans", is_enabled=True)
    print(json.dumps(entry))
    sys.exit(0)

if files_fixture and len(sys.argv) > 1 and sys.argv[1] in ("completion-prepare", "actual-visit-prepare"):
    from completion_fixture import prepare_completion
    print(json.dumps(prepare_completion(actual=sys.argv[1] == "actual-visit-prepare",
        follow_up=len(sys.argv) > 2 and sys.argv[2] == "core")))
    sys.exit(0)

from datetime import timedelta
from django.utils import timezone
from datetime import datetime
from types import SimpleNamespace

correction_clock_file = directory / "correction-access-clock.json"
if files_fixture:
    from apps.medical import correction_access_context

    if len(sys.argv) == 1:
        correction_clock_file.unlink(missing_ok=True)

    def correction_clock_now():
        if correction_clock_file.exists():
            return datetime.fromisoformat(json.loads(correction_clock_file.read_text(encoding="ascii")))
        return timezone.now()

    correction_access_context.timezone = SimpleNamespace(now=correction_clock_now)
from apps.medical.tests_encounter_open import OpenPrimaryEncounterTests
from apps.businesses.models import Business, BusinessCapability
from apps.businesses.profiles import PROFILE_MODULES
from apps.clients.models import Client
from apps.medical.models import PatientProfile
from apps.scheduling.models import Appointment

if not Business.objects.filter(slug="medical-role").exists():
    fixture = type("ClinicalBrowserFixture", (), {})
    OpenPrimaryEncounterTests.setUpTestData.__func__(fixture)
    fixture.doctor.set_password(os.environ["E2E_PASSWORD"])
    fixture.doctor.full_name = "Synthetic clinician"
    fixture.doctor.save(update_fields=["password", "full_name"])
    fixture.member.refresh_from_db()
    fixture.member.crm_access.update(clients={"view": "business"}, appointments={"view": "own"})
    fixture.member.save(update_fields=["crm_access"])
    fixture.record.delete()
    for module in PROFILE_MODULES:
        BusinessCapability.objects.update_or_create(business=fixture.business, module_key=module, defaults={"is_enabled": True})
    for index in range(2, 15):
        client = Client.objects.create(business=fixture.business, full_name=f"Synthetic clinical patient {index}")
        PatientProfile.objects.create(business=fixture.business, client=client, created_by=fixture.owner,
            identity_status="verified", verified_at=timezone.now(), verified_by=fixture.owner,
            verification_evidence_encrypted="synthetic-fixture-only")
        Appointment.objects.create(business=fixture.business, client=client, service=fixture.service,
            resource=fixture.staff, branch=fixture.first,
            start_at=fixture.appointment.start_at + timedelta(days=index),
            end_at=fixture.appointment.end_at + timedelta(days=index))
if plan_booking_fixture:
    from datetime import time
    from apps.branches.models import Branch
    from apps.scheduling.models import WorkingHours
    from apps.services.models import Service
    business = Business.objects.get(slug="medical-role")
    business.timezone = "UTC"
    business.save(update_fields=["timezone"])
    Branch.objects.filter(business=business).update(uses_business_defaults=True)
    Service.objects.filter(business=business).update(price_from=100, duration_minutes=30)
    for weekday in range(7):
        WorkingHours.objects.get_or_create(business=business, resource=None, weekday=weekday,
                                          defaults={"start_time": time(8), "end_time": time(20)})
if plan_links_fixture:
    from apps.scheduling.models import VisitPlan, VisitPlanStep
    business = Business.objects.get(slug="medical-role")
    for appointment in Appointment.objects.filter(business=business).select_related("resource"):
        plan, created = VisitPlan.objects.get_or_create(business=business, client_id=appointment.client_id,
            defaults={"responsible_user_id": appointment.resource.linked_user_id, "created_by_id": business.owner_id})
        if created:
            for position in (1, 2):
                VisitPlanStep.objects.create(plan=plan, position=position, service_id=appointment.service_id,
                    resource_id=appointment.resource_id, branch_id=appointment.branch_id)
if rollout_fixture:
    from apps.businesses.medical_rollout import activate_medical_profile
    from apps.core.models import AuditLog
    business = Business.objects.get(slug="medical-role")
    rollout_audit = AuditLog.objects.filter(business=business, metadata__kind="dental_medical_profile_activated")
    if not rollout_audit.exists():
        business.profile_version = 1
        business.save(update_fields=["profile_version"])
        business.capabilities.filter(module_key="medical_records").update(is_enabled=False)
        assert activate_medical_profile(business_id=business.pk)["status"] == "activated"
    business.refresh_from_db()
    assert business.profile_version == 2 and rollout_audit.count() == 1
if files_fixture:
    from apps.businesses.models import RolePermission
    from apps.medical.models import MedicalRoleAssignment
    file_assignment = MedicalRoleAssignment.objects.get(member__user__email="medical-role-doctor@example.test")
    for file_action in ("view", "create", "export"):
        RolePermission.objects.get_or_create(business_role=file_assignment.business_role,
            resource="medical_files", action=file_action, defaults={"scope": "own", "is_allowed": True})
if orders_fixture:
    from apps.businesses.models import RolePermission
    from apps.medical.models import MedicalRoleAssignment
    order_assignment = MedicalRoleAssignment.objects.get(member__user__email="medical-role-doctor@example.test")
    for order_action in ("view", "create", "update"):
        RolePermission.objects.get_or_create(business_role=order_assignment.business_role,
            resource="medical_prescriptions", action=order_action, defaults={"scope": "own", "is_allowed": True})
if templates_fixture:
    from django.contrib.auth import get_user_model
    from apps.services.models import Service
    from apps.businesses.models import BusinessMember, BusinessRole, RolePermission
    from apps.medical.models import MedicalRoleAssignment
    assignment = MedicalRoleAssignment.objects.get(member__user__email="medical-role-doctor@example.test")
    for index in range(1, 26):
        Service.objects.get_or_create(business=assignment.member.business,
            name=f"Synthetic classification service {index:02d}")
    Service.objects.get_or_create(business=assignment.member.business,
        name="Synthetic long service " + "Ә" * 220)
    assignment.member.role = "specialist"
    assignment.member.save(update_fields=["role"])
    for action in (("view", "create", "update", "export") if files_fixture else ("view", "create", "update")):
        RolePermission.objects.get_or_create(business_role=assignment.business_role,
            resource="medical_documents", action=action, defaults={"scope": "own", "is_allowed": True})
    head, created = get_user_model().objects.get_or_create(username="medical-template-head",
        defaults={"email": "medical-template-head@example.test", "full_name": "Synthetic template reviewer"})
    if created:
        head.set_password(os.environ["E2E_PASSWORD"])
        head.save(update_fields=["password"])
        business = assignment.member.business
        member = BusinessMember.objects.create(business=business, user=head, role="specialist")
        role = BusinessRole.objects.create(business=business, name="Synthetic template reviewer")
        MedicalRoleAssignment.objects.create(member=member, business_role=role, kind="head", granted_by=business.owner)
        for action in ("view", "create", "update", "approve"):
            RolePermission.objects.create(business_role=role, resource="medical_documents",
                action=action, scope="business", is_allowed=True)
if participation_fixture or files_fixture:
    from django.contrib.auth import get_user_model
    from apps.branches.models import BranchAccess
    from apps.businesses.models import BusinessMember, RolePermission
    from apps.medical.models import MedicalRoleAssignment
    business = Business.objects.get(slug="medical-role")
    doctor_assignment = MedicalRoleAssignment.objects.get(member__user__email="medical-role-doctor@example.test")
    for action in ("view", "create", "approve", "manage"):
        RolePermission.objects.get_or_create(business_role=doctor_assignment.business_role,
            resource="medical_participation", action=action, defaults={"scope": "business", "is_allowed": True})
    RolePermission.objects.get_or_create(business_role=doctor_assignment.business_role,
        resource="medical_patients", action="view", defaults={"scope": "business", "is_allowed": True})
    head, created = get_user_model().objects.get_or_create(username="medical-participation-head",
        defaults={"email": "medical-participation-head@example.test", "full_name": "Synthetic medical head"})
    if created:
        head.set_password(os.environ["E2E_PASSWORD"])
        head.save(update_fields=["password"])
        member = BusinessMember.objects.create(business=business, user=head, role="admin")
        BranchAccess.objects.create(member=member, all_branches=True)
        assignment = MedicalRoleAssignment.objects.create(member=member, business_role=doctor_assignment.business_role,
            kind="head", granted_by=business.owner)
        assignment.branches.set(doctor_assignment.branches.all())
    if files_fixture:
        RolePermission.objects.get_or_create(business_role=doctor_assignment.business_role,
            resource="medical_records", action="manage", defaults={"scope": "business", "is_allowed": True})
if proposal_fixture:
    from django.contrib.auth import get_user_model
    from apps.branches.models import Branch, BranchAccess
    from apps.businesses.models import BusinessMember
    from apps.medical.models import MedicalRoleAssignment
    business = Business.objects.get(slug="medical-role")
    source = MedicalRoleAssignment.objects.get(member__user__email="medical-role-doctor@example.test")
    recipient, created = get_user_model().objects.get_or_create(username="medical-transfer-recipient",
        defaults={"email": "medical-transfer-recipient@example.test", "full_name": "Synthetic second-branch clinician"})
    if created:
        recipient.set_password(os.environ["E2E_PASSWORD"])
        recipient.save(update_fields=["password"])
        member = BusinessMember.objects.create(business=business, user=recipient, role="admin")
        branch = Branch.objects.get(business=business, name="Second")
        grant = BranchAccess.objects.create(member=member, all_branches=False)
        grant.branches.add(branch)
        assignment = MedicalRoleAssignment.objects.create(member=member, business_role=source.business_role,
            kind="doctor", granted_by=business.owner)
        assignment.branches.add(branch)
import_employee_fixtures()
if templates_fixture or roles_fixture or rollout_fixture:
    from apps.businesses.models import BusinessMember
    business = Business.objects.get(slug="medical-role")
    owner = business.owner
    owner.set_password(os.environ["E2E_PASSWORD"])
    owner.full_name = "Synthetic owner"
    owner.save(update_fields=["password", "full_name"])
    BusinessMember.objects.get_or_create(business=business, user=owner, defaults={"role": "owner"})
if roles_fixture:
    from django.contrib.auth import get_user_model
    from apps.branches.models import Branch, BranchAccess
    for index in range(8):
        user, created = get_user_model().objects.get_or_create(username=f"medical-role-target-{index}",
            defaults={"email": f"medical-role-target-{index}@example.test", "full_name": f"Synthetic role target {index}"})
        if created and index == 1:
            user.set_password(os.environ["E2E_PASSWORD"])
            user.save(update_fields=["password"])
        member, _ = BusinessMember.objects.get_or_create(business=business, user=user, defaults={"role": "specialist", "staff_position": "doctor"})
        grant, _ = BranchAccess.objects.get_or_create(member=member, defaults={"all_branches": False})
        grant.branches.add(Branch.objects.get(business=business, name="First"))
settings.REST_FRAMEWORK["DEFAULT_THROTTLE_RATES"]["auth_login"] = "200/min"
if rollout_fixture:
    from django.contrib.auth import get_user_model
    from apps.accounts.google_auth_signup import create_owner_account
    if not get_user_model().objects.filter(email="rollout-other@example.test").exists():
        create_owner_account({"email": "rollout-other@example.test", "password": os.environ["E2E_PASSWORD"],
            "business_name": "Synthetic other industry", "business_type": "beauty"})
if roles_fixture and len(sys.argv) > 1 and sys.argv[1] in ("disable-role-module", "enable-role-module"):
    BusinessCapability.objects.filter(business__slug="medical-role", module_key="medical_records").update(
        is_enabled=sys.argv[1] == "enable-role-module")
    sys.exit(0)
if len(sys.argv) > 2 and sys.argv[1] == "history-filters-populate":
    from datetime import datetime
    from apps.branches.models import Branch
    from apps.medical.models import MedicalEncounter
    from apps.medical.encounter_content import append_encounter_revision
    appointment = Appointment.objects.select_related("business", "resource__linked_user").get(
        pk=int(sys.argv[2]), business__slug="medical-role")
    encounter = MedicalEncounter.objects.get(appointment=appointment)
    actor = appointment.resource.linked_user
    MedicalEncounter.objects.filter(pk=encounter.pk).update(revision=2,
        started_at=datetime.fromisoformat("2026-10-10T10:00:00+00:00"))
    encounter.refresh_from_db()
    append_encounter_revision(encounter=encounter, author=actor, content={"plan": "Synthetic selected history v2"})
    branch, _ = Branch.objects.get_or_create(business=appointment.business, name="Synthetic history branch")
    other_appointment = Appointment.objects.create(business=appointment.business, client=appointment.client,
        resource=appointment.resource, service=appointment.service, branch=branch,
        start_at=appointment.start_at, end_at=appointment.end_at)
    other = MedicalEncounter.objects.create(business=appointment.business, patient=encounter.patient,
        record=encounter.record, appointment=other_appointment, branch=branch,
        primary_clinician=encounter.primary_clinician)
    append_encounter_revision(encounter=other, author=appointment.business.owner,
        content={"plan": "Synthetic other branch finalized"})
    now = timezone.now()
    MedicalEncounter.objects.filter(pk=other.pk).update(state="finalized", started_at=datetime.fromisoformat("2026-10-11T10:00:00+00:00"),
        ended_at=now, finalized_at=now, finalized_by=actor)
    sys.exit(0)
if len(sys.argv) > 2 and sys.argv[1] == "clinical-visit-plans-populate":
    from apps.scheduling.models import VisitPlan, VisitPlanStep
    appointment = Appointment.objects.select_related("business", "resource__linked_user").get(
        pk=int(sys.argv[2]), business__slug="medical-role")
    BusinessCapability.objects.update_or_create(business=appointment.business, module_key="visit_plans",
        defaults={"is_enabled": True})
    for index in range(int(sys.argv[3]) + 1):
        plan = VisitPlan.objects.create(business=appointment.business, client=appointment.client,
            responsible_user=appointment.resource.linked_user, created_by=appointment.business.owner,
            is_archived=index == int(sys.argv[3]))
        VisitPlanStep.objects.create(plan=plan, position=1, service=appointment.service,
            resource=appointment.resource, branch=appointment.branch,
            appointment=appointment if index == 0 else None)
    sys.exit(0)
if len(sys.argv) > 2 and sys.argv[1] == "clinical-representatives-populate":
    from datetime import timedelta
    from apps.medical.models import PatientRepresentative
    from apps.medical.identity_crypto import encrypt_medical_value
    appointment = Appointment.objects.get(pk=int(sys.argv[2]), business__slug="medical-role")
    patient = PatientProfile.objects.get(business=appointment.business, client=appointment.client)
    now = timezone.now()
    for index in range(int(sys.argv[3])):
        state = ("active", "scheduled", "expired", "revoked")[index % 4]
        start = now + timedelta(days=1) if state == "scheduled" else now - timedelta(days=2)
        end = now - timedelta(days=1) if state == "expired" else now + timedelta(days=2)
        client = Client.objects.create(business=appointment.business, full_name=f"Synthetic representative {index} {state}")
        relation = PatientRepresentative.objects.create(patient=patient, representative_client=client,
            authority_encrypted="pending", verified_by=appointment.business.owner, verified_at=now-timedelta(days=3),
            valid_from=start, valid_until=end)
        authority = {"patient_id": patient.pk, "representative_client_id": client.pk,
            "valid_from": start.isoformat(), "valid_until": end.isoformat(), "permissions": ["give_consent"],
            "permission_labels": {"give_consent": {"ru": "Согласие", "kk": "Келісім", "en": "Consent"}}}
        relation.authority_encrypted = encrypt_medical_value(json.dumps(authority), business_id=patient.business_id,
            subject_id=relation.pk, purpose="representative_authority")
        if state == "revoked":
            relation.revoked_at, relation.revoked_by, relation.revocation_encrypted = now, appointment.business.owner, "synthetic"
        relation.save()
    sys.exit(0)
if len(sys.argv) > 1 and sys.argv[1] == "reception-administrative-prepare":
    from completion_fixture import prepare_completion
    from apps.medical.models import MedicalEncounter
    from apps.medical.tests_reception_claims import reception_member
    from apps.businesses.models import RolePermission
    from apps.scheduling.models import Resource, Appointment
    entry=prepare_completion()
    encounter=MedicalEncounter.objects.select_related("business__owner","branch").get(appointment_id=entry["appointment_id"])
    receptionist,member,_=reception_member(encounter.business,encounter.business.owner,encounter.branch,f"admin-{encounter.pk}")
    receptionist.set_password(os.environ["E2E_PASSWORD"]);receptionist.full_name="Synthetic referral author";receptionist.save()
    member.refresh_from_db()
    member.crm_access["appointments"] = {"view": "business"}
    member.save(update_fields=["crm_access"])
    staff=Resource.objects.create(business=encounter.business,name="Synthetic specialist without login",resource_type="staff")
    Appointment.objects.filter(pk=entry["appointment_id"]).update(resource=staff)
    print(json.dumps(entry|{"email":receptionist.email,"business_id":encounter.business_id,"branch_id":encounter.branch_id,"staff_id":staff.pk}));sys.exit(0)
if len(sys.argv) > 2 and sys.argv[1] == "reception-duty-request":
    from apps.medical.models import MedicalEncounter
    from apps.medical.reception_requests import request_primary_follow_up
    from datetime import timedelta
    encounter = MedicalEncounter.objects.select_related("primary_clinician__user", "appointment").get(appointment_id=int(sys.argv[2]))
    now = django.utils.timezone.now()
    item, _ = request_primary_follow_up(actor=encounter.primary_clinician.user,business_id=encounter.business_id,
        patient_id=encounter.patient_id,encounter_id=encounter.pk,expected_revision=encounter.revision,
        service_id=encounter.appointment.service_id,preferred_resource_id=encounter.appointment.resource_id,
        recommended_from=now.date(),recommended_until=now.date()+timedelta(days=14),patient_in_clinic=True,idempotency_key="synthetic-live-queue")
    print(json.dumps({"request_id":item.pk}));sys.exit(0)
if files_fixture and len(sys.argv) > 1 and sys.argv[1] == "reception-ready-print":
    from final_correction_fixture import prepare, finalize_fixture
    from apps.branches.models import BranchAccess
    from apps.businesses.models import BusinessMember
    from apps.medical.models import MedicalDocumentFinalization, MedicalEncounter
    from django.contrib.auth import get_user_model
    # Only the isolated fixture process prepares a synthetic final document.
    # The normal web server and the administrator do not receive signing access.
    settings.MEDICAL_SYNTHETIC_SIGNING_ENABLED = True
    entry = finalize_fixture(prepare())
    from apps.medical.encounter_content import CLINICAL_FIELDS
    from apps.medical.encounter_services import save_primary_encounter_draft
    from apps.medical.encounter_completion import complete_primary_encounter
    encounter = MedicalEncounter.objects.select_related("primary_clinician__user", "appointment", "business").get(
        appointment_id=entry["appointment_id"])
    scope = dict(actor=encounter.primary_clinician.user, business_id=entry["business_id"],
                 patient_id=entry["patient_id"], encounter_id=encounter.pk)
    exam, _ = save_primary_encounter_draft(**scope, expected_revision=encounter.revision,
        content={field: "Synthetic completed care" for field in CLINICAL_FIELDS}, idempotency_key="finish-exam")
    complete_primary_encounter(**scope, expected_revision=exam.revision,
        expected_appointment_updated_at=encounter.appointment.updated_at, reason="Synthetic early finish",
        idempotency_key="finish-visit")
    artifact = MedicalDocumentFinalization.objects.get(version_id=entry["version_id"]).artifact
    director = get_user_model().objects.create_user(username=f"print-owner-{encounter.pk}", role="business_owner",
        email=f"print-owner-{encounter.pk}@example.test", password=os.environ["E2E_PASSWORD"])
    encounter.business.owner = director
    encounter.business.save(update_fields=["owner"])
    BusinessMember.objects.create(user=director, business=encounter.business, role="owner")
    admin = get_user_model().objects.create_user(username=f"print-desk-{encounter.pk}",
        email=f"print-desk-{encounter.pk}@example.test", password=os.environ["E2E_PASSWORD"])
    member = BusinessMember.objects.create(business=encounter.business, user=admin, staff_position="administrator",
        crm_access={"clients": {"view": "business"}, "medical_documents": {"print_ready": "business"}})
    BranchAccess.objects.create(member=member, all_branches=False).branches.add(encounter.branch)
    print(json.dumps(entry | {"admin_email": admin.email, "director_email": director.email, "pdf_digest": artifact.sha256}))
    sys.exit(0)
if len(sys.argv) > 1 and sys.argv[1] == "reception-duty-prepare":
    from completion_fixture import prepare_completion
    from apps.medical.models import MedicalEncounter
    from apps.medical.tests_reception_claims import reception_member
    from apps.businesses.models import BusinessMember
    from django.contrib.auth import get_user_model
    entry = prepare_completion()
    encounter = MedicalEncounter.objects.select_related("business__owner", "branch").get(appointment_id=entry["appointment_id"])
    business = encounter.business
    owner = get_user_model().objects.create_user(username=f"duty-owner-{business.pk}", email=f"duty-owner-{business.pk}@example.test", password=os.environ["E2E_PASSWORD"])
    business.owner = owner; business.save(update_fields=["owner"])
    BusinessMember.objects.create(business=business,user=owner,role="owner")
    lead, lead_member, _ = reception_member(business, owner, encounter.branch, f"duty-lead-{business.pk}")
    deputy, deputy_member, _ = reception_member(business, owner, encounter.branch, f"duty-deputy-{business.pk}")
    for user, name in [(lead,"Synthetic shift lead"),(deputy,"Synthetic shift deputy")]:
        user.set_password(os.environ["E2E_PASSWORD"]); user.full_name=name; user.save()
    print(json.dumps(entry | {"owner_email":owner.email,"lead_email":lead.email,"business_id":business.pk,"branch_id":encounter.branch_id,"lead_id":lead_member.pk,"deputy_id":deputy_member.pk}))
    sys.exit(0)
if len(sys.argv) > 1 and sys.argv[1] == "reception-contact-prepare":
    from completion_fixture import prepare_completion
    from apps.medical.models import MedicalEncounter
    from apps.medical.tests_reception_claims import reception_member
    from apps.medical.reception_requests import request_primary_follow_up
    from apps.medical.reception_claims import claim_reception_request
    from datetime import timedelta
    entry = prepare_completion()
    encounter = MedicalEncounter.objects.select_related("business__owner", "patient", "branch", "primary_clinician__user", "appointment").get(appointment_id=entry["appointment_id"])
    receptionist, member, _ = reception_member(encounter.business, encounter.business.owner, encounter.branch, str(encounter.pk))
    receptionist.set_password(os.environ["E2E_PASSWORD"])
    receptionist.full_name = "Synthetic contact receptionist"
    receptionist.save()
    now = django.utils.timezone.now()
    item, _ = request_primary_follow_up(actor=encounter.primary_clinician.user, business_id=encounter.business_id,
        patient_id=encounter.patient_id, encounter_id=encounter.pk, expected_revision=encounter.revision,
        service_id=encounter.appointment.service_id, preferred_resource_id=encounter.appointment.resource_id,
        recommended_from=now.date(), recommended_until=now.date() + timedelta(days=30),
        patient_in_clinic=False, idempotency_key="synthetic-contact-request")
    claim_reception_request(actor=receptionist, business_id=encounter.business_id, request_id=item.pk,
        expected_revision=1, idempotency_key="synthetic-contact-claim")
    print(json.dumps(entry | {"email": receptionist.email, "request_id": item.pk, "business_id": encounter.business_id}))
    sys.exit(0)
if len(sys.argv) > 1 and sys.argv[1] == "issuance-prepare":
    from final_correction_fixture import prepare, finalize_fixture
    from apps.medical.models import MedicalEncounter, MedicalRoleAssignment
    from apps.businesses.models import RolePermission
    settings.MEDICAL_SYNTHETIC_SIGNING_ENABLED = True
    entry = finalize_fixture(prepare(issuable=True, follow_up=len(sys.argv) > 2 and sys.argv[2] == "core"))
    encounter = MedicalEncounter.objects.select_related("business").get(appointment_id=entry["appointment_id"])
    role = MedicalRoleAssignment.objects.get(member=encounter.primary_clinician).business_role
    RolePermission.objects.create(business_role=role, resource="medical_documents", action="issue", scope="own")
    import_employee_fixtures()
    print(json.dumps(entry | {"encounter_id": encounter.pk, "business_slug": encounter.business.slug}))
    sys.exit(0)
if len(sys.argv) > 1 and sys.argv[1] == "final-correction-prepare":
    from final_correction_fixture import prepare, finalize_fixture, timed_fixture
    settings.MEDICAL_SYNTHETIC_SIGNING_ENABLED = True
    entry = finalize_fixture(prepare())
    print(json.dumps(timed_fixture(entry) if len(sys.argv) > 2 and sys.argv[2] == "timed" else entry))
    sys.exit(0)
if len(sys.argv) == 4 and sys.argv[1] == "signing-doctor-review":
    from apps.medical.models import MedicalDocumentRevision
    from apps.medical.document_head_review import confirm_document_by_head
    from apps.medical.document_review_services import transition_document_review

    version = MedicalDocumentRevision.objects.select_related("document__encounter__primary_clinician__user").get(
        pk=int(sys.argv[3]), document__encounter__appointment_id=int(sys.argv[2]), document__business__slug="medical-role")
    encounter = version.document.encounter
    scope = dict(business_id=encounter.business_id, patient_id=encounter.patient_id, version_id=version.pk)
    clinician = dict(**scope, actor=encounter.primary_clinician.user, appointment_id=encounter.appointment_id)
    reviewer = get_user_model().objects.get(email="medical-participation-head@example.test")
    transition_document_review(**clinician, expected_state_revision=1, target="ready_for_review",
        reason="", idempotency_key=f"e2e-submit-{version.pk}")
    confirm_document_by_head(**scope, actor=reviewer, head_branch_id=encounter.branch_id, expected_state_revision=2,
        idempotency_key=f"e2e-head-review-{version.pk}")
    transition_document_review(**clinician, expected_state_revision=2, target="reviewed",
        reason="", idempotency_key=f"e2e-review-{version.pk}")
    sys.exit(0)
if len(sys.argv) > 2 and sys.argv[1] in {"head-review-prepare", "signing-prepare", "signing-doctor-prepare", "signing-doctor-template"}:
    signing = sys.argv[1] != "head-review-prepare"
    template_only = sys.argv[1] == "signing-doctor-template"
    signing_doctor = template_only or sys.argv[1] == "signing-doctor-prepare"
    from apps.medical.models import MedicalEncounter, MedicalRoleAssignment
    from apps.medical.common_template_services import save_common_template_draft, submit_common_template
    from apps.medical.template_reviews import decide_template_review
    from apps.medical.document_rule_services import save_document_rules
    from apps.medical.document_services import save_primary_document_draft
    from apps.medical.document_review_services import transition_document_review
    encounter = MedicalEncounter.objects.select_related("patient", "primary_clinician__user").get(
        appointment_id=int(sys.argv[2]), business__slug="medical-role")
    actor, patient = encounter.primary_clinician.user, encounter.patient
    reviewer = get_user_model().objects.get(username="medical-template-head")
    title = f"Synthetic head review {patient.pk}"
    template, _ = save_common_template_draft(actor=reviewer, business_id=patient.business_id,
        title=title, text="Synthetic review contents", idempotency_key=f"head-template-{patient.pk}")
    submit_common_template(actor=reviewer, business_id=patient.business_id, version_id=template.pk,
        idempotency_key=f"head-submit-{patient.pk}")
    decide_template_review(actor=reviewer, business_id=patient.business_id, version_id=template.pk,
        decision="approved", reason="", idempotency_key=f"head-template-review-{patient.pk}")
    save_document_rules(actor=reviewer, business_id=patient.business_id, template_ids=[template.template_id],
        reason="Synthetic review rules", idempotency_key=f"head-rules-{patient.pk}", content={
            "name": title, "services": [], "default": {"required_at": "optional", "required_fields": [] if signing else ["patient.full_name", "clinic.license"],
            "reviewers": ["primary_clinician", "medical_head"], "signers": ["primary_clinician", "patient_or_representative"] if signing_doctor else ["medical_head"] if signing else [], "issuable": template_only}})
    if template_only:
        clinician = MedicalRoleAssignment.objects.get(member=encounter.primary_clinician)
        head = MedicalRoleAssignment.objects.get(member__user__email="medical-participation-head@example.test")
        for assignment, action, scope in ((clinician, "sign", "business"), (clinician, "export", "own"),
                                          (clinician, "issue", "own"), (head, "approve", "business")):
            RolePermission.objects.update_or_create(business_role=assignment.business_role,
                resource="medical_documents", action=action, defaults={"scope": scope, "is_allowed": True})
        import_employee_fixtures()
        print(json.dumps({"title": title}))
        sys.exit(0)
    version, _ = save_primary_document_draft(actor=actor, business_id=patient.business_id, patient_id=patient.pk,
        encounter_id=encounter.pk, expected_encounter_revision=encounter.revision,
        expected_patient_revision=patient.revision, template_version_id=template.pk,
        document_text="Synthetic review contents", idempotency_key=f"head-document-{patient.pk}")
    transition_document_review(actor=actor, business_id=patient.business_id, patient_id=patient.pk,
        version_id=version.pk, appointment_id=encounter.appointment_id, expected_state_revision=1,
        target="ready_for_review", reason="", idempotency_key=f"head-ready-{patient.pk}")
    assignment = MedicalRoleAssignment.objects.get(member__user__email="medical-participation-head@example.test")
    RolePermission.objects.update_or_create(business_role=assignment.business_role, resource="medical_documents",
        action="approve", defaults={"scope": "business", "is_allowed": True})
    import_employee_fixtures()
    if signing:
        from django.test import override_settings
        from apps.medical.document_head_review import confirm_document_by_head
        from apps.medical.document_artifact_services import prepare_document_signing_pdf
        from apps.medical.signing_services import start_synthetic_signing
        from apps.core.models import FileAttachment
        clinician_assignment = MedicalRoleAssignment.objects.get(member=encounter.primary_clinician)
        for signing_assignment in (assignment, clinician_assignment):
            RolePermission.objects.update_or_create(business_role=signing_assignment.business_role, resource="medical_documents",
                action="sign", defaults={"scope": "business", "is_allowed": True})
        if signing_doctor:
            RolePermission.objects.update_or_create(business_role=clinician_assignment.business_role,
                resource="medical_documents", action="export", defaults={"scope": "own", "is_allowed": True})
        import_employee_fixtures()
        confirm_document_by_head(actor=assignment.member.user, business_id=patient.business_id, patient_id=patient.pk,
            version_id=version.pk, head_branch_id=encounter.branch_id, expected_state_revision=2,
            idempotency_key=f"signing-head-{patient.pk}")
        transition_document_review(actor=actor, business_id=patient.business_id, patient_id=patient.pk,
            version_id=version.pk, appointment_id=encounter.appointment_id, expected_state_revision=2,
            target="reviewed", reason="", idempotency_key=f"signing-review-{patient.pk}")
        scope = dict(actor=actor, business_id=patient.business_id, patient_id=patient.pk,
            version_id=version.pk, appointment_id=encounter.appointment_id)
        if not signing_doctor:
            artifact, _ = prepare_document_signing_pdf(**scope, language="ru")
            FileAttachment.objects.filter(pk=artifact.attachment_id).update(scan_status="clean", scan_sha256=artifact.sha256)
            with override_settings(MEDICAL_SYNTHETIC_SIGNING_ENABLED=True, ENVIRONMENT="test"):
                start_synthetic_signing(**scope, artifact_id=artifact.pk, idempotency_key=f"signing-session-{patient.pk}")
    print(json.dumps({"title": title, "version_id": version.pk}))
    sys.exit(0)
if len(sys.argv) > 2 and sys.argv[1] == "historical-documents-populate":
    from apps.medical.models import MedicalEncounter
    from apps.medical.template_services import save_personal_template_draft
    from apps.medical.template_reviews import submit_personal_template, decide_template_review
    from apps.medical.document_services import save_primary_document_draft
    encounter = MedicalEncounter.objects.select_related("patient", "primary_clinician__user").get(
        appointment_id=int(sys.argv[2]), business__slug="medical-role")
    actor, patient = encounter.primary_clinician.user, encounter.patient
    head = get_user_model().objects.get(username="medical-template-head")
    template, _ = save_personal_template_draft(actor=actor, business_id=patient.business_id,
        title=f"Synthetic historical document {patient.pk}", text="Synthetic source",
        idempotency_key=f"history-document-template-{patient.pk}")
    submit_personal_template(actor=actor, business_id=patient.business_id, version_id=template.pk,
        idempotency_key=f"history-document-submit-{patient.pk}")
    decide_template_review(actor=head, business_id=patient.business_id, version_id=template.pk,
        decision="approved", reason="Synthetic review", idempotency_key=f"history-document-approve-{patient.pk}")
    print_tail = ("\n" + "\n".join(f"Строка {line}: Қазақша мәтін және русский текст." for line in range(85))
                  if len(sys.argv) > 4 and sys.argv[4] == "print-long" else "")
    for index in range(int(sys.argv[3])):
        payload = dict(actor=actor, business_id=patient.business_id, patient_id=patient.pk,
            encounter_id=encounter.pk, expected_encounter_revision=encounter.revision,
            expected_patient_revision=patient.revision, template_version_id=template.pk)
        first, _ = save_primary_document_draft(**payload, idempotency_key=f"history-document-{patient.pk}-{index}",
            document_text=f"Synthetic historical document {index} v1" + print_tail)
        if index == 0:
            save_primary_document_draft(**payload, document_id=first.document_id, expected_document_revision=1,
                idempotency_key=f"history-document-update-{patient.pk}", reason="Synthetic correction",
                document_text="Synthetic historical document 0 v2")
    now = timezone.now()
    MedicalEncounter.objects.filter(pk=encounter.pk).update(state="finalized", ended_at=now, finalized_at=now, finalized_by=actor)
    Appointment.objects.filter(pk=encounter.appointment_id).update(status="completed")
    sys.exit(0)
if len(sys.argv) > 2 and sys.argv[1] in ("historical-orders-context", "historical-orders-populate", "historical-orders-end", "form-057-ready", "form-058-ready"):
    from apps.medical.record_services import open_dental_record
    from apps.medical.encounter_services import open_primary_encounter
    from apps.medical.order_services import save_order_draft
    from apps.medical.models import MedicalEncounter, TreatmentParticipation
    appointment = Appointment.objects.select_related("business", "resource__linked_user").get(
        pk=int(sys.argv[2]), business__slug="medical-role")
    patient = PatientProfile.objects.get(business=appointment.business, client=appointment.client)
    actor = appointment.resource.linked_user
    if sys.argv[1] in ("historical-orders-context", "form-057-ready", "form-058-ready"):
        source = {}
        if sys.argv[1] in ("form-057-ready", "form-058-ready"):
            from apps.medical.encounter_content import CLINICAL_FIELDS
            source["content"] = dict.fromkeys(CLINICAL_FIELDS, "Synthetic form 058 clinical entry")
        record, _ = open_dental_record(actor=actor, business_id=patient.business_id, patient_id=patient.pk,
            appointment_id=appointment.pk, expected_patient_revision=patient.revision,
            number=f"HISTORY-{patient.pk}", idempotency_key=f"history-record-{patient.pk}")
        version, _ = open_primary_encounter(actor=actor, business_id=patient.business_id, patient_id=patient.pk,
            record_id=record.pk, appointment_id=appointment.pk, expected_patient_revision=patient.revision,
            expected_appointment_updated_at=appointment.updated_at, idempotency_key=f"history-encounter-{patient.pk}",
            **source)
        encounter = version.encounter
        now = timezone.now()
        TreatmentParticipation.objects.get_or_create(patient=patient, member=encounter.primary_clinician,
            branch=encounter.branch, defaults={"state": "active", "proposed_by": appointment.business.owner,
                "proposed_at": now, "accepted_at": now})
        if sys.argv[1] in ("form-057-ready", "form-058-ready"):
            from zoneinfo import ZoneInfo
            from apps.businesses.models import RolePermission
            from apps.medical.identity_crypto import encrypt_medical_value, iin_digest
            identity = dict(business_id=patient.business_id, subject_id=patient.client_id)
            iin = f"8501014{patient.pk:05d}"
            patient.demographics_encrypted = encrypt_medical_value(
                json.dumps({"date_of_birth": "1985-01-01", "sex": "female", "address": "Synthetic address"}),
                purpose="demographics", **identity)
            patient.iin_encrypted = encrypt_medical_value(iin, purpose="iin", **identity)
            patient.iin_digest = iin_digest(iin, business_id=patient.business_id)
            patient.save(update_fields=["demographics_encrypted", "iin_encrypted", "iin_digest"])
            started_at = (now - timedelta(days=appointment.pk)).replace(hour=8) if sys.argv[1] == "form-057-ready" else encounter.started_at
            MedicalEncounter.objects.filter(pk=encounter.pk).update(
                state="finalized", started_at=started_at, ended_at=now, finalized_at=now, finalized_by=actor)
            Appointment.objects.filter(pk=appointment.pk).update(status="completed")
            role = encounter.primary_clinician.medical_role_assignment.business_role
            for resource, action in (("medical_documents", "view"), ("medical_documents", "create"),
                                     ("medical_patients", "view"), ("medical_records", "view")):
                RolePermission.objects.get_or_create(business_role=role, resource=resource, action=action,
                    defaults={"scope": "own", "is_allowed": True})
            import_employee_fixtures()
            print(json.dumps({"client_id": patient.client_id, "appointment_id": appointment.pk,
                              "record_number": record.number,
                              "report_date": started_at.astimezone(ZoneInfo(patient.business.timezone)).date().isoformat()}))
    elif sys.argv[1] == "historical-orders-end":
        TreatmentParticipation.objects.filter(patient=patient, state="active").update(
            state="ended", closed_at=timezone.now(), closed_by=appointment.business.owner)
    else:
        encounter = MedicalEncounter.objects.get(appointment=appointment)
        for index in range(int(sys.argv[3])):
            payload = dict(actor=actor, business_id=patient.business_id, patient_id=patient.pk,
                encounter_id=encounter.pk, expected_encounter_revision=encounter.revision,
                expected_patient_revision=patient.revision)
            first, _ = save_order_draft(**payload, idempotency_key=f"history-order-{patient.pk}-{index}",
                content={"kind": "other", "text": f"Synthetic historical order {index} v1", "medication": {}})
            if index == 0:
                save_order_draft(**payload, order_id=first.order_id, expected_order_revision=1,
                    idempotency_key=f"history-order-update-{patient.pk}", reason="Synthetic correction",
                    content={"kind": "other", "text": "Synthetic historical order 0 v2", "medication": {}})
        now = timezone.now()
        MedicalEncounter.objects.filter(pk=encounter.pk).update(state="finalized", ended_at=now,
            finalized_at=now, finalized_by=actor)
        Appointment.objects.filter(pk=appointment.pk).update(status="completed")
    sys.exit(0)
if len(sys.argv) > 2 and sys.argv[1] in ("client-entry-pages", "client-entry-empty"):
    from copy import copy
    base = Appointment.objects.get(pk=int(sys.argv[2]), business__slug="medical-role")
    if sys.argv[1] == "client-entry-empty":
        Appointment.objects.filter(business=base.business, client=base.client).update(status="cancelled")
    else:
        for index in range(21):
            item = copy(base)
            item.pk = None
            item.start_at = base.start_at + timedelta(days=index + 1)
            item.end_at = base.end_at + timedelta(days=index + 1)
            item.save()
    sys.exit(0)
if len(sys.argv) > 1 and sys.argv[1] == "overview-demographics":
    from apps.medical.identity_crypto import encrypt_medical_value
    for patient in PatientProfile.objects.filter(business__slug="medical-role"):
        patient.demographics_encrypted = encrypt_medical_value(json.dumps({"date_of_birth": "2000-02-29"}),
            business_id=patient.business_id, subject_id=patient.client_id, purpose="demographics")
        patient.save(update_fields=["demographics_encrypted"])
    sys.exit(0)
if files_fixture and len(sys.argv) > 1 and sys.argv[1] == "ordinary-new-appointment":
    from uuid import uuid4
    from django.db import transaction
    from apps.accounts.google_auth_signup import create_owner_account
    from apps.services.models import Service
    with transaction.atomic():
        marker = uuid4().hex[:12]
        owner, business = create_owner_account({"email": f"ordinary-{marker}@example.test",
            "password": os.environ["E2E_PASSWORD"], "business_name": f"Synthetic ordinary {marker}",
            "business_type": "beauty"})
        client = Client.objects.create(business=business, full_name=f"Synthetic client {marker}")
        service = Service.objects.create(business=business, name=f"Synthetic service {marker}", duration_minutes=30)
        start = timezone.now() + timedelta(days=2)
        appointment = Appointment.objects.create(business=business, client=client, service=service,
            branch=business.branches.get(), start_at=start, end_at=start + timedelta(minutes=30))
    print(json.dumps({"email": owner.email, "appointment_id": appointment.pk,
        "date": start.date().isoformat(), "client_name": client.full_name}))
    sys.exit(0)
if files_fixture and len(sys.argv) > 1 and sys.argv[1] == "reception-new-appointment":
    from uuid import uuid4
    from django.db import transaction
    from apps.branches.models import Branch, BranchAccess, BranchService, SpecialistBranch, ScheduleDay
    from apps.medical.models import MedicalRoleAssignment
    from apps.scheduling.models import Resource
    from apps.services.models import Service
    with transaction.atomic():
        business = Business.objects.get(slug="medical-role")
        source = Appointment.objects.filter(business=business).select_related("resource__linked_user").order_by("pk").first()
        marker = uuid4().hex[:12]
        branch = Branch.objects.create(business=business, name=f"Synthetic reception {marker}", uses_business_defaults=False)
        services = [Service.objects.create(business=business, name=f"Reception {marker} service {index}",
            duration_minutes=30, price_from=100) for index in (1, 2)]
        for service in services:
            BranchService.objects.create(business=business, branch=branch, service=service, duration_minutes=30, price_from=100)
        resource = Resource.objects.create(business=business, name=f"Reception {marker} specialist",
            resource_type="staff", linked_user=source.resource.linked_user)
        staff_branch = SpecialistBranch.objects.create(business=business, branch=branch, resource=resource)
        staff_branch.services.add(*services)
        for weekday in range(7):
            for target in (None, resource):
                ScheduleDay.objects.create(business=business, branch=branch, resource=target, weekday=weekday,
                    intervals=[{"start": "08:00", "end": "20:00"}])
        from apps.scheduling.availability import get_available_slots
        assert get_available_slots(business, services[1], timezone.localdate() + timedelta(days=24),
            resource=resource, branch=branch), "Synthetic reception setup must provide bookable slots"
        assignment = MedicalRoleAssignment.objects.get(member__business=business, member__user=source.resource.linked_user)
        assignment.branches.add(branch)
        grant, _ = BranchAccess.objects.get_or_create(member=assignment.member, defaults={"all_branches": False})
        if not grant.all_branches:
            grant.branches.add(branch)
        import_employee_fixtures()
        client = Client.objects.create(business=business, full_name=f"Synthetic reception patient {marker}")
        PatientProfile.objects.create(business=business, client=client, created_by=business.owner,
            identity_status="verified", verified_at=timezone.now(), verified_by=business.owner,
            verification_evidence_encrypted="synthetic-fixture-only")
        start = (timezone.now() + timedelta(days=3)).replace(hour=9, minute=0, second=0, microsecond=0)
        appointment = Appointment.objects.create(business=business, client=client, service=services[0],
            resource=resource, branch=branch, start_at=start, end_at=start + timedelta(minutes=30))
    print(json.dumps({"appointment_id": appointment.pk, "client_id": client.pk,
        "service_search": f"Reception {marker}", "alternative_service": services[1].name,
        "branch_name": branch.name, "doctor_email": source.resource.linked_user.email, "timezone": business.timezone}))
    sys.exit(0)
if files_fixture and len(sys.argv) > 1 and sys.argv[1] == "reception-new-member":
    from uuid import uuid4
    from django.contrib.auth import get_user_model
    from apps.businesses.models import BusinessMember, BusinessRole, RolePermission
    from apps.branches.models import BranchAccess
    from apps.medical.models import MedicalRoleAssignment
    from django.db.models import Q
    appointment = Appointment.objects.filter(Q(business__slug="medical-role") | Q(business__slug__startswith="completion-")).get(pk=int(sys.argv[2]))
    marker = uuid4().hex
    receptionist = get_user_model().objects.create_user(username=f"reception-{marker}",
        email=f"reception-{marker}@example.test", password=os.environ["E2E_PASSWORD"],
        full_name=f"Synthetic reception {marker[:8]}")
    role = BusinessRole.objects.create(business=appointment.business, name=f"Reception {marker}")
    member = BusinessMember.objects.create(business=appointment.business, user=receptionist,
        role="operator", business_role=role)
    grant = BranchAccess.objects.create(member=member, all_branches=False)
    grant.branches.add(appointment.branch)
    assignment = MedicalRoleAssignment.objects.create(member=member, business_role=role, kind="reception",
        granted_by=appointment.business.owner)
    assignment.branches.add(appointment.branch)
    for resource, actions in (("medical_patients", ("view", "update")), ("clients", ("view",)),
                             ("appointments", ("view", "create", "update")), ("settings", ("view",)),
                             ("dashboard", ("view",))):
        for action in actions:
            RolePermission.objects.create(business_role=role, resource=resource, action=action,
                scope="business", is_allowed=True)
    if len(sys.argv) > 3 and sys.argv[3] == "issue":
        RolePermission.objects.create(business_role=role, resource="medical_documents", action="issue", scope="business", is_allowed=True)
    import_employee_fixtures()
    member.refresh_from_db()
    member.crm_access.update(clients={"view": "business"}, appointments=dict.fromkeys(("view", "create", "update"), "business"))
    member.save(update_fields=["crm_access"])
    print(json.dumps({"email": receptionist.email, "name": receptionist.full_name,
        "member_id": member.pk, "branch_id": appointment.branch_id}))
    sys.exit(0)
if files_fixture and len(sys.argv) > 1 and sys.argv[1] == "assistant-new-member":
    from uuid import uuid4
    from django.contrib.auth import get_user_model
    from apps.businesses.models import BusinessMember, BusinessRole, RolePermission
    from apps.branches.models import BranchAccess
    from apps.medical.models import MedicalRoleAssignment
    appointment = Appointment.objects.get(pk=int(sys.argv[2]), business__slug="medical-role")
    marker = uuid4().hex
    assistant = get_user_model().objects.create_user(username=f"assistant-{marker}",
        email=f"assistant-{marker}@example.test", password=os.environ["E2E_PASSWORD"],
        full_name=f"Synthetic assistant {marker[:8]}")
    member = BusinessMember.objects.create(business=appointment.business, user=assistant, role="specialist")
    role = BusinessRole.objects.create(business=appointment.business, name=f"Assistant {marker}")
    grant = BranchAccess.objects.create(member=member, all_branches=False)
    grant.branches.add(appointment.branch)
    assignment = MedicalRoleAssignment.objects.create(member=member, business_role=role, kind="assistant",
        granted_by=appointment.business.owner)
    assignment.branches.add(appointment.branch)
    for resource, actions in (("medical_records", ("view",)), ("medical_documents", ("create", "update"))):
        for action in actions:
            RolePermission.objects.create(business_role=role, resource=resource, action=action,
                scope="own", is_allowed=True)
    import_employee_fixtures()
    print(json.dumps({"member_id": member.pk, "email": assistant.email, "name": assistant.full_name,
        "business_id": appointment.business_id, "patient_id": PatientProfile.objects.get(client=appointment.client).pk}))
    sys.exit(0)
if templates_fixture and len(sys.argv) > 1 and sys.argv[1] == "template-new-service":
    from apps.services.models import Service
    service = Service.objects.create(business=Business.objects.get(slug="medical-role"),
        name="Synthetic document service " + secrets.token_hex(12))
    print(json.dumps({"id": service.pk, "name": service.name}))
    sys.exit(0)
if len(sys.argv) > 1 and sys.argv[1] == "files-new-appointment":
    from django.db import transaction
    from apps.businesses.models import BusinessMember
    with transaction.atomic():
        business = Business.objects.get(slug="medical-role")
        # This fixture enters through the booking list. Clinical grants alone
        # do not allow the assigned doctor to read the CRM card.
        doctor = BusinessMember.objects.get(business=business, user__email="medical-role-doctor@example.test")
        access = dict(doctor.crm_access or {})
        for resource in ("clients", "appointments"):
            access[resource] = {**access.get(resource, {}), "view": "business"}
        doctor.crm_access = access
        doctor.save(update_fields=["crm_access"])
        source = Appointment.objects.filter(business=business).order_by("pk").first()
        index = Appointment.objects.filter(business=business).order_by("-pk").values_list("pk", flat=True).first() + 1
        if len(sys.argv) > 2:
            previous = Appointment.objects.get(business=business, pk=int(sys.argv[2]))
            client = previous.client
        else:
            client = Client.objects.create(business=business, full_name=f"Synthetic file patient {index}")
            PatientProfile.objects.create(business=business, client=client, created_by=business.owner,
                identity_status="verified", verified_at=timezone.now(), verified_by=business.owner,
                verification_evidence_encrypted="synthetic-fixture-only")
        appointment = Appointment.objects.create(business=business, client=client, service_id=source.service_id,
            resource_id=source.resource_id, branch_id=source.branch_id,
            start_at=source.start_at + timedelta(days=index), end_at=source.end_at + timedelta(days=index))
    print(json.dumps({"appointment_id": appointment.pk, "client_id": client.pk}))
    sys.exit(0)
if booking_printables_fixture and len(sys.argv) == 3 and sys.argv[1] == "booking-printable-fixture":
    from uuid import uuid4
    from apps.businesses.models import BusinessMember, RolePermission
    from apps.medical.models import MedicalRoleAssignment
    from apps.payments.financial_events import capture_booking_price, record_manual_payment_event
    from apps.payments.models import Payment

    visit = Appointment.objects.select_related("business__owner").get(
        business__slug="medical-role", pk=int(sys.argv[2]))
    business, owner = visit.business, visit.business.owner
    business.financial_source_mode = "manual"
    business.save(update_fields=["financial_source_mode"])
    owner.set_password(os.environ["E2E_PASSWORD"])
    owner.save(update_fields=["password"])
    BusinessMember.objects.get_or_create(business=business, user=owner, defaults={"role": "owner"})
    visit.booked_price = 15000
    visit.booking_first_visit = True
    visit.save(update_fields=["booked_price", "booking_first_visit"])
    capture_booking_price(visit)
    assignment = MedicalRoleAssignment.objects.get(member__business=business, member__user__email="medical-role-doctor@example.test")
    for action in ("view", "export"):
        RolePermission.objects.update_or_create(business_role=assignment.business_role, resource="medical_documents",
            action=action, defaults={"scope": "business", "is_allowed": True})
    import_employee_fixtures()
    receipt = Payment.objects.create(business=business, client_id=visit.client_id, kind="receipt",
        amount=1200, currency="KZT", occurred_at=timezone.now(), method="cash", created_by=owner,
        submission_id=uuid4(), request_hash="booking-printables-e2e")
    assert record_manual_payment_event(receipt)
    print(json.dumps({"date": visit.start_at.date().isoformat(), "client_id": visit.client_id, "owner": owner.email}))
    sys.exit(0)
if files_fixture and len(sys.argv) == 3 and sys.argv[1] == "form-058-diary":
    from django.db import transaction
    from apps.businesses.models import RolePermission
    from apps.medical.encounter_content import append_encounter_revision
    from apps.medical.models import MedicalEncounter

    selected = MedicalEncounter.objects.select_related("appointment", "primary_clinician__user").get(
        appointment_id=int(sys.argv[2]), business__slug="medical-role", state="finalized")
    actor = selected.primary_clinician.user
    appointment = selected.appointment
    with transaction.atomic():
        RolePermission.objects.update_or_create(
            business_role=selected.primary_clinician.medical_role_assignment.business_role,
            resource="medical_documents", action="export", defaults={"scope": "own", "is_allowed": True})
        import_employee_fixtures()
        for days, description, closed in (
            (1, "Учебный повторный осмотр", True),
            (3, "Учебный первичный осмотр", True),
            (2, "Учебный незавершённый осмотр", False),
        ):
            started = selected.started_at - timedelta(days=days)
            visit = Appointment.objects.create(business_id=selected.business_id, client_id=appointment.client_id,
                resource_id=appointment.resource_id, service_id=appointment.service_id, branch_id=selected.branch_id,
                start_at=started, end_at=started + timedelta(minutes=30), status="completed" if closed else "created")
            exam = MedicalEncounter.objects.create(business_id=selected.business_id, patient_id=selected.patient_id,
                record_id=selected.record_id, branch_id=selected.branch_id, primary_clinician=selected.primary_clinician,
                appointment=visit, started_at=started)
            version = append_encounter_revision(encounter=exam, author=actor,
                content={"examination": description, "diagnosis": f"{description}: учебное заключение"})
            if closed:
                MedicalEncounter.objects.filter(pk=exam.pk).update(state="finalized", ended_at=version.created_at,
                    finalized_at=version.created_at, finalized_by=actor)
        MedicalEncounter.objects.filter(pk=selected.pk).update(finalized_at=timezone.now())
    sys.exit(0)
if files_fixture and len(sys.argv) > 1 and sys.argv[1] in ("head-documents-revoke", "head-documents-restore"):
    from apps.medical.models import MedicalRoleAssignment
    assignment = MedicalRoleAssignment.objects.get(member__business__slug="medical-role",
        member__user__email="medical-participation-head@example.test")
    branch = assignment.member.business.branches.get(pk=int(sys.argv[2]))
    if sys.argv[1] == "head-documents-revoke":
        assignment.branches.remove(branch)
    else:
        assignment.branches.add(branch)
    import_employee_fixtures()
    sys.exit(0)
if files_fixture and len(sys.argv) > 1 and sys.argv[1] == "document-correction-prepare":
    from apps.medical.models import MedicalDocument
    from apps.medical.correction_access_services import request_correction_access, review_correction_access
    document = MedicalDocument.objects.select_related("encounter__patient", "encounter__appointment__resource").get(
        business__slug="medical-role", encounter__appointment_id=int(sys.argv[2]))
    encounter = document.encounter
    patient = encounter.patient
    correction, _ = request_correction_access(actor=encounter.appointment.resource.linked_user,
        business_id=patient.business_id, encounter_id=encounter.pk, document_id=document.pk,
        expected_patient_revision=patient.revision, expected_target_revision=document.revision,
        reason="Synthetic document correction", idempotency_key=f"pdf-correction-request-{document.pk}")
    review_correction_access(actor=head, business_id=patient.business_id, request_id=correction.pk,
        expected_revision=1, decision="approve", reason="Synthetic approval",
        idempotency_key=f"pdf-correction-review-{document.pk}")
    Appointment.objects.filter(pk=encounter.appointment_id).update(status="completed")
    print(json.dumps({"client_id": patient.client_id, "correction_id": correction.pk}))
    sys.exit(0)
if files_fixture and len(sys.argv) > 1 and sys.argv[1] == "document-correction-expire":
    from apps.medical.models import MedicalCorrectionAccess
    grant = MedicalCorrectionAccess.objects.get(pk=int(sys.argv[2]), patient__business__slug="medical-role",
        document__isnull=False, state="active")
    assert grant.expires_at == grant.reviewed_at + timedelta(hours=24)
    correction_clock_file.write_text(json.dumps(grant.expires_at.isoformat()), encoding="ascii")
    sys.exit(0)
if files_fixture and len(sys.argv) > 1 and sys.argv[1] == "document-correction-clock-reset":
    correction_clock_file.unlink(missing_ok=True)
    sys.exit(0)
if files_fixture and len(sys.argv) > 1 and sys.argv[1] == "files-access-prepare":
    from apps.medical.record_services import open_dental_record
    from apps.medical.encounter_services import open_primary_encounter
    from apps.medical.correction_access_services import request_correction_access, review_correction_access
    from apps.medical.models import TreatmentParticipation
    appointment = Appointment.objects.get(pk=int(sys.argv[2]), business__slug="medical-role")
    patient = PatientProfile.objects.get(business=appointment.business, client=appointment.client)
    actor = appointment.resource.linked_user
    record, _ = open_dental_record(actor=actor, business_id=patient.business_id, patient_id=patient.pk,
        appointment_id=appointment.pk, expected_patient_revision=patient.revision,
        number=f"FILES-ACCESS-{patient.pk}", idempotency_key=f"files-access-record-{patient.pk}")
    version, _ = open_primary_encounter(actor=actor, business_id=patient.business_id, patient_id=patient.pk,
        record_id=record.pk, appointment_id=appointment.pk, expected_patient_revision=patient.revision,
        expected_appointment_updated_at=appointment.updated_at, idempotency_key=f"files-access-encounter-{patient.pk}")
    now = timezone.now()
    participation = TreatmentParticipation.objects.create(patient=patient, member=version.encounter.primary_clinician,
        branch=appointment.branch, proposed_by=head, state="active", proposed_at=now, accepted_at=now)
    correction, _ = request_correction_access(actor=actor, business_id=patient.business_id,
        encounter_id=version.encounter_id, expected_patient_revision=patient.revision,
        expected_target_revision=version.encounter.revision, reason="Synthetic file correction",
        idempotency_key=f"files-access-request-{patient.pk}")
    review_correction_access(actor=head, business_id=patient.business_id, request_id=correction.pk,
        expected_revision=1, decision="approve", reason="Synthetic approval", idempotency_key=f"files-access-review-{patient.pk}")
    Appointment.objects.filter(pk=appointment.pk).update(status="completed")
    print(json.dumps({"client_id": patient.client_id, "patient_id": patient.pk,
        "participation_id": participation.pk, "correction_id": correction.pk, "encounter_id": version.encounter_id}))
    sys.exit(0)
if files_fixture and len(sys.argv) > 1 and sys.argv[1] == "files-end-participation":
    from apps.medical.models import TreatmentParticipation
    TreatmentParticipation.objects.filter(pk=int(sys.argv[2]), patient__business__slug="medical-role").update(
        state="ended", closed_at=timezone.now(), closed_by=head)
    sys.exit(0)
if len(sys.argv) > 1 and (files_fixture and sys.argv[1] in ("files-scan", "document-artifacts-scan")
        or signing_fixture and sys.argv[1] == "document-artifacts-scan"):
    from unittest.mock import patch
    from apps.core.file_scanning import scan_attachment
    from apps.core.models import FileAttachment
    from apps.core.tests_file_scanning import clean_result
    entity_type = "medical_document_artifact" if sys.argv[1] == "document-artifacts-scan" else "medical_attachment"
    attachments = FileAttachment.objects.filter(business__slug="medical-role", entity_type=entity_type)
    if entity_type == "medical_document_artifact":
        assert len(sys.argv) == 3, "Document scanning requires this scenario's appointment ID"
        appointment = Appointment.objects.get(pk=int(sys.argv[2]))
        attachments = FileAttachment.objects.filter(business=appointment.business, entity_type=entity_type,
            medical_document_artifact__version__document__encounter__appointment=appointment)
        assert attachments.exists(), "Prepare this scenario's PDF before scanning"
    for attachment in attachments:
        with patch("apps.core.file_scanning.scan_stream", side_effect=clean_result):
            scan_attachment(attachment.pk, attachment.business_id)
    sys.exit(0)
if len(sys.argv) > 1 and sys.argv[1] in ("revoke", "restore"):
    from apps.medical.models import MedicalRoleAssignment
    assignments = MedicalRoleAssignment.objects.filter(member__business__slug="medical-role")
    if len(sys.argv) > 2:
        appointment = Appointment.objects.select_related("resource").get(pk=int(sys.argv[2]), business__slug="medical-role")
        assignments = assignments.filter(member__user_id=appointment.resource.linked_user_id)
    assignments.update(revoked_at=timezone.now() if sys.argv[1] == "revoke" else None)
    import_employee_fixtures()
    sys.exit(0)
if files_fixture:
    from medical_assistance_fixture import install_synthetic_assistance
    install_synthetic_assistance()
if template_docx_fixture:
    from unittest.mock import patch
    from apps.core.tests_file_scanning import clean_result
    head_role = MedicalRoleAssignment.objects.get(member__user__email="medical-template-head@example.test").business_role
    RolePermission.objects.get_or_create(business_role=head_role, resource="medical_documents",
        action="export", defaults={"scope": "business", "is_allowed": True})
    import_employee_fixtures()
    with patch("apps.medical.template_docx.scan_stream", side_effect=clean_result):
        call_command("runserver", f"127.0.0.1:{os.environ['E2E_DJANGO_PORT']}", use_reloader=False,
                     use_threading=templates_fixture)
else:
    call_command("runserver", f"127.0.0.1:{os.environ['E2E_DJANGO_PORT']}", use_reloader=False,
                 use_threading=templates_fixture)
