from datetime import timedelta
from uuid import uuid4

from django.test import TestCase, override_settings
from django.utils import timezone
from rest_framework.test import APIClient

from apps.medical.employee_test_data import import_employee_fixtures
from apps.businesses.models import Business, RolePermission
from apps.payments.models import Payment
from apps.scheduling.models import Appointment, Resource
from apps.services.models import Service
from .models import MedicalAuditEvent, ReceptionBookingRequest, TreatmentParticipation
from .encounter_completion import complete_primary_encounter
from .encounter_content import COMPLETION_CLINICAL_FIELDS, append_encounter_revision, read_encounter_revision
from .encounter_services import save_primary_encounter_draft
from . import tests_reception_booking as fixtures
from .tests_patient_services import key


@override_settings(MEDICAL_DATA_KEYS={"test": key(7)}, MEDICAL_DATA_ACTIVE_KEY_ID="test",
                   MEDICAL_IDENTITY_INDEX_KEY=key(8))
class ReceptionAPITests(TestCase):
    @classmethod
    def setUpTestData(cls):
        fixtures.ReceptionBookingTests.setUpTestData.__func__(cls)

    def setUp(self):
        self.api = APIClient()
        self.api.force_authenticate(self.doctor)
        self.url = "/api/reception/booking-requests/"
        self.scope = {"business_id": self.business.pk, "branch_id": self.first.pk}
        day = timezone.localdate() + timedelta(days=7)
        self.data = {"business_id": self.business.pk, "patient_id": self.patient.pk,
            "encounter_id": self.encounter_record.pk, "expected_revision": 1,
            "service_id": self.service.pk, "preferred_resource_id": self.staff.pk,
            "recommended_from": day.isoformat(), "recommended_until": (day + timedelta(days=7)).isoformat(),
            "patient_in_clinic": True}

    def create(self):
        response = self.api.post(self.url, self.data, format="json", HTTP_IDEMPOTENCY_KEY="http-create")
        self.assertEqual(response.status_code, 201, response.data)
        return response.data["id"]

    def test_follow_up_catalog_without_calendar_or_settings_rights(self):
        self.assertFalse(RolePermission.objects.filter(business_role=self.member.business_role,
            resource__in=["appointments", "settings"], is_allowed=True).exists())
        scope = {"business_id": self.business.pk, "patient_id": self.patient.pk,
            "encounter_id": self.encounter_record.pk, "kind": "service", "limit": 1}
        for name in ("Catalog search A", "Catalog search B"):
            Service.objects.create(business=self.business, name=name)
        Service.objects.create(business=self.business, name="Catalog search inactive", is_active=False)
        Service.objects.create(business=self.business, name="Catalog search archived", is_archived=True)
        other = Business.objects.create(name="Synthetic foreign catalog", owner=self.owner)
        Service.objects.create(business=other, name="Catalog search foreign")
        response = self.api.get(self.url + "catalog/", scope | {"search": "Catalog search"})
        self.assertEqual(response.status_code, 200, response.data)
        self.assertEqual(response["Cache-Control"], "no-store, private")
        self.assertEqual(response.data["results"], [{"id": Service.objects.get(name="Catalog search A").pk, "name": "Catalog search A"}])
        self.assertEqual(response.data["default"]["id"], self.service.pk)
        second = self.api.get(self.url + "catalog/", scope | {"search": "Catalog search", "offset": response.data["next_offset"]})
        self.assertEqual([row["name"] for row in second.data["results"]], ["Catalog search B"])
        self.assertIsNone(second.data["next_offset"])
        self.assertEqual(self.api.get(self.url + "catalog/", scope | {"kind": "staff"}).data["default"]["id"], self.staff.pk)
        self.assertTrue(MedicalAuditEvent.objects.filter(patient=self.patient, action="read").exists())
        self.assertEqual(ReceptionBookingRequest.objects.count(), 0)

    def test_follow_up_catalog_filters_staff_and_rechecks_medical_basis(self):
        scope = {"business_id": self.business.pk, "patient_id": self.patient.pk,
            "encounter_id": self.encounter_record.pk, "kind": "staff", "search": "Synthetic hidden"}
        for changes in ({"is_active": False}, {"archived_at": timezone.now()},
                        {"retired_at": timezone.now()}, {"resource_type": "room"}):
            Resource.objects.create(business=self.business, name="Synthetic hidden", **changes)
        foreign = Business.objects.create(name="Synthetic other staff", owner=self.owner)
        Resource.objects.create(business=foreign, name="Synthetic hidden foreign")
        response = self.api.get(self.url + "catalog/", scope)
        self.assertEqual(response.status_code, 200, response.data)
        self.assertEqual(response.data["results"], [])
        for changes in ({"business_id": foreign.pk}, {"patient_id": 999999}):
            self.assertIn(self.api.get(self.url + "catalog/", scope | changes).status_code, [403, 404])
        self.assignment.revoked_at = timezone.now()
        self.assignment.save(update_fields=["revoked_at"])
        import_employee_fixtures()
        denied = self.api.get(self.url + "catalog/", scope)
        self.assertEqual(denied.status_code, 403)
        self.assertEqual(denied["Cache-Control"], "no-store, private")

    def test_doctor_to_reception_booking_flow_and_private_projection(self):
        identifier = self.create()
        primary = self.api.get(self.url + "primary/", {"business_id": self.business.pk,
            "patient_id": self.patient.pk, "encounter_id": self.encounter_record.pk})
        self.assertEqual(primary.status_code, 200, primary.data)
        self.assertEqual(primary.data["results"][0]["id"], identifier)
        self.assertFalse(any(primary.data["results"][0]["actions"].values()))
        self.api.force_authenticate(self.reception)
        queue = self.api.get(self.url, self.scope)
        self.assertEqual(queue.status_code, 200, queue.data)
        self.assertEqual(queue["Cache-Control"], "no-store, private")
        row = queue.data["results"][0]
        self.assertTrue(row["actions"]["claim"])
        self.assertFalse(row["actions"]["book"])
        self.assertEqual(row["client_name"], self.patient.client.full_name)
        self.assertFalse({"iin", "demographics", "content", "diagnoses", "medical_record"} & set(row))
        self.assertTrue(MedicalAuditEvent.objects.filter(patient=self.patient, action="read").exists())
        response = self.api.post(f"{self.url}{identifier}/claim/", {"business_id": self.business.pk,
            "expected_revision": 1}, format="json", HTTP_IDEMPOTENCY_KEY="http-claim")
        self.assertEqual(response.status_code, 200, response.data)
        start = (timezone.now() + timedelta(days=7)).replace(hour=10, minute=0, second=0, microsecond=0)
        payload = {"business_id": self.business.pk, "expected_revision": 2, "resource_id": self.staff.pk,
            "start_at": start.isoformat(), "expected_price": "100.00", "expected_duration_minutes": 30,
            "confirmed": True}
        booked = self.api.post(f"{self.url}{identifier}/book/", payload, format="json", HTTP_IDEMPOTENCY_KEY="http-book")
        self.assertEqual(booked.status_code, 200, booked.data)
        repeated = self.api.post(f"{self.url}{identifier}/book/", payload, format="json", HTTP_IDEMPOTENCY_KEY="http-book")
        self.assertTrue(repeated.data["replayed"])
        self.assertEqual(booked.data["appointment_id"], repeated.data["appointment_id"])
        self.assertEqual(Appointment.objects.count(), 2)
        self.reception_member.refresh_from_db(fields=["crm_access"])
        del self.reception_member.crm_access["appointments"]["view"]
        self.reception_member.save(update_fields=["crm_access"])
        hidden = self.api.get(self.url, self.scope).data["results"][0]
        self.assertIsNone(hidden["booked_appointment_id"])
        self.assertIsNone(hidden["appointment_status"])
        self.assertIsNone(hidden["appointment_start_at"])

    def test_invalid_fields_missing_key_and_anonymous_fail_without_mutation(self):
        for data in (self.data | {"state": "booked"}, self.data | {"diagnosis": "private"}):
            response = self.api.post(self.url, data, format="json", HTTP_IDEMPOTENCY_KEY="invalid")
            self.assertEqual(response.status_code, 400)
        self.assertEqual(self.api.post(self.url, self.data, format="json").status_code, 400)
        self.api.force_authenticate(None)
        response = self.api.get(self.url, self.scope)
        self.assertIn(response.status_code, (401, 403))
        self.assertEqual(response["Cache-Control"], "no-store, private")
        self.assertFalse(ReceptionBookingRequest.objects.exists())

    def test_completed_visit_follow_up_requires_current_treatment_participation(self):
        cutoff = timezone.now()
        append_encounter_revision(encounter=self.encounter_record, author=self.doctor,
            content={field: "Synthetic completed examination" for field in COMPLETION_CLINICAL_FIELDS})
        type(self.encounter_record).objects.filter(pk=self.encounter_record.pk).update(
            state="finalized", ended_at=cutoff, finalized_at=cutoff, finalized_by=self.doctor)
        appointment_id = self.encounter_record.appointment_id
        Appointment.objects.filter(pk=appointment_id).update(status=Appointment.Statuses.COMPLETED)
        scope = {"business_id": self.business.pk, "appointment_id": appointment_id}
        url = self.url + "completed-scope/"
        self.assertEqual(self.api.get(url, scope).status_code, 403)
        participation = TreatmentParticipation.objects.create(patient=self.patient, member=self.member,
            branch=self.first, proposed_by=self.owner, state="active", proposed_at=cutoff, accepted_at=cutoff)
        self.assertEqual(self.api.get(url, scope | {"business_id": self.business.pk + 1000}).status_code, 403)
        self.api.force_authenticate(self.reception)
        self.assertEqual(self.api.get(url, scope).status_code, 403)
        self.api.force_authenticate(self.doctor)
        context = self.api.get(url, scope)
        self.assertEqual(context.status_code, 200, context.data)
        self.assertEqual(context["Cache-Control"], "no-store, private")
        self.assertEqual(context.data, {"patient_id": self.patient.pk, "encounter_id": self.encounter_record.pk,
            "participation_id": participation.pk, "revision": self.encounter_record.revision})
        payload = self.data | {"participation_id": participation.pk}
        submit = lambda data: self.api.post(self.url, data, format="json", HTTP_IDEMPOTENCY_KEY="after-completion")
        self.assertEqual(submit(self.data).status_code, 403)
        self.assertEqual(submit(payload | {"expected_revision": self.encounter_record.revision + 1}).status_code, 409)
        response = submit(payload)
        self.assertEqual(response.status_code, 201, response.data)
        self.assertEqual(submit(payload).data, response.data | {"replayed": True})
        self.assertEqual(ReceptionBookingRequest.objects.count(), 1)
        self.assertEqual(Appointment.objects.count(), 1)
        self.assertEqual(ReceptionBookingRequest.objects.get().source_appointment_id, appointment_id)

        participation.state, participation.closed_at, participation.closed_by = "ended", timezone.now(), self.owner
        participation.save(update_fields=["state", "closed_at", "closed_by"])
        self.assertEqual(self.api.get(url, scope).status_code, 403)
        self.assertEqual(submit(payload).status_code, 403)

    def test_finalized_plan_follow_up_keeps_exact_step_private_through_booking(self):
        appointment = self.encounter_record.appointment
        step_id = str(uuid4())
        private_text = "Synthetic clinical-only plan step"
        scope = dict(actor=self.doctor, business_id=self.business.pk, patient_id=self.patient.pk,
                     encounter_id=self.encounter_record.pk)
        version, _ = save_primary_encounter_draft(**scope, expected_revision=1, idempotency_key="plan-for-reception",
            content={field: "Synthetic completed examination" for field in COMPLETION_CLINICAL_FIELDS} |
                    {"plan_steps": [{"id": step_id, "description": private_text, "teeth": [16]}]})
        complete_primary_encounter(**scope, expected_revision=version.revision,
            expected_appointment_updated_at=appointment.updated_at, reason="Synthetic early completion",
            idempotency_key="complete-plan-for-reception")
        now = timezone.now()
        participation = TreatmentParticipation.objects.create(patient=self.patient, member=self.member,
            branch=self.first, proposed_by=self.owner, state="active", proposed_at=now, accepted_at=now)
        appointment.refresh_from_db()
        source = (appointment.status, appointment.booked_price, appointment.updated_at, version.content_encrypted)
        Payment.objects.create(business=self.business, client=self.patient.client, appointment=appointment,
            kind=Payment.Kinds.RECEIPT, amount="72.31", currency="KZT", method=Payment.Methods.CASH,
            occurred_at=now, created_by=self.reception, submission_id=uuid4())
        payments_before = list(Payment.objects.values())
        access = self.api.get(self.url + "completed-scope/", {"business_id": self.business.pk, "appointment_id": appointment.pk})
        self.assertEqual(access.status_code, 200, access.data)
        self.assertEqual(access.data["plan_version_id"], version.pk)
        self.assertEqual(access.data["plan_steps"], [{"id": step_id, "label": private_text}])
        payload = self.data | {"expected_revision": version.revision, "participation_id": participation.pk,
                               "source_plan_step_id": step_id}
        submit = lambda data, key: self.api.post(self.url, data, format="json", HTTP_IDEMPOTENCY_KEY=key)
        self.assertEqual(submit(payload | {"source_plan_step_id": str(uuid4())}, "invalid-plan-step").status_code, 400)
        created = submit(payload, "valid-plan-step")
        self.assertEqual(created.status_code, 201, created.data)
        identifier = created.data["id"]
        self.assertEqual(submit(payload, "valid-plan-step").data["id"], identifier)

        self.api.force_authenticate(self.reception)
        queue_before_claim = self.api.get(self.url, self.scope).data["results"][0]
        self.assertNotIn(private_text, str(queue_before_claim))
        self.assertNotIn("source_plan_step_id", queue_before_claim)
        self.assertIsNotNone(queue_before_claim["acceptance_due_at"])
        response = self.api.post(f"{self.url}{identifier}/claim/", {"business_id": self.business.pk,
            "expected_revision": 1}, format="json", HTTP_IDEMPOTENCY_KEY="plan-claim")
        self.assertEqual(response.status_code, 200, response.data)
        start = (now + timedelta(days=7)).replace(hour=10, minute=0, second=0, microsecond=0)
        Appointment.objects.create(business=self.business, branch=self.first, client=self.patient.client,
            resource=self.staff, service=self.service, start_at=start, end_at=start + timedelta(minutes=30))
        book = {"business_id": self.business.pk, "expected_revision": 2, "resource_id": self.staff.pk,
            "start_at": start.isoformat(), "expected_price": "100.00", "expected_duration_minutes": 30, "confirmed": True}
        command = lambda data: self.api.post(f"{self.url}{identifier}/book/", data, format="json", HTTP_IDEMPOTENCY_KEY="plan-book")
        self.assertEqual(command(book).status_code, 409)
        item = ReceptionBookingRequest.objects.get(pk=identifier)
        self.assertEqual((item.state, item.revision, item.booked_appointment_id), ("pending", 2, None))
        book["start_at"] = (start + timedelta(hours=1)).isoformat()
        booked = command(book)
        self.assertEqual(booked.status_code, 200, booked.data)
        self.assertEqual(command(book).data, booked.data | {"replayed": True})
        item.refresh_from_db()
        self.assertEqual((item.source_appointment_id, item.source_version_id, str(item.source_plan_step_id),
            item.booked_appointment_id, item.created_by_id, item.assignee_id),
            (appointment.pk, version.pk, step_id, booked.data["appointment_id"], self.doctor.pk, self.reception_member.pk))
        self.assertNotIn(private_text, item.booked_appointment.notes)
        self.api.force_authenticate(self.doctor)
        self.assertEqual(submit(payload, "different-key-same-step").data["id"], identifier)
        self.assertEqual(ReceptionBookingRequest.objects.count(), 1)
        result = self.api.get(self.url + "primary/", {"business_id": self.business.pk, "patient_id": self.patient.pk,
            "encounter_id": self.encounter_record.pk, "participation_id": participation.pk}).data["results"][0]
        self.assertEqual((result["state"], str(result["source_plan_step_id"]), result["source_version_id"]),
            ("booked", step_id, version.pk))
        appointment.refresh_from_db()
        version.refresh_from_db()
        self.assertEqual((appointment.status, appointment.booked_price, appointment.updated_at, version.content_encrypted), source)
        self.assertEqual(read_encounter_revision(version)["content"]["plan_steps"][0]["description"], private_text)
        self.assertEqual(list(Payment.objects.values()), payments_before)

    def test_reception_and_doctor_boundaries_and_revoked_role(self):
        self.create()
        self.assertEqual(self.api.get(self.url, self.scope).status_code, 403)
        self.api.force_authenticate(self.reception)
        self.assertEqual(self.api.post(self.url, self.data, format="json", HTTP_IDEMPOTENCY_KEY="reception-create").status_code, 403)
        self.reception_assignment.revoked_at = timezone.now()
        self.reception_assignment.save(update_fields=["revoked_at"])
        import_employee_fixtures()
        response = self.api.get(self.url, self.scope)
        self.assertEqual(response.status_code, 403)
        self.assertEqual(response["Cache-Control"], "no-store, private")

    def test_foreign_branch_and_client_scope_never_enter_queue(self):
        self.create()
        self.api.force_authenticate(self.reception)
        self.assertEqual(self.api.get(self.url, self.scope | {"branch_id": self.second.pk}).status_code, 403)
        foreign = Business.objects.create(owner=self.owner, name="Foreign API", slug="foreign-reception-api")
        self.assertEqual(self.api.get(self.url, self.scope | {"business_id": foreign.pk}).status_code, 403)
        self.reception_member.refresh_from_db(fields=["crm_access"])
        self.reception_member.crm_access["clients"]["view"] = "own"
        self.reception_member.save(update_fields=["crm_access"])
        response = self.api.get(self.url, self.scope)
        self.assertEqual(response.status_code, 200, response.data)
        self.assertEqual(response.data["results"], [])

    def test_read_only_reception_has_no_commands_and_pagination_is_bounded(self):
        self.create()
        self.api.force_authenticate(self.reception)
        RolePermission.objects.filter(business_role=self.reception_member.business_role,
            resource="medical_patients", action="update").update(is_allowed=False)
        import_employee_fixtures()
        response = self.api.get(self.url, self.scope | {"limit": 1})
        self.assertEqual(response.status_code, 200)
        self.assertFalse(any(response.data["results"][0]["actions"].values()))
        for query in ({"limit": 51}, {"offset": -1}, {"state": "unknown"}, {"diagnosis": "private"}):
            self.assertEqual(self.api.get(self.url, self.scope | query).status_code, 400)

    def test_existing_appointment_link_http_contract(self):
        identifier = self.create()
        self.api.force_authenticate(self.reception)
        self.reception_member.refresh_from_db(fields=["crm_access"])
        self.reception_member.crm_access["appointments"]["update"] = "business"
        self.reception_member.save(update_fields=["crm_access"])
        claim = self.api.post(f"{self.url}{identifier}/claim/", {"business_id": self.business.pk,
            "expected_revision": 1}, format="json", HTTP_IDEMPOTENCY_KEY="link-claim")
        self.assertEqual(claim.status_code, 200)
        start = (timezone.now() + timedelta(days=7)).replace(hour=10, minute=0, second=0, microsecond=0)
        appointment = Appointment.objects.create(business=self.business, client=self.patient.client,
            service=self.service, resource=self.staff, branch=self.first,
            start_at=start, end_at=start + timedelta(minutes=30))
        response = self.api.post(f"{self.url}{identifier}/link/", {"business_id": self.business.pk,
            "expected_revision": 2, "appointment_id": appointment.pk,
            "expected_updated_at": appointment.updated_at.isoformat(), "confirmed": True},
            format="json", HTTP_IDEMPOTENCY_KEY="http-link")
        self.assertEqual(response.status_code, 200, response.data)
        self.assertEqual(response.data["appointment_id"], appointment.pk)
        self.assertEqual(Appointment.objects.count(), 2)
