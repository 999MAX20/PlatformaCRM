from datetime import datetime
from zoneinfo import ZoneInfo

from django.test import TestCase
from rest_framework.test import APIClient

from apps.accounts.models import User
from apps.businesses.models import Business, BusinessMember
from apps.clients.models import Client
from apps.core.models import AuditLog
from apps.scheduling.models import Appointment, Resource
from apps.services.models import Service
from .models import Branch, BranchAccess, BranchService, ScheduleDay, SpecialistBranch


class FormyScheduleGuidanceTests(TestCase):
    def setUp(self):
        self.owner = User.objects.create_user(username="hours-owner", email="hours-owner@example.invalid")
        self.business = Business.objects.create(owner=self.owner, name="Schedule guidance", slug="schedule-guidance", timezone="Asia/Qyzylorda")
        self.branch = Branch.objects.create(business=self.business, name="Центральный филиал")
        self.staff = Resource.objects.create(business=self.business, name="Мария Сергеева", resource_type="staff")
        self.service = Service.objects.create(business=self.business, name="Консультация", duration_minutes=30)
        BranchService.objects.create(business=self.business, branch=self.branch, service=self.service, duration_minutes=30)
        assignment = SpecialistBranch.objects.create(business=self.business, branch=self.branch, resource=self.staff)
        assignment.services.add(self.service)
        self.opening = ScheduleDay.objects.create(business=self.business, branch=self.branch, weekday=0,
            intervals=[{"start": "09:00", "end": "19:00"}])
        self.client_record = Client.objects.create(business=self.business, full_name="Тестовый клиент")
        self.api = APIClient()
        self.api.force_authenticate(self.owner)
        self.url = f"/api/branches/{self.branch.pk}/schedule/"
        self.payload = {"resource": self.staff.pk, "date": "2030-01-07", "intervals": [{"start": "08:00", "end": "20:00"}]}

    def slots(self):
        response = self.api.get("/api/appointments/available-slots/", {"business_id": self.business.pk,
            "branch_id": self.branch.pk, "service_id": self.service.pk, "resource_id": self.staff.pk, "date": "2030-01-07"})
        self.assertEqual(response.status_code, 200, response.data)
        return response.data

    def test_warning_does_not_block_save_but_slots_and_booking_stay_inside_opening(self):
        response = self.api.post(self.url, self.payload, format="json")
        self.assertEqual(response.status_code, 200, response.data)
        self.assertEqual(ScheduleDay.objects.get(branch=self.branch, resource=self.staff).intervals, self.payload["intervals"])
        self.opening.refresh_from_db()
        self.assertEqual(self.opening.intervals, [{"start": "09:00", "end": "19:00"}])
        slots = self.slots()
        self.assertTrue(slots)
        for slot in slots:
            start = datetime.fromisoformat(slot["start_at"]).astimezone(ZoneInfo(self.business.timezone))
            end = datetime.fromisoformat(slot["end_at"]).astimezone(ZoneInfo(self.business.timezone))
            self.assertGreaterEqual(start.hour, 9)
            self.assertLessEqual(end.hour * 60 + end.minute, 19 * 60)
        for hour in (8, 19):
            result = self.api.post("/api/appointments/", {"business": self.business.pk, "branch": self.branch.pk,
                "resource": self.staff.pk, "service": self.service.pk, "client": self.client_record.pk,
                "start_at": f"2030-01-07T{hour:02}:00:00+05:00"}, format="json")
            self.assertEqual(result.status_code, 409, result.data)
        self.assertFalse(Appointment.objects.exists())

    def test_closed_date_override_has_no_slots_and_does_not_erase_shift(self):
        ScheduleDay.objects.create(business=self.business, branch=self.branch, date="2030-01-07", intervals=[])
        self.assertEqual(self.api.post(self.url, self.payload, format="json").status_code, 200)
        self.assertEqual(self.slots(), [])
        self.assertEqual(ScheduleDay.objects.get(branch=self.branch, resource=self.staff).intervals, self.payload["intervals"])

    def test_read_only_and_foreign_actor_cannot_change_hours(self):
        viewer = User.objects.create_user(username="hours-viewer", email="hours-viewer@example.invalid")
        member = BusinessMember.objects.create(business=self.business, user=viewer, role="specialist")
        BranchAccess.objects.create(member=member, all_branches=True)
        foreign = User.objects.create_user(username="hours-foreign")
        before = AuditLog.objects.count()
        for actor in (viewer, foreign):
            self.api.force_authenticate(actor)
            response = self.api.post(self.url, self.payload, format="json")
            self.assertIn(response.status_code, (403, 404), response.data)
        self.assertFalse(ScheduleDay.objects.filter(resource=self.staff).exists())
        self.assertEqual(AuditLog.objects.count(), before)
