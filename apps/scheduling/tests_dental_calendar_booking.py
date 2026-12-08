import json
from datetime import timedelta

from django.test import TestCase
from django.utils import timezone
from django.utils.dateparse import parse_datetime
from rest_framework.test import APIClient

from apps.accounts.models import User
from apps.activities.models import Tag, TaggedObject
from apps.branches.models import Branch, BranchAccess, BranchService, ScheduleDay, SpecialistBranch
from apps.businesses.access import ensure_default_roles
from apps.businesses.models import Business, BusinessMember, BusinessRole
from apps.clients.models import Client
from apps.medical.identity_crypto import encrypt_medical_value
from apps.medical.models import AppointmentAssistant, MedicalRoleAssignment, PatientProfile
from apps.medical.tests_patient_services import key
from apps.services.models import Service

from .models import Appointment, Resource


class DentalCalendarBookingTests(TestCase):
    @classmethod
    def setUpTestData(cls):
        cls.owner = User.objects.create_user(username="calendar-owner", email="calendar-owner@example.test",
            role="business_owner")
        cls.business = Business.objects.create(owner=cls.owner, name="Clinic", slug="calendar-clinic",
            business_type="dentistry", timezone="UTC")
        ensure_default_roles(cls.business)
        BusinessMember.objects.create(business=cls.business, user=cls.owner, role="owner",
            business_role=BusinessRole.objects.get(business=cls.business, preset_key="owner"))
        cls.branch = Branch.objects.create(business=cls.business, name="Clinic")
        cls.patient = Client.objects.create(business=cls.business, full_name="Calendar Patient")
        cls.doctor = Resource.objects.create(business=cls.business, name="Doctor")
        cls.room = Resource.objects.create(business=cls.business, branch=cls.branch, name="Room", resource_type="room")
        cls.service = Service.objects.create(business=cls.business, name="Consultation", duration_minutes=30, price_from=100)
        BranchService.objects.create(business=cls.business, branch=cls.branch, service=cls.service,
            duration_minutes=30, price_from=100)
        link = SpecialistBranch.objects.create(business=cls.business, branch=cls.branch, resource=cls.doctor)
        link.services.add(cls.service)

    def setUp(self):
        self.api = APIClient()
        self.api.force_authenticate(self.owner)
        self.start = (timezone.now() + timedelta(days=2)).replace(hour=10, minute=0, second=0, microsecond=0)
        ScheduleDay.objects.create(business=self.business, branch=self.branch, date=self.start.date(),
            intervals=[{"start": "09:00", "end": "18:00"}])
        self.shift = ScheduleDay.objects.create(business=self.business, branch=self.branch, resource=self.doctor,
            date=self.start.date(), intervals=[{"start": "09:00", "end": "11:00", "room": self.room.pk}])

    def book(self, minutes=60, offset=0, room=None, key="calendar-hour", **overrides):
        start = self.start + timedelta(minutes=offset)
        return self.api.post("/api/appointments/create-record/", {
            "business": self.business.pk, "client": self.patient.pk, "service": self.service.pk,
            "resource": self.doctor.pk, "branch": self.branch.pk, "start_at": start.isoformat(),
            "expected_duration_minutes": 30, "calendar_booking": {
                "room": room or self.room.pk, "end_at": (start + timedelta(minutes=minutes)).isoformat(),
            },
            **overrides,
        }, format="json", HTTP_IDEMPOTENCY_KEY=key)

    def add_second_assignment(self):
        doctor = Resource.objects.create(business=self.business, name="Second Doctor")
        room = Resource.objects.create(business=self.business, branch=self.branch, name="Second Room", resource_type="room")
        SpecialistBranch.objects.create(business=self.business, branch=self.branch, resource=doctor).services.add(self.service)
        ScheduleDay.objects.create(business=self.business, branch=self.branch, resource=doctor, date=self.start.date(),
            intervals=[{"start": "09:00", "end": "11:00", "room": room.pk}])
        return doctor, room

    def contact_payload(self):
        return {"phones": [{"role": "mother", "phone": "+77000000012"}, {"role": "other", "phone": "+77000000013"}],
                "preferred_phone": "77000000012", "expected_updated_at": self.patient.updated_at.isoformat()}

    def reminder_payload(self):
        return {"phone": "77000000012", "channel": "sms", "template": "confirmation",
                "send_at": (self.start - timedelta(hours=1)).isoformat()}

    def test_window_requires_patient_identity_before_writing_appointment(self):
        denied = self.book(require_patient_identity=True)
        self.assertEqual(denied.status_code, 400, denied.data)
        self.assertIn("patient_identity", denied.data["errors"])
        self.assertFalse(Appointment.objects.exists())
        PatientProfile.objects.create(business=self.business, client=self.patient, created_by=self.owner,
            iin_digest="a" * 64, iin_encrypted="synthetic")
        saved = self.book(require_patient_identity=True)
        self.assertEqual(saved.status_code, 201, saved.data)
        self.assertEqual(saved.data["client"], self.patient.pk)

    def test_adult_window_books_without_iin_and_retries_without_a_duplicate(self):
        saved = self.book(require_patient_identity=False)
        self.assertEqual(saved.status_code, 201, saved.data)
        again = self.book(require_patient_identity=False)
        self.assertEqual(again.data["id"], saved.data["id"])
        self.assertEqual(Appointment.objects.filter(client=self.patient).count(), 1)
        self.assertFalse(PatientProfile.objects.filter(client=self.patient).exists())

    def test_known_minor_still_needs_iin_when_opened_as_existing_patient(self):
        with self.settings(MEDICAL_DATA_KEYS={"test": key(7)}, MEDICAL_DATA_ACTIVE_KEY_ID="test"):
            PatientProfile.objects.create(business=self.business, client=self.patient, created_by=self.owner,
                demographics_encrypted=encrypt_medical_value(json.dumps({"date_of_birth": "2020-01-01"}), purpose="demographics",
                    business_id=self.business.pk, subject_id=self.patient.pk))
            denied = self.book(require_patient_identity=False)
        self.assertEqual(denied.status_code, 400, denied.data)
        self.assertIn("patient_identity", denied.data["errors"])
        self.assertFalse(Appointment.objects.filter(client=self.patient).exists())

    def test_reason_books_the_room_without_a_service_or_price(self):
        missing = self.book(service=None, key="needs-reason")
        self.assertEqual(missing.status_code, 400, missing.data)
        params = {"service": None, "booking_reason": "Подозрение на скол", "booking_source": "Рекомендация",
                  "booking_first_visit": True, "notes": "Уточнить время"}
        saved = self.book(minutes=30, **params)
        self.assertEqual(saved.status_code, 201, saved.data)
        visit = Appointment.objects.get(pk=saved.data["id"])
        self.assertIsNone(visit.service_id)
        self.assertIsNone(visit.booked_price)
        self.assertEqual(visit.notes, "Уточнить время")
        self.assertEqual(visit.booking_reason, params["booking_reason"])
        self.assertEqual(visit.booking_source, params["booking_source"])
        self.assertTrue(visit.booking_first_visit)
        self.assertEqual(visit.reserved_resources.get().resource_id, self.room.pk)
        self.assertEqual(self.book(minutes=30, **params).data["id"], visit.pk)
        self.assertEqual(self.book(minutes=30, key="overlap", **params).status_code, 409)
        reread = self.api.get(f"/api/appointments/{visit.pk}/")
        self.assertEqual(reread.data["booking_reason"], visit.booking_reason)
        edited = self.api.patch(f"/api/appointments/{visit.pk}/", {"booking_reason": "Скол зуба"}, format="json")
        self.assertEqual(edited.status_code, 200, edited.data)
        self.assertEqual(edited.data["booking_reason"], "Скол зуба")

    def test_service_free_picker_only_lists_slots_with_available_room(self):
        slots = self.api.get("/api/appointments/available-slots/", {"business_id": self.business.pk,
            "branch_id": self.branch.pk, "resource_id": self.doctor.pk, "date": self.start.date().isoformat()})
        self.assertEqual(slots.status_code, 200, slots.data)
        self.assertTrue(slots.data)
        self.assertTrue(all(row["room"] == self.room.pk for row in slots.data))

    def test_booking_profile_is_persisted_on_the_visit_and_patient(self):
        curator = self.business.members.get(user=self.owner)
        inviter = Client.objects.create(business=self.business, full_name="Recommending patient")
        profile = {"patient_status": "VIP", "referrer": "Community clinic", "curator": curator.pk,
                   "inviter": inviter.pk, "color": "blue"}
        saved = self.book(minutes=30, service=None, booking_reason="Pain", booking_profile=profile)
        self.assertEqual(saved.status_code, 201, saved.data)
        visit = Appointment.objects.get(pk=saved.data["id"])
        self.assertIsNone(visit.service_id)
        self.assertIsNone(visit.booked_price)
        self.assertEqual(visit.booking_inviter_id, inviter.pk)
        self.assertEqual(visit.booking_curator_id, curator.pk)
        self.assertEqual(self.book(minutes=30, service=None, booking_reason="Pain", booking_profile=profile).data["id"], visit.pk)
        self.assertEqual(Appointment.objects.count(), 1)
        url = f"/api/appointments/{visit.pk}/"
        self.assertEqual(self.api.get(url).data["booking_profile"]["inviter_name"], inviter.full_name)
        edited = self.api.patch(url, {"booking_profile": {"patient_status": "Regular", "color": "purple"}}, format="json")
        self.assertEqual(edited.status_code, 200, edited.data)
        self.assertEqual(edited.data["booking_profile"]["patient_status"], "Regular")
        self.patient.refresh_from_db()
        visit.refresh_from_db()
        self.assertEqual(self.patient.booking_status, "Regular")
        self.assertEqual((visit.booking_color, visit.booking_inviter_id, visit.booking_referrer),
                         ("purple", inviter.pk, profile["referrer"]))

    def test_booking_profile_denies_foreign_links_and_keeps_the_previous_status(self):
        outside = Business.objects.create(owner=self.owner, name="Other business", slug="outside-booking-profile")
        inviter = Client.objects.create(business=outside, full_name="Foreign patient")
        other_branch = Branch.objects.create(business=self.business, name="Other branch")
        curator = self.create_planned_assistant(other_branch)
        BranchAccess.objects.create(member=curator).branches.add(other_branch)
        for key, fields in [("foreign-inviter", {"inviter": inviter.pk}), ("self-inviter", {"inviter": self.patient.pk}),
                            ("outside-curator", {"curator": curator.pk})]:
            response = self.book(key=key, booking_profile={"patient_status": "Should not save", **fields})
            self.assertEqual(response.status_code, 400, response.data)
        self.assertFalse(Appointment.objects.exists())
        self.patient.refresh_from_db()
        self.assertEqual(self.patient.booking_status, "")

        saved = self.book(minutes=30, booking_profile={"patient_status": "VIP", "color": "blue"})
        self.assertEqual(saved.status_code, 201, saved.data)
        actor = User.objects.create_user(username="limited-profile", email="limited-profile@example.test")
        member = BusinessMember.objects.create(business=self.business, user=actor,
            crm_access={"appointments": {"view": "business", "update": "business"}, "clients": {"view": "business"}})
        BranchAccess.objects.create(member=member).branches.add(self.branch)
        self.api.force_authenticate(actor)
        response = self.api.patch(f"/api/appointments/{saved.data['id']}/",
            {"booking_profile": {"patient_status": "Regular", "color": "orange"}}, format="json")
        self.assertEqual(response.status_code, 403, response.data)
        self.assertEqual(Appointment.objects.get().booking_color, "blue")
        self.patient.refresh_from_db()
        self.assertEqual(self.patient.booking_status, "VIP")

    def test_catalog_is_tenant_scoped_and_reuses_duplicate_labels(self):
        url = "/api/appointments/dental-booking-catalog/"
        values = {"business": self.business.pk, "kind": "source", "label": "Пациент  порекомендовал"}
        first = self.api.post(url, values, format="json")
        again = self.api.post(url, values | {"label": "пациент порекомендовал"}, format="json")
        self.assertEqual(first.status_code, 200, first.data)
        self.assertEqual(first.data, again.data)
        result = self.api.get(url, {"business": self.business.pk})
        self.assertEqual(result.data, [first.data])
        outsider = User.objects.create_user(username="outside-catalog", email="outside-catalog@example.test")
        self.api.force_authenticate(outsider)
        self.assertEqual(self.api.get(url, {"business": self.business.pk}).status_code, 403)
        self.assertEqual(self.api.post(url, values, format="json").status_code, 403)

    def create_planned_assistant(self, branch):
        account = User.objects.create_user(username="calendar-assistant", email="assistant@example.test",
            full_name="Calendar Assistant")
        role = BusinessRole.objects.create(business=self.business, name="Assistant")
        member = BusinessMember.objects.create(business=self.business, user=account, role="employee", business_role=role)
        assignment = MedicalRoleAssignment.objects.create(member=member, kind="assistant", granted_by=self.owner, business_role=role)
        assignment.branches.add(branch)
        return member

    def test_planned_assistant_is_listed_saved_and_unavailable_for_overlapping_visit(self):
        member = self.create_planned_assistant(self.branch)
        catalog = self.api.get(f"/api/branches/{self.branch.pk}/catalog/")
        self.assertIn({"id": member.pk, "name": "Calendar Assistant"}, catalog.data["booking_assistants"])
        saved = self.book(booking_assistant=member.pk)
        self.assertEqual(saved.status_code, 201, saved.data)
        self.assertEqual(saved.data["booking_assistant"], member.pk)
        self.assertEqual(saved.data["booking_assistant_name"], "Calendar Assistant")
        self.assertFalse(AppointmentAssistant.objects.filter(appointment_id=saved.data["id"]).exists())
        doctor, room = self.add_second_assignment()
        clash = self.book(booking_assistant=member.pk, room=room.pk, key="assistant-conflict", resource=doctor.pk)
        self.assertEqual(clash.status_code, 409, clash.data)
        self.assertIn("booking_assistant", clash.data["errors"])

    def test_planned_assistant_from_another_branch_is_not_selectable(self):
        other = Branch.objects.create(business=self.business, name="Other branch")
        member = self.create_planned_assistant(other)
        catalog = self.api.get(f"/api/branches/{self.branch.pk}/catalog/")
        self.assertEqual(catalog.data["booking_assistants"], [])
        denied = self.book(booking_assistant=member.pk)
        self.assertEqual(denied.status_code, 400, denied.data)
        self.assertIn("booking_assistant", denied.data["errors"])
        self.assertFalse(Appointment.objects.exists())

    def test_booking_tags_are_added_once_and_reject_another_business(self):
        other = Business.objects.create(owner=self.owner, name="Other clinic", slug="other-calendar-clinic")
        foreign = Tag.objects.create(business=other, name="Foreign")
        local = Tag.objects.create(business=self.business, name="Local")
        denied = self.book(booking_tags=[local.pk, foreign.pk])
        self.assertEqual(denied.status_code, 400, denied.data)
        self.assertFalse(TaggedObject.objects.exists())
        saved = self.book(booking_tags=[local.pk, local.pk])
        self.assertEqual(saved.status_code, 201, saved.data)
        self.assertEqual(TaggedObject.objects.filter(business=self.business, tag=local, entity_type="client",
            entity_id=str(self.patient.pk)).count(), 1)

    def test_reopens_contacts_reminder_and_second_doctor_and_replays(self):
        doctor, room = self.add_second_assignment()
        payload = {"booking_contacts": self.contact_payload(), "booking_reminder": self.reminder_payload(),
                   "second_assignment": {"doctor": doctor.pk, "room": room.pk}}
        created = self.book(**payload)
        self.assertEqual(created.status_code, 201, created.data)
        visit_id = created.data["id"]
        self.assertEqual(self.book(**payload).data["id"], visit_id)
        opened = self.api.get(f"/api/appointments/{visit_id}/").data
        self.assertEqual(opened["booking_reminder"], self.reminder_payload())
        self.assertEqual(opened["second_resource_name"], doctor.name)
        self.assertEqual(opened["second_room_name"], room.name)
        self.assertEqual({item["resource"] for item in opened["reserved_resources"]}, {self.room.pk, room.pk})
        contact_data = self.api.get(f"/api/clients/{self.patient.pk}/").data["booking_contacts"]
        self.assertEqual(contact_data["phones"], self.contact_payload()["phones"])
        self.assertEqual(contact_data["preferred_phone"], "77000000012")

        conflict = self.book(room=room.pk, resource=doctor.pk, key="overlap-second")
        self.assertEqual(conflict.status_code, 409, conflict.data)
        moved = self.api.post(f"/api/appointments/{visit_id}/reschedule/",
            {"start_at": (self.start - timedelta(hours=1)).isoformat()}, format="json")
        self.assertEqual(moved.status_code, 200, moved.data)
        self.assertEqual({item["resource"] for item in moved.data["reserved_resources"]}, {self.room.pk, room.pk})
        self.assertEqual(parse_datetime(moved.data["booking_reminder"]["send_at"]), self.start - timedelta(hours=2))

    def test_rejects_foreign_second_resource_without_writing_contacts(self):
        _, room = self.add_second_assignment()
        foreign_business = Business.objects.create(owner=self.owner, name="Foreign", slug="calendar-foreign")
        foreign_doctor = Resource.objects.create(business=foreign_business, name="Foreign Doctor")
        response = self.book(booking_contacts=self.contact_payload(),
            second_assignment={"doctor": foreign_doctor.pk, "room": room.pk})
        self.assertEqual(response.status_code, 400, response.data)
        self.patient.refresh_from_db()
        self.assertFalse(self.patient.booking_contacts)
        self.assertFalse(Appointment.objects.exists())

    def test_invalid_reminder_rolls_back_contact_edits(self):
        response = self.book(booking_contacts=self.contact_payload(),
            booking_reminder={**self.reminder_payload(), "phone": "77000099999"})
        self.assertEqual(response.status_code, 400, response.data)
        self.patient.refresh_from_db()
        self.assertFalse(self.patient.booking_contacts)
        self.assertFalse(Appointment.objects.exists())

    def test_stale_contacts_cannot_overwrite_a_patient_change(self):
        contacts = self.contact_payload()
        self.patient.phone = "+77000000100"
        self.patient.save(update_fields=["phone", "updated_at"])
        response = self.book(booking_contacts=contacts)
        self.assertEqual(response.status_code, 409, response.data)
        self.patient.refresh_from_db()
        self.assertFalse(self.patient.booking_contacts)

    def test_booking_permission_does_not_grant_client_update(self):
        user = User.objects.create_user(username="booking-only", email="booking-only@example.test")
        member = BusinessMember.objects.create(business=self.business, user=user, role="operator",
            crm_access={"clients": {"view": "business"}, "appointments": {"view": "business", "create": "business"}})
        BranchAccess.objects.create(member=member, all_branches=True)
        self.api.force_authenticate(user)
        denied = self.book(booking_contacts=self.contact_payload())
        self.assertEqual(denied.status_code, 403, denied.data)
        self.assertFalse(Appointment.objects.exists())
        ordinary = self.book(key="booking-permitted")
        self.assertEqual(ordinary.status_code, 201, ordinary.data)

    def test_reserves_the_entire_selected_hour_and_replays(self):
        response = self.book()
        self.assertEqual(response.status_code, 201, response.data)
        visit = Appointment.objects.get(pk=response.data["id"])
        self.assertEqual(visit.end_at, self.start + timedelta(hours=1))
        self.assertEqual(visit.booked_duration_minutes, 60)
        self.assertEqual(visit.reserved_resources.get().resource_id, self.room.pk)
        self.assertEqual(self.book().data["id"], visit.pk)
        conflict = self.book(minutes=15, offset=45, key="overlap-last-quarter")
        self.assertEqual(conflict.status_code, 409, conflict.data)
        self.assertEqual(Appointment.objects.count(), 1)

    def test_rejects_shift_boundary_and_invalid_quarter(self):
        for expected, minutes, offset in [(409, 60, 15), (400, 20, 0)]:
            response = self.book(minutes=minutes, offset=offset, key=f"boundary-{offset}")
            self.assertEqual(response.status_code, expected, response.data)
        self.assertFalse(Appointment.objects.exists())

    def test_reschedule_preserves_actual_interval_and_requires_an_explicit_service_duration(self):
        created = self.book(minutes=45, offset=-60)
        self.assertEqual(created.status_code, 201, created.data)
        visit = Appointment.objects.get(pk=created.data["id"])
        short_slot = self.start + timedelta(minutes=30)
        params = {
            "business_id": self.business.pk, "branch_id": self.branch.pk, "service_id": self.service.pk,
            "resource_id": self.doctor.pk, "date": self.start.date().isoformat(), "exclude_appointment_id": visit.pk,
        }
        slots = self.api.get("/api/appointments/available-slots/", params)
        self.assertEqual(slots.status_code, 200, slots.data)
        available = {parse_datetime(slot["start_at"]): parse_datetime(slot["end_at"]) for slot in slots.data}
        self.assertEqual(available[self.start], self.start + timedelta(minutes=45))
        self.assertNotIn(short_slot, available)

        endpoint = f"/api/appointments/{visit.pk}/reschedule/"
        conflict = self.api.post(endpoint, {"start_at": short_slot.isoformat()}, format="json")
        self.assertEqual(conflict.status_code, 409, conflict.data)
        visit.refresh_from_db()
        self.assertEqual(visit.start_at, self.start - timedelta(hours=1))
        self.assertEqual(visit.reserved_resources.get().resource_id, self.room.pk)

        moved = self.api.post(endpoint, {"start_at": self.start.isoformat()}, format="json")
        self.assertEqual(moved.status_code, 200, moved.data)
        self.assertEqual(parse_datetime(moved.data["end_at"]), available[self.start])
        shorter = self.api.get("/api/appointments/available-slots/", {**params, "duration_mode": "service"})
        self.assertEqual(shorter.status_code, 200, shorter.data)
        alternatives = {parse_datetime(slot["start_at"]): parse_datetime(slot["end_at"]) for slot in shorter.data}
        self.assertEqual(alternatives[short_slot], short_slot + timedelta(minutes=30))

        change = {"start_at": short_slot.isoformat(), "use_service_duration": True}
        stale_preview = self.api.post(endpoint, {**change, "expected_end_at": available[self.start].isoformat()}, format="json")
        self.assertEqual(stale_preview.status_code, 409, stale_preview.data)
        shortened = self.api.post(endpoint, {**change, "expected_end_at": alternatives[short_slot].isoformat()}, format="json")
        self.assertEqual(shortened.status_code, 200, shortened.data)
        self.assertEqual(parse_datetime(shortened.data["end_at"]), alternatives[short_slot])
        self.assertEqual(shortened.data["booked_duration_minutes"], 30)
        self.assertEqual(shortened.data["booked_price"], moved.data["booked_price"])

    def test_foreign_room_cannot_be_used_as_a_shift_or_booked(self):
        other = Branch.objects.create(business=self.business, name="Other clinic")
        foreign = Resource.objects.create(business=self.business, branch=other, name="Other room", resource_type="room")
        result = self.api.post(f"/api/branches/{self.branch.pk}/schedule/", {
            "resource": self.doctor.pk, "date": self.start.date().isoformat(),
            "intervals": [{"start": "09:00", "end": "11:00", "room": foreign.pk}],
        }, format="json")
        self.assertEqual(result.status_code, 400, result.data)
        self.assertEqual(self.book(room=foreign.pk).status_code, 409)
        self.assertFalse(Appointment.objects.exists())

    def test_schedule_api_saves_room_in_existing_interval(self):
        result = self.api.post(f"/api/branches/{self.branch.pk}/schedule/", {
            "resource": self.doctor.pk, "date": self.start.date().isoformat(),
            "intervals": [{"start": "09:15", "end": "11:00", "room": self.room.pk}],
        }, format="json")
        self.assertEqual(result.status_code, 200, result.data)
        self.shift.refresh_from_db()
        self.assertEqual(self.shift.intervals, [{"start": "09:15", "end": "11:00", "room": self.room.pk}])

    def test_room_schedule_rejects_overlap_and_accepts_handover(self):
        second = Resource.objects.create(business=self.business, name="Second doctor")
        SpecialistBranch.objects.create(business=self.business, branch=self.branch, resource=second)
        for start, expected in [("10:45", 409), ("11:00", 200)]:
            response = self.api.post(f"/api/branches/{self.branch.pk}/schedule/", {
                "resource": second.pk, "date": self.start.date().isoformat(),
                "intervals": [{"start": start, "end": "14:00", "room": self.room.pk}],
            }, format="json")
            self.assertEqual(response.status_code, expected, response.data)
