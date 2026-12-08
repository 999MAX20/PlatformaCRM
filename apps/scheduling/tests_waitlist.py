from datetime import datetime, time, timedelta
from zoneinfo import ZoneInfo

from django.test import TestCase, override_settings
from django.utils import timezone
from rest_framework.test import APIClient

from apps.accounts.models import User
from apps.activities.models import ActivityEvent
from apps.activities.taxonomy import ActivityEvents
from apps.branches.models import Branch, BranchAccess, BranchService, ScheduleDay, SpecialistBranch
from apps.businesses.models import BusinessMember, BusinessRole
from apps.businesses.profiles import create_profiled_business
from apps.clients.models import Client
from apps.core.models import AuditLog
from apps.services.models import Service

from .models import Appointment, AppointmentResource, Resource, WaitlistEntry, WaitlistOffer


ROOT = "/api/appointment-waitlist/"
ZONE = ZoneInfo("Asia/Qyzylorda")


def seed_waitlist_clinic(suffix, password=None):
    owner = User.objects.create_user(username=f"owner-{suffix}", email=f"owner-{suffix}@example.test", password=password)
    business = create_profiled_business(owner=owner, business_type="dentistry", timezone=str(ZONE),
                                        name=f"Учебная клиника {suffix}", slug=f"wl-{suffix}")
    day = timezone.localdate(timezone.now(), ZONE) + timedelta(days=2)
    service = Service.objects.create(business=business, name="Осмотр", duration_minutes=30, price_from=2000)
    starts = datetime.combine(day, time(15), tzinfo=ZONE)
    ends = starts + timedelta(minutes=30)
    scopes = {}
    for key, label in (("north", "Север"), ("south", "Юг")):
        branch = Branch.objects.create(business=business, name=label)
        reception = User.objects.create_user(username=f"{key}-{suffix}", email=f"{key}-{suffix}@example.test",
                                              password=password, role=User.Roles.BUSINESS_OPERATOR)
        role = BusinessRole.objects.create(business=business, name=f"Ресепшен · {label}")
        member = BusinessMember.objects.create(business=business, user=reception, role="operator", business_role=role, crm_access={
            "dashboard": {"view": "business"}, "clients": {"view": "business"},
            "appointments": dict.fromkeys(("view", "create", "cancel", "update", "reschedule"), "business"),
        })
        BranchAccess.objects.create(member=member).branches.add(branch)
        room = Resource.objects.create(business=business, branch=branch, name=f"Кабинет · {label}", resource_type="room")
        doctor = Resource.objects.create(business=business, name=f"Врач · {label}", resource_type="staff")
        SpecialistBranch.objects.create(business=business, branch=branch, resource=doctor).services.add(service)
        BranchService.objects.create(business=business, branch=branch, service=service, duration_minutes=30, price_from=2000)
        ScheduleDay.objects.create(business=business, branch=branch, date=day, intervals=[{"start": "09:00", "end": "18:00"}])
        ScheduleDay.objects.create(business=business, branch=branch, resource=doctor, date=day,
                                   intervals=[{"start": "09:00", "end": "18:00", "room": room.pk}])
        cancelled_patient = Client.objects.create(business=business, full_name=f"Исходный пациент · {label}")
        patient = Client.objects.create(business=business, full_name=f"Учебный пациент · {label}")
        wrong_time = Client.objects.create(business=business, full_name=f"Только утром · {label}")
        slot = Appointment.objects.create(business=business, branch=branch, client=cancelled_patient, service=service,
            resource=doctor, branch_name=label, start_at=starts, end_at=ends, status=Appointment.Statuses.CREATED,
            booked_duration_minutes=30, booked_price=2000, responsible_user=reception)
        AppointmentResource.objects.create(appointment=slot, resource=room, resource_name=room.name)
        scopes[key] = {"actor": reception, "branch": branch, "room": room, "doctor": doctor, "slot": slot,
                       "patient": patient, "wrong_time": wrong_time}
    return business, owner, scopes, day, service


def add_current_waitlist_visit(area, *, starts=None, duration=30):
    slot = area["slot"]
    starts = starts or slot.start_at + timedelta(hours=2)
    appointment = Appointment.objects.create(business=slot.business, branch=area["branch"], client=area["patient"],
        service=slot.service, resource=area["doctor"], branch_name=area["branch"].name, start_at=starts,
        end_at=starts + timedelta(minutes=duration), status=Appointment.Statuses.CONFIRMED,
        booked_duration_minutes=duration, booked_price=1500, responsible_user=area["actor"], notes="Исходная запись")
    AppointmentResource.objects.create(appointment=appointment, resource=area["room"], resource_name=area["room"].name)
    return appointment


@override_settings(DENTAL_MEDICAL_RELEASE_ENABLED=True, GOOGLE_CALENDAR_ENABLED=False)
class WaitlistTests(TestCase):
    @classmethod
    def setUpTestData(cls):
        cls.business, cls.owner, cls.scopes, cls.day, cls.service = seed_waitlist_clinic("tests")
        cls.foreign, _, cls.outside, _, _ = seed_waitlist_clinic("foreign")

    def setUp(self):
        self.api = APIClient()

    def write(self, route, *, expected=200, **fields):
        result = self.api.post(f"{ROOT}{route}", {"business_id": self.business.pk, **fields}, format="json")
        self.assertEqual(result.status_code, expected, getattr(result, "data", None))
        return result.data

    def add(self, area, *, wrong_time=False, **other):
        fields = {"branch": area["branch"].pk, "client": area["wrong_time" if wrong_time else "patient"].pk,
                  "service": self.service.pk, "from_date": self.day, "to_date": self.day,
                  "from_time": "09:00" if wrong_time else "14:00", "to_time": "11:00" if wrong_time else "17:00"}
        return self.write("", expected=201, **(fields | other))["id"]

    def openings(self):
        result = self.api.get(f"{ROOT}openings/", {"business_id": self.business.pk, "day": self.day})
        self.assertEqual(result.status_code, 200, result.data)
        return result.data["items"]

    def cancel(self, area):
        slot = area["slot"]
        response = self.api.post(f"/api/appointments/{slot.pk}/cancel/", {"reason": "Учебная отмена"}, format="json")
        self.assertEqual(response.status_code, 200, response.data)

    def test_two_branches_match_only_after_cancellation_and_book_only_after_exact_consent(self):
        entries = {}
        for key, area in self.scopes.items():
            self.api.force_authenticate(area["actor"])
            entries[key] = self.add(area)
            self.add(area, wrong_time=True)
            self.assertEqual(self.openings(), [])
            self.cancel(area)
            [opening] = self.openings()
            self.assertEqual(opening["id"], area["slot"].pk)
            self.assertEqual([item["id"] for item in opening["candidates"]], [entries[key]])
        self.api.force_authenticate(self.owner)
        self.assertEqual({row["id"] for row in self.openings()}, {area["slot"].pk for area in self.scopes.values()})
        for key, area in self.scopes.items():
            self.api.force_authenticate(area["actor"])
            other = self.scopes["south" if key == "north" else "north"]
            self.write("propose/", entry_id=entries[key], slot_id=other["slot"].pk, expected=404)
            offer = self.write("propose/", entry_id=entries[key], slot_id=area["slot"].pk)
            self.assertEqual(self.write("propose/", entry_id=entries[key], slot_id=area["slot"].pk)["id"], offer["id"])
            self.assertEqual(offer["state"], "offered")
            self.write(f"{offer['id']}/book/", expected=409)
            self.write(f"{offer['id']}/consent/", patient_agreed=False, channel="phone", expected=400)
            self.assertFalse(Appointment.objects.filter(client=area["patient"]).exists())
            self.write(f"{offer['id']}/consent/", patient_agreed=True, channel="phone")
            self.assertFalse(Appointment.objects.filter(client=area["patient"]).exists())
            booked = self.write(f"{offer['id']}/book/")["appointment_id"]
            self.assertEqual(self.write(f"{offer['id']}/book/")["appointment_id"], booked)
            appointment = Appointment.objects.get(pk=booked)
            self.assertEqual((appointment.client, appointment.branch, appointment.resource),
                             (area["patient"], area["branch"], area["doctor"]))
            self.assertEqual((appointment.start_at, appointment.end_at), (area["slot"].start_at, area["slot"].end_at))
            self.assertEqual(appointment.reserved_resources.get().resource_id, area["room"].pk)
            self.assertEqual(Appointment.objects.filter(client=area["patient"]).count(), 1)
            self.assertTrue(AuditLog.objects.filter(business=self.business, actor=area["actor"],
                                                   metadata__kind="waitlist_patient_consent_recorded").exists())

    def test_slot_taken_after_consent_returns_conflict_and_creates_nothing(self):
        area = self.scopes["south"]
        self.api.force_authenticate(area["actor"])
        entry = self.add(area)
        self.cancel(area)
        slot = area["slot"]
        offer = self.write("propose/", entry_id=entry, slot_id=slot.pk)
        self.write(f"{offer['id']}/consent/", patient_agreed=True, channel="message")
        busy = self.api.post("/api/appointments/create-record/", {"business": self.business.pk, "branch": area["branch"].pk,
            "client": area["wrong_time"].pk, "service": self.service.pk, "resource": area["doctor"].pk,
            "start_at": slot.start_at.isoformat(), "calendar_booking": {"room": area["room"].pk, "end_at": slot.end_at.isoformat()}},
            format="json", HTTP_IDEMPOTENCY_KEY="occupy-after-consent")
        self.assertEqual(busy.status_code, 201, busy.data)
        self.write(f"{offer['id']}/book/", expected=409)
        self.assertFalse(Appointment.objects.filter(client=area["patient"]).exists())
        self.assertIsNone(WaitlistEntry.objects.get(pk=entry).closed_at)
        self.assertEqual(WaitlistOffer.objects.get(pk=offer["id"]).state, "accepted")
        self.assertFalse(self.openings()[0]["available"])
        self.write(f"{offer['id']}/close-offer/", expected=204)
        self.assertEqual(self.openings(), [])

    def test_other_tenant_branch_and_revoked_create_denied(self):
        area = self.scopes["north"]
        self.api.force_authenticate(area["actor"])
        entry = self.add(area)
        self.cancel(area)
        self.write("propose/", entry_id=entry, slot_id=self.outside["north"]["slot"].pk, expected=404)
        self.write("", expected=404, branch=self.scopes["south"]["branch"].pk, client=area["patient"].pk,
                   service=self.service.pk, from_date=self.day, to_date=self.day)
        offer = self.write("propose/", entry_id=entry, slot_id=area["slot"].pk)
        self.api.force_authenticate(self.scopes["south"]["actor"])
        self.write(f"{offer['id']}/consent/", patient_agreed=True, channel="phone", expected=404)
        self.assertEqual(self.api.get(ROOT, {"business_id": self.foreign.pk}).status_code, 403)
        self.api.force_authenticate(area["actor"])
        member = BusinessMember.objects.get(business=self.business, user=area["actor"])
        del member.crm_access["appointments"]["create"]
        member.save(update_fields=["crm_access"])
        self.write(f"{offer['id']}/consent/", patient_agreed=True, channel="phone", expected=403)

    def propose_move(self, area, entry, *, slot=None):
        slot = slot or area["slot"]
        opening = next(row for row in self.openings() if row["id"] == slot.pk)
        candidate = next(row for row in opening["candidates"] if row["id"] == entry)
        source = candidate["source"]
        self.assertIsNotNone(source)
        return self.write("propose/", entry_id=entry, slot_id=slot.pk, source_appointment_id=source["id"],
                          source_updated_at=source["updated_at"])

    def test_earlier_window_moves_same_visit_after_consent_on_both_branches(self):
        for key, area in self.scopes.items():
            with self.subTest(branch=key):
                original = add_current_waitlist_visit(area, duration=15 if key == "south" else 30)
                self.api.force_authenticate(area["actor"])
                entry = self.add(area)
                self.assertEqual(self.openings(), [])
                self.cancel(area)
                offer = self.propose_move(area, entry)
                self.assertEqual(offer["source"]["id"], original.pk)
                self.write(f"{offer['id']}/book/", expected=409)
                self.write(f"{offer['id']}/consent/", patient_agreed=False, channel="phone", expected=400)
                self.write(f"{offer['id']}/consent/", patient_agreed=True, channel="phone")
                slot = area["slot"]
                self.assertEqual(Appointment.objects.get(pk=original.pk).start_at, original.start_at)
                self.assertEqual(self.write(f"{offer['id']}/book/")["appointment_id"], original.pk)
                self.assertEqual(self.write(f"{offer['id']}/book/")["appointment_id"], original.pk)
                moved = Appointment.objects.get(pk=original.pk)
                self.assertEqual((moved.start_at, moved.end_at), (slot.start_at, slot.start_at + (original.end_at - original.start_at)))
                self.assertEqual((moved.booked_price, moved.booked_duration_minutes, moved.status, moved.notes,
                                  moved.responsible_user_id, moved.resource_id, moved.branch_id),
                    (original.booked_price, original.booked_duration_minutes, original.status, original.notes,
                     original.responsible_user_id, original.resource_id, original.branch_id))
                self.assertEqual(moved.reserved_resources.get().resource_id, area["room"].pk)
                self.assertEqual(Appointment.objects.filter(client=area["patient"]).count(), 1)
                self.assertEqual(ActivityEvent.objects.filter(business=self.business, client=area["patient"],
                    event_type=ActivityEvents.APPOINTMENT_RESCHEDULED).count(), 1)
                self.assertEqual(AuditLog.objects.filter(business=self.business, actor=area["actor"],
                    metadata__kind="waitlist_offer_moved", metadata__source_appointment_id=original.pk).count(), 1)
                [row] = self.api.get(ROOT, {"business_id": self.business.pk}).data["items"]
                self.assertEqual((row["state"], row["appointment_id"]), ("moved", original.pk))

    def test_move_keeps_current_visit_when_window_taken_or_source_changed(self):
        for key, area in self.scopes.items():
            with self.subTest(branch=key):
                original = add_current_waitlist_visit(area)
                self.api.force_authenticate(area["actor"])
                entry = self.add(area)
                self.cancel(area)
                offer = self.propose_move(area, entry)
                self.write(f"{offer['id']}/consent/", patient_agreed=True, channel="phone")
                slot = area["slot"]
                if key == "north":
                    occupied = self.api.post("/api/appointments/create-record/", {"business": self.business.pk,
                        "branch": area["branch"].pk, "client": area["wrong_time"].pk, "service": self.service.pk,
                        "resource": area["doctor"].pk, "start_at": slot.start_at.isoformat(),
                        "calendar_booking": {"room": area["room"].pk, "end_at": slot.end_at.isoformat()}},
                        format="json", HTTP_IDEMPOTENCY_KEY="take-waitlist-move-slot")
                    self.assertEqual(occupied.status_code, 201, occupied.data)
                    expected_start = original.start_at
                else:
                    expected_start = original.start_at - timedelta(hours=1)
                    changed = self.api.post(f"/api/appointments/{original.pk}/reschedule/",
                        {"start_at": expected_start.isoformat()}, format="json")
                    self.assertEqual(changed.status_code, 200, changed.data)
                self.write(f"{offer['id']}/book/", expected=409)
                self.assertEqual(Appointment.objects.get(pk=original.pk).start_at, expected_start)
                self.assertEqual(Appointment.objects.filter(client=area["patient"]).count(), 1)
                self.assertIsNone(WaitlistEntry.objects.get(pk=entry).closed_at)
                self.assertFalse(self.openings()[0]["available"])

    def test_move_cannot_be_replaced_by_create_or_selected_with_stale_or_foreign_source(self):
        area = self.scopes["north"]
        self.api.force_authenticate(area["actor"])
        original = add_current_waitlist_visit(area)
        entry = self.add(area)
        self.cancel(area)
        args = {"entry_id": entry, "slot_id": area["slot"].pk}
        self.write("propose/", **args, expected=409)
        self.write("propose/", **args, source_appointment_id=original.pk, expected=400)
        self.write("propose/", **args, source_appointment_id=self.outside["north"]["slot"].pk,
            source_updated_at=original.updated_at.isoformat(), expected=409)
        self.write("propose/", **args, source_appointment_id=original.pk,
            source_updated_at=(original.updated_at - timedelta(seconds=1)).isoformat(), expected=409)
        offer = self.propose_move(area, entry)
        self.write(f"{offer['id']}/consent/", patient_agreed=True, channel="phone")
        self.api.force_authenticate(self.scopes["south"]["actor"])
        self.write(f"{offer['id']}/book/", expected=404)
        self.api.force_authenticate(area["actor"])
        member = BusinessMember.objects.get(business=self.business, user=area["actor"])
        del member.crm_access["appointments"]["reschedule"]
        member.save(update_fields=["crm_access"])
        self.write(f"{offer['id']}/book/", expected=403)
        self.assertEqual(Appointment.objects.get(pk=original.pk).start_at, original.start_at)

    def test_candidates_omit_non_earlier_ambiguous_and_oversize_visits(self):
        area = self.scopes["north"]
        self.api.force_authenticate(area["actor"])
        original = add_current_waitlist_visit(area, duration=45)
        self.add(area)
        self.cancel(area)
        self.assertEqual(self.openings(), [])
        start = area["slot"].start_at - timedelta(hours=1)
        Appointment.objects.filter(pk=original.pk).update(start_at=start, end_at=start + timedelta(minutes=15), booked_duration_minutes=15)
        self.assertEqual(self.openings(), [])
        Appointment.objects.filter(pk=original.pk).update(start_at=original.start_at, end_at=original.start_at + timedelta(minutes=15))
        add_current_waitlist_visit(area, starts=original.start_at - timedelta(hours=1))
        self.assertEqual(self.openings(), [])

    def test_same_visit_can_move_again_through_a_new_entry(self):
        area = self.scopes["north"]
        self.api.force_authenticate(area["actor"])
        original = add_current_waitlist_visit(area)
        entry = self.add(area)
        self.cancel(area)
        offer = self.propose_move(area, entry)
        self.write(f"{offer['id']}/consent/", patient_agreed=True, channel="phone")
        self.assertEqual(self.write(f"{offer['id']}/book/")["appointment_id"], original.pk)
        slot = area["slot"]
        earlier = Appointment.objects.create(business=self.business, client=slot.client, service=slot.service,
            branch=slot.branch, resource=slot.resource, start_at=slot.start_at - timedelta(minutes=30),
            end_at=slot.start_at, status=Appointment.Statuses.CANCELLED)
        AppointmentResource.objects.create(appointment=earlier, resource=area["room"], resource_name=area["room"].name)
        second = self.propose_move(area, self.add(area), slot=earlier)
        self.write(f"{second['id']}/consent/", patient_agreed=True, channel="phone")
        self.assertEqual(self.write(f"{second['id']}/book/")["appointment_id"], original.pk)
        self.assertEqual(Appointment.objects.get(pk=original.pk).start_at, earlier.start_at)
        self.assertEqual(WaitlistEntry.objects.filter(appointment=original).count(), 2)
