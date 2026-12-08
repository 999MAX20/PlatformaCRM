"""Synthetic fixtures for the isolated Management browser gate."""
import json
import os
from pathlib import Path
import sys
from datetime import timedelta

ROOT = Path(__file__).resolve().parents[1]
sys.path.insert(0, str(ROOT))
from scripts.browser_test_runtime import configure_browser_runtime


def prepare():
    fixture_path = Path(os.environ["MANAGEMENT_FIXTURE"])
    configure_browser_runtime()
    import django
    django.setup()
    from apps.accounts.models import User, UserPreference
    from apps.businesses.models import Business, BusinessCapability, BusinessMember
    from apps.businesses.access import ensure_owner_memberships_for_user
    from apps.branches.models import Branch, BranchAccess, BranchService, ScheduleDay, SpecialistBranch
    from apps.branches.single_location import ensure_initial_location
    from apps.integrations.models import BusinessConnector, ConnectorSyncRun
    from apps.integrations.moysklad.base import build_moysklad_product_events, build_moysklad_stock_events
    from apps.integrations.moysklad.pull import configuration_version, finish_run
    from apps.clients.models import Client
    from apps.scheduling.models import Appointment, Resource
    from apps.services.models import Service
    from django.utils import timezone
    result = {}
    for label in ("desktop", "mobile", "kk", "en", "recovery"):
        email = f"management-{label}@example.test"
        user = User.objects.create_user(username=f"management-{label}", email=email,
            password=os.environ["E2E_PASSWORD"], role="business_owner")
        UserPreference.objects.update_or_create(user=user, defaults={"language": label if label in {"kk", "en"} else "ru"})
        business = Business.objects.create(owner=user, name=f"Management {label}", slug=f"management-{label}",
            timezone="Asia/Almaty", address="Example street 12", phone="+77000000000")
        ensure_owner_memberships_for_user(user)
        branch = ensure_initial_location(business)
        staff = Resource.objects.create(business=business, name="Anna", resource_type="staff")
        room = Resource.objects.create(business=business, branch=branch, name="Main room", resource_type="room")
        service = Service.objects.create(business=business, name="Consultation", duration_minutes=30, price_from=12000)
        BranchService.objects.create(business=business, branch=branch, service=service, duration_minutes=30, price_from=12000)
        assignment = SpecialistBranch.objects.create(business=business, branch=branch, resource=staff)
        assignment.services.add(service)
        for resource in (None, staff):
            for weekday in range(7):
                ScheduleDay.objects.update_or_create(branch=branch, resource=resource, weekday=weekday, date=None,
                    defaults={"business": business, "intervals": [{"start": "09:00", "end": "18:00"}]})
        manager_email = f"management-manager-{label}@example.test"
        manager = User.objects.create_user(username=f"management-manager-{label}", email=manager_email, password=os.environ["E2E_PASSWORD"])
        membership = BusinessMember.objects.create(business=business, user=manager, role="manager")
        BranchAccess.objects.update_or_create(member=membership, defaults={"all_branches": True})
        if label in ("desktop", "mobile"):
            connector = BusinessConnector.objects.create(
                business=business, provider="moysklad", name="MoySklad", config_json={"entities": ["products", "stock"]},
            )
            started = timezone.now()
            pull = ConnectorSyncRun.objects.create(
                business=business, connector=connector, mode="pull", status="running", started_at=started,
            )
            products = build_moysklad_product_events({"rows": [
                {"id": "paper", "name": "Pilot paper", "article": "PAPER-A4"},
                {"id": "pen", "name": "Pilot pen", "article": "PEN-01"},
            ]})
            stock = build_moysklad_stock_events({"rows": [{"id": "paper", "stock": 3, "reserve": 3, "quantity": 0}]})
            finish_run(pull.pk, connector.pk, started, configuration_version(connector), events=[*products, *stock],
                       account_id="07811850-eb0d-4482-acf2-79d438163b2b")
        result[label] = {"email": email, "business": business.pk, "branch": branch.pk,
            "staff": staff.pk, "room": room.pk, "service": service.pk, "manager_email": manager_email}
        if label == "desktop":
            patient = Client.objects.create(business=business, full_name="Stock acceptance patient")
            now = timezone.now()
            appointment = Appointment.objects.create(business=business, client=patient, branch=branch, service=service,
                resource=staff, start_at=now - timedelta(hours=1), end_at=now - timedelta(minutes=30), status="completed")
            result[label]["stock_appointment"] = appointment.pk
    owner = User.objects.create_user(username="management-dental", email="management-dental@example.test",
        password=os.environ["E2E_PASSWORD"], role="business_owner")
    business = Business.objects.create(owner=owner, name="Management dental", slug="management-dental",
        business_type="dentistry", profile_key="dentistry", profile_version=2, profile_assigned_at=timezone.now(),
        timezone="Asia/Almaty")
    ensure_owner_memberships_for_user(owner)
    BusinessCapability.objects.update_or_create(business=business, module_key="appointments", defaults={"is_enabled": True})
    branch = Branch.objects.create(business=business, name="Дневной филиал")
    Branch.objects.create(business=business, name="Вечерний филиал")
    room = Resource.objects.create(business=business, branch=branch, name="Кабинет 1", resource_type="room")
    Resource.objects.create(business=business, branch=branch, name="Кабинет восстановительной стоматологии и ортодонтии", resource_type="room")
    staff = Resource.objects.create(business=business, name="Анна Соколова", resource_type="staff")
    assignment = SpecialistBranch.objects.create(business=business, branch=branch, resource=staff)
    services = Service.objects.bulk_create([
        Service(business=business, name=f"Клиническая услуга {number:03}", duration_minutes=30, price_from=2000)
        for number in range(1, 101)
    ])
    BranchService.objects.bulk_create([
        BranchService(business=business, branch=branch, service=service, duration_minutes=30, price_from=2000)
        for service in services
    ])
    assignment.services.add(services[0])
    for target, intervals in (
        (None, [{"start": "08:00", "end": "20:00"}]),
        (staff, [{"start": "09:00", "end": "12:00", "room": room.pk}, {"start": "13:00", "end": "17:00", "room": room.pk}]),
    ):
        ScheduleDay.objects.create(business=business, branch=branch, resource=target, date=None, weekday=0, intervals=intervals)
    result["dental"] = {"email": owner.email, "business": business.pk, "branch": branch.pk, "staff": staff.pk,
        "room": room.pk, "service": services[0].pk}
    fixture_path.write_text(json.dumps(result, indent=2), encoding="utf-8")


if __name__ == "__main__":
    prepare()
