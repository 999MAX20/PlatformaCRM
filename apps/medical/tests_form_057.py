from datetime import datetime, timedelta, timezone
import hashlib
from io import BytesIO
import json
from unittest.mock import patch
from uuid import uuid4
from zoneinfo import ZoneInfo

from django.test import TestCase, override_settings
from django.utils.timezone import now
from pypdf import PdfReader
from rest_framework.test import APIClient

from apps.medical.employee_test_data import import_employee_fixtures, ungranted_employee
from apps.branches.models import BranchAccess, BranchService
from apps.businesses.models import Business, BusinessMember, BusinessRole, RolePermission
from apps.clients.models import Client
from apps.core.models import AuditLog
from apps.scheduling.models import Appointment
from apps.services.models import Service
from . import tests_encounter_open as fixtures
from . import tests_patient_services as crypto_fixtures
from .audit import MedicalAuditUnavailable
from .encounter_content import COMPLETION_CLINICAL_FIELDS, append_encounter_revision, read_encounter_revision
from .encounter_services import open_primary_encounter
from .form_057_models import Form057CourseEvent, Form057Draft, Form057OrthodonticEnrollment
from .identity_crypto import MedicalDataUnavailable
from .identity_crypto import MedicalKeyUnavailable
from .identity_crypto import encrypt_medical_value
from .models import DentalMedicalRecord, MedicalActualVisit, MedicalAuditEvent, MedicalEncounter, MedicalRoleAssignment, PatientProfile, TreatmentParticipation


@override_settings(MEDICAL_DATA_KEYS={"test": crypto_fixtures.key(7)}, MEDICAL_DATA_ACTIVE_KEY_ID="test",
                   MEDICAL_IDENTITY_INDEX_KEY=crypto_fixtures.key(8))
class Form057Tests(TestCase):
    @classmethod
    def setUpTestData(cls):
        fixtures.OpenPrimaryEncounterTests.setUpTestData.__func__(cls)
        cls.member.refresh_from_db(fields=["crm_access"])
        cls.member.crm_access.update(clients={"view": "business"}, appointments={"view": "own", "update": "own"})
        cls.member.save(update_fields=["crm_access"])
        cls.business.timezone = "Asia/Almaty"
        cls.business.save(update_fields=["timezone"])
        RolePermission.objects.create(business_role=cls.role, resource="medical_documents",
                                      action="view", scope="own", is_allowed=True)
        import_employee_fixtures()

    def request(self, actor=None, **filters):
        api = APIClient()
        api.force_authenticate(actor or self.doctor)
        return api.post("/api/medical/records/form-057-preview/", {
            "business_id": self.business.pk, "date_from": "2026-11-26",
            "date_to": "2026-11-26", **filters,
        }, format="json")

    def test_counts_completed_finalized_encounter_on_business_local_day(self):
        version, _ = open_primary_encounter(
            actor=self.doctor, business_id=self.business.pk, patient_id=self.patient.pk,
            record_id=self.record.pk, appointment_id=self.appointment.pk, expected_patient_revision=1,
            expected_appointment_updated_at=self.appointment.updated_at, idempotency_key="form-057",
            content={"diagnosis": "Private synthetic text"},
        )
        instant = datetime(2026, 11, 25, 21, tzinfo=timezone.utc)
        self.assertEqual(self.request().data["rows"], [])
        MedicalEncounter.objects.filter(pk=version.encounter_id).update(
            state="finalized", started_at=instant, ended_at=instant,
            finalized_at=instant, finalized_by=self.doctor,
        )
        self.assertEqual(self.request().data["rows"], [])
        type(self.appointment).objects.filter(pk=self.appointment.pk).update(status="completed")
        response = self.request()
        self.assertEqual(response.status_code, 200, response.data)
        self.assertEqual(response.json()["rows"], [
            {"date": "2026-11-26", "visits": 1, "child_visits": 0, "unknown_age_visits": 1},
        ])
        self.assertFalse(response.data["ready_to_issue"])
        self.assertEqual(response["Cache-Control"], "no-store, private")
        self.assertNotIn("Private synthetic text", response.content.decode())

    def test_denies_other_role_and_out_of_scope_branch_and_validates_period(self):
        self.assertEqual(self.request(actor=ungranted_employee(self.business)).status_code, 403)
        self.assertEqual(self.request(branch_id=999999).status_code, 403)
        self.assertEqual(self.request(date_to="2027-01-01").status_code, 400)

    def test_057_visit_status_is_a_dated_fact_and_unknown_remains_visible(self):
        self.patient.demographics_encrypted = encrypt_medical_value(
            '{"date_of_birth": "2012-11-27"}', business_id=self.business.pk,
            subject_id=self.patient.client_id, purpose="demographics")
        self.patient.save(update_fields=["demographics_encrypted"])
        start = datetime(2026, 11, 26, 9, tzinfo=timezone.utc)
        api = APIClient()
        api.force_authenticate(self.doctor)
        first, _ = open_primary_encounter(actor=self.doctor, business_id=self.business.pk,
            patient_id=self.patient.pk, record_id=self.record.pk, appointment_id=self.appointment.pk,
            expected_patient_revision=1, expected_appointment_updated_at=self.appointment.updated_at,
            idempotency_key="057-visits-first", content={"diagnosis": "Private synthetic evidence"})
        url = f"/api/medical/encounters/{first.encounter_id}/draft/"
        scope = {"business_id": self.business.pk, "patient_id": self.patient.pk, "expected_revision": first.revision}

        def save(status, key):
            return api.post(url, {**scope, "content": {"form_057_visit": status}}, format="json", HTTP_IDEMPOTENCY_KEY=key)

        confirmed = {"kind": "primary", "benefit": "other_group"}
        invalid = save(confirmed | {"benefit": "inferred"}, "057-visits-invalid")
        self.assertEqual(invalid.status_code, 400, invalid.data)
        api.force_authenticate(self.owner)
        self.assertEqual(save(confirmed, "057-visits-owner").status_code, 403)
        api.force_authenticate(self.doctor)
        saved = save(confirmed, "057-visits-checked")
        self.assertEqual(saved.status_code, 200, saved.data)
        replay = save(confirmed, "057-visits-checked")
        self.assertTrue(replay.data["replayed"])
        self.assertEqual(replay.data["version_id"], saved.data["version_id"])
        latest = api.get(f"/api/medical/encounters/versions/{saved.data['version_id']}/",
            {"business_id": self.business.pk, "patient_id": self.patient.pk, "appointment_id": self.appointment.pk})
        self.assertEqual(latest.data["content"]["form_057_visit"], confirmed)
        self.assertNotIn("form_057_visit", read_encounter_revision(first)["content"])
        self.assertEqual(self.request().json()["total_visits"], 0)

        def finalize(encounter_id, appointment_id, moment):
            MedicalEncounter.objects.filter(pk=encounter_id).update(state="finalized", started_at=moment,
                ended_at=moment + timedelta(minutes=30), finalized_at=moment + timedelta(minutes=30),
                finalized_by=self.doctor)
            Appointment.objects.filter(pk=appointment_id).update(status="completed")

        finalize(first.encounter_id, self.appointment.pk, start)
        for offset, status in ((1, {"kind": "repeat", "benefit": "no_other_group"}), (2, None)):
            moment = start + timedelta(days=offset)
            appt = Appointment.objects.create(business=self.business, branch=self.first,
                client=self.patient.client, resource=self.appointment.resource, service=self.appointment.service,
                start_at=moment, end_at=moment + timedelta(minutes=30))
            version, _ = open_primary_encounter(actor=self.doctor, business_id=self.business.pk,
                patient_id=self.patient.pk, record_id=self.record.pk, appointment_id=appt.pk,
                expected_patient_revision=1, expected_appointment_updated_at=appt.updated_at,
                idempotency_key=f"057-visits-{offset}", content={"form_057_visit": status} if status else {})
            finalize(version.encounter_id, appt.pk, moment)

        result = self.request(date_to="2026-11-28")
        self.assertEqual(result.status_code, 200, result.data)
        self.assertNotIn("Private", result.content.decode())
        self.assertEqual(result.json()["visit_statistics"]["totals"], {
            "benefit": 1, "primary": 1, "primary_child": 1, "repeat": 1,
            "unknown_benefit": 1, "unknown_kind": 1, "unknown_primary_child": 0, "graph_7": 0,
        })
        self.assertEqual([row["primary"] for row in result.json()["visit_statistics"]["days"]], [1, 0, 0])
        self.assertEqual([row["child_visits"] for row in result.json()["rows"]], [1, 0, 0])
        repeat_only = self.request(date_from="2026-11-27", date_to="2026-11-27").json()
        self.assertEqual(repeat_only["visit_statistics"]["totals"]["repeat"], 1)
        self.assertEqual(repeat_only["visit_statistics"]["totals"]["primary"], 0)
        self.assertEqual(repeat_only["visit_statistics"]["totals"]["unknown_kind"], 0)

    def test_planned_sanation_counts_patients_and_closes_one_course_on_the_repeat_visit(self):
        RolePermission.objects.get_or_create(business_role=self.role, resource="appointments",
            action="update", defaults={"scope": "own", "is_allowed": True})
        import_employee_fixtures()
        self.member.business_role = self.role
        self.member.save(update_fields=["business_role"])
        api = APIClient()
        api.force_authenticate(self.doctor)
        scope = {"business_id": self.business.pk, "patient_id": self.patient.pk}
        clinical = dict.fromkeys(COMPLETION_CLINICAL_FIELDS, "Private synthetic clinical text")

        def visit(key, moment, status=None, *, patient=self.patient, branch=self.first):
            appt = Appointment.objects.create(business=self.business, branch=branch, client=patient.client,
                resource=self.appointment.resource, service=self.appointment.service,
                start_at=moment, end_at=moment + timedelta(minutes=20))
            record, _ = DentalMedicalRecord.objects.get_or_create(business=self.business, patient=patient,
                state="active", defaults={"number": key, "opened_by": self.doctor})
            encounter = MedicalEncounter.objects.create(business=self.business, branch=branch,
                appointment=appt, patient=patient, record=record, primary_clinician=self.member, started_at=moment)
            append_encounter_revision(encounter=encounter, author=self.doctor,
                content={**clinical, **({"form_057_prevention": status} if status else {})})
            return encounter

        def post(encounter, path, key, **payload):
            return api.post(f"/api/medical/encounters/{encounter.pk}/{path}/",
                {**scope, **payload}, format="json", HTTP_IDEMPOTENCY_KEY=key)

        def complete(encounter, revision, key):
            with patch("apps.medical.encounter_completion.timezone.now",
                       return_value=encounter.started_at + timedelta(minutes=30)):
                return post(encounter, "complete", key, expected_revision=revision,
                    expected_appointment_updated_at=encounter.appointment.updated_at.isoformat(),
                    participation_id=participation.pk)

        def finish_fixture(encounter):
            at = encounter.started_at + timedelta(minutes=20)
            MedicalEncounter.objects.filter(pk=encounter.pk).update(
                state="finalized", ended_at=at, finalized_at=at, finalized_by=self.doctor)
            Appointment.objects.filter(pk=encounter.appointment_id).update(status="completed")

        november = datetime(2026, 11, 29, 9, tzinfo=timezone.utc)
        december = datetime(2026, 12, 2, 9, tzinfo=timezone.utc)
        MedicalRoleAssignment.objects.filter(pk=self.assignment.pk).update(granted_at=november - timedelta(days=1))
        import_employee_fixtures()
        PatientProfile.objects.filter(pk=self.patient.pk).update(verified_at=november - timedelta(days=1))
        participation = TreatmentParticipation.objects.create(patient=self.patient, member=self.member,
            branch=self.first, proposed_by=self.owner, state="active", proposed_at=november, accepted_at=november)
        required = {"exam": "planned", "need": "required"}
        source = visit("planned-source", november, required)
        follow_up = visit("follow-up-no-outcome", november + timedelta(days=1), {"exam": "other"})
        second_planned = visit("second-planned-same-patient", november + timedelta(hours=3), {"exam": "planned"})
        for encounter in (source, follow_up, second_planned):
            finish_fixture(encounter)
        initial_report = self.request(date_from="2026-11-29", date_to="2026-11-30").json()
        self.assertEqual(initial_report["prevention"]["totals"],
            {"examined": 1, "needed": 1, "completed": 0, "unknown_exam": 0, "unknown_need": 1, "unlinked_outcomes": 0})

        closing = visit("closing-course", december)
        competing = visit("competing-outcome", december + timedelta(days=1))
        other_branch = visit("other-branch-source", november, required, branch=self.second)
        finish_fixture(other_branch)
        other_client = Client.objects.create(business=self.business, full_name="Another synthetic patient")
        other_patient = PatientProfile.objects.create(business=self.business, client=other_client, created_by=self.owner)
        other_source = visit("other-patient-source", november - timedelta(days=3), required, patient=other_patient)
        finish_fixture(other_source)
        options_url = f"/api/medical/encounters/{closing.pk}/form-057-prevention-sources/"
        self.assertEqual([row["id"] for row in api.get(options_url, scope).json()["results"]], [source.pk])
        api.force_authenticate(ungranted_employee(self.business))
        self.assertEqual(api.get(options_url, scope).status_code, 403)
        api.force_authenticate(self.doctor)
        foreign = Business.objects.create(owner=self.owner, name="Other clinic")
        self.assertIn(api.get(options_url, {**scope, "business_id": foreign.pk}).status_code, (403, 404))

        malformed = post(closing, "draft", "bad-prevention", expected_revision=1,
            content={**clinical, "form_057_prevention": {"exam": "other", "need": "required"}})
        self.assertEqual(malformed.status_code, 400, malformed.data)
        for bogus in (follow_up.pk, other_branch.pk, other_source.pk, 999999):
            denied = post(closing, "draft", f"invalid-source-{bogus}", expected_revision=1,
                content={**clinical, "form_057_prevention": {"completed_for": bogus}})
            self.assertEqual(denied.status_code, 403, denied.data)
        closing.refresh_from_db()
        self.assertEqual(closing.revision, 1)
        outcome_content = {**clinical, "form_057_prevention": {"exam": "other", "completed_for": source.pk}}
        for encounter in (closing, competing):
            saved = post(encounter, "draft", f"sanation-{encounter.pk}", expected_revision=1, content=outcome_content)
            self.assertEqual(saved.status_code, 200, saved.data)

        completed = complete(closing, 2, "complete-outcome")
        self.assertEqual(completed.status_code, 200, completed.data)
        replay = complete(closing, 2, "complete-outcome")
        self.assertEqual(replay.data["version_id"], completed.data["version_id"])
        self.assertTrue(replay.data["replayed"])
        duplicate = complete(competing, 2, "complete-duplicate-outcome")
        self.assertEqual(duplicate.status_code, 409, duplicate.data)
        competing.refresh_from_db()
        self.assertEqual(competing.state, "draft")

        december_report = self.request(date_from="2026-12-01", date_to="2026-12-03").json()
        self.assertEqual(december_report["prevention"]["totals"],
            {"examined": 0, "needed": 0, "completed": 1, "unknown_exam": 0, "unknown_need": 0, "unlinked_outcomes": 0})
        self.assertEqual(december_report["prevention"]["days"][0]["date"], "2026-12-02")
        self.assertNotIn("Private", str(december_report))
        self.assertEqual(self.request(date_from="2026-11-29", date_to="2026-11-30").json()["prevention"],
            initial_report["prevention"])
        same_visit = visit("same-visit", december + timedelta(days=1),
            {**required, "completed_here": True}, patient=other_patient)
        finish_fixture(same_visit)
        december_totals = self.request(date_from="2026-12-01", date_to="2026-12-03").json()["prevention"]["totals"]
        self.assertEqual((december_totals["examined"], december_totals["needed"], december_totals["completed"]), (1, 1, 2))

    def test_course_counts_once_after_confirmation_and_rejects_competing_closure(self):
        RolePermission.objects.create(business_role=self.role, resource="medical_documents", action="create", scope="own")
        import_employee_fixtures()
        api = APIClient()
        api.force_authenticate(self.doctor)
        scope = {"business_id": self.business.pk, "patient_id": self.patient.pk}
        clinical = dict.fromkeys(COMPLETION_CLINICAL_FIELDS, "Synthetic clinical text")
        start = datetime(2026, 11, 28, 9, tzinfo=timezone.utc)
        closing_day = datetime(2026, 11, 30, 21, tzinfo=timezone.utc)
        MedicalRoleAssignment.objects.filter(pk=self.assignment.pk).update(granted_at=start - timedelta(days=1))
        import_employee_fixtures()
        PatientProfile.objects.filter(pk=self.patient.pk).update(verified_at=start - timedelta(days=1))
        participation = TreatmentParticipation.objects.create(patient=self.patient, member=self.member,
            branch=self.first, proposed_by=self.owner, state="active", proposed_at=start, accepted_at=start)

        def visit(moment, *, patient=self.patient, branch=self.first, finished_source=False):
            appointment = Appointment.objects.create(business=self.business, branch=branch, client=patient.client,
                resource=self.appointment.resource, service=self.appointment.service,
                start_at=moment, end_at=moment + timedelta(minutes=20))
            record, _ = DentalMedicalRecord.objects.get_or_create(business=self.business, patient=patient,
                state="active", defaults={"number": str(uuid4()), "opened_by": self.doctor})
            encounter = MedicalEncounter.objects.create(business=self.business, branch=branch,
                appointment=appointment, patient=patient, record=record, primary_clinician=self.member, started_at=moment)
            content = {**clinical, "form_057_courses": [{"state": "started", "category": "moderate_periodontitis"}]
                       } if finished_source else clinical
            append_encounter_revision(encounter=encounter, author=self.doctor, content=content)
            if finished_source:
                MedicalEncounter.objects.filter(pk=encounter.pk).update(state="finalized",
                    ended_at=appointment.end_at, finalized_at=appointment.end_at, finalized_by=self.doctor)
                Appointment.objects.filter(pk=appointment.pk).update(status="completed")
            return encounter

        def post(encounter, path, key, **payload):
            return api.post(f"/api/medical/encounters/{encounter.pk}/{path}/",
                {**scope, **payload}, format="json", HTTP_IDEMPOTENCY_KEY=key)

        def save(encounter, events, key):
            return post(encounter, "draft", key, expected_revision=1,
                content={**clinical, "form_057_courses": events})

        def complete(encounter, key):
            with patch("apps.medical.encounter_completion.timezone.now",
                       return_value=encounter.started_at + timedelta(minutes=30)):
                return post(encounter, "complete", key, expected_revision=2,
                    expected_appointment_updated_at=encounter.appointment.updated_at.isoformat(),
                    participation_id=participation.pk)

        category = "moderate_periodontitis"
        source, follow_up, closing, competing = (visit(day) for day in
            (start, start + timedelta(days=1), closing_day, closing_day + timedelta(days=1)))
        options_url = f"/api/medical/encounters/{closing.pk}/form-057-course-sources/"
        self.assertEqual(api.get(options_url, scope).json()["results"], [])
        opened = save(source, [{"state": "started", "category": category}], "course-start")
        self.assertEqual(opened.status_code, 200, opened.data)
        self.assertEqual(api.get(options_url, scope).json()["results"], [])
        self.assertEqual(complete(source, "finish-start").status_code, 200)
        source_id = Form057CourseEvent.objects.get(version_id=opened.data["version_id"]).pk
        self.assertEqual([(row["id"], row["category"]) for row in api.get(options_url, scope).json()["results"]],
                         [(source_id, category)])
        api.force_authenticate(ungranted_employee(self.business))
        self.assertEqual(api.get(options_url, scope).status_code, 403)
        api.force_authenticate(self.doctor)
        other_clinic = Business.objects.create(owner=self.owner, name="Synthetic foreign clinic")
        self.assertIn(api.get(options_url, {**scope, "business_id": other_clinic.pk}).status_code, (403, 404))

        progress = {"state": "continued", "category": category, "source_id": source_id}
        self.assertEqual(save(follow_up, [progress], "course-continued").status_code, 200)
        self.assertEqual(complete(follow_up, "finish-continuation").status_code, 200)

        outcome = "Synthetic outcome visible only in the clinical revision"
        closure = {**progress, "state": "completed", "outcome": outcome}
        for event_list in ([closure, closure], [{**closure, "outcome": "   "}],
                           [{**closure, "category": "mucosal_disease"}]):
            invalid = save(closing, event_list, str(uuid4()))
            self.assertEqual(invalid.status_code, 400, invalid.data)
        other_client = Client.objects.create(business=self.business, full_name="Other synthetic patient")
        other_patient = PatientProfile.objects.create(business=self.business, client=other_client, created_by=self.owner)
        for foreign in (visit(start, branch=self.second, finished_source=True),
                        visit(start, patient=other_patient, finished_source=True)):
            foreign_source = Form057CourseEvent.objects.get(version__encounter=foreign)
            denied = save(closing, [{**closure, "source_id": foreign_source.pk}], str(uuid4()))
            self.assertEqual(denied.status_code, 403, denied.data)
        closing.refresh_from_db()
        self.assertEqual(closing.revision, 1)

        for encounter in (closing, competing):
            saved = save(encounter, [closure], f"proposed-course-closure-{encounter.pk}")
            self.assertEqual(saved.status_code, 200, saved.data)
        period = {"date_from": "2026-12-01", "date_to": "2026-12-02"}
        preview = self.request(**period).json()
        self.assertNotIn("courses", preview)
        completed = complete(closing, "finish-course")
        self.assertEqual(completed.status_code, 200, completed.data)
        self.assertTrue(complete(closing, "finish-course").data["replayed"])
        duplicate = complete(competing, "second-closure")
        self.assertEqual(duplicate.status_code, 409, duplicate.data)
        competing.refresh_from_db()
        self.assertEqual(competing.state, "draft")
        self.assertEqual(api.get(f"/api/medical/encounters/{competing.pk}/form-057-course-sources/", scope).json()["results"], [])

        current = self.request(**period).json()
        expected = [{"graph": graph, "total": int(graph == 25)} for graph in range(21, 29)]
        self.assertEqual([{k: row[k] for k in ("graph", "total")} for row in current["courses"]["totals"]], expected)
        self.assertEqual(current["courses"]["days"], [{"date": "2026-12-01", "counts": current["courses"]["totals"]}])
        self.assertNotIn("courses", self.request(date_from="2026-11-28", date_to="2026-11-30").json())
        self.assertNotIn(outcome, str(current))
        self.assertEqual(self.request(branch_id=self.second.pk, **period).status_code, 403)
        save_url = "/api/medical/records/form-057-save/"
        payload = {"business_id": self.business.pk, **period}
        self.assertEqual(api.post(save_url, {**payload, "snapshot": preview["snapshot"]}, format="json").status_code, 409)
        saved = api.post(save_url, {**payload, "snapshot": current["snapshot"]}, format="json")
        self.assertEqual(saved.status_code, 201, saved.data)
        pdf_url = "/api/medical/records/form-057-pdf/"
        pdf_payload = {"business_id": self.business.pk, "draft_id": saved.data["id"]}
        pdf = api.post(pdf_url, pdf_payload, format="json")
        self.assertEqual(pdf.status_code, 200)
        self.assertTrue(pdf.content.startswith(b"%PDF-"))
        self.assertEqual(api.post(pdf_url, pdf_payload, format="json").content, pdf.content)

        course_event = Form057CourseEvent.objects.select_related("version").get(version_id=completed.data["version_id"])
        Form057CourseEvent.objects.filter(pk=course_event.pk).update(position=1)
        with self.assertRaises(MedicalDataUnavailable):
            read_encounter_revision(course_event.version)
        self.assignment.branches.remove(self.first)
        import_employee_fixtures()
        self.assertEqual(api.post(pdf_url, pdf_payload, format="json").status_code, 403)

    def test_course_categories_map_to_graphs_for_same_visit_completion(self):
        instant = datetime(2026, 11, 26, 9, tzinfo=timezone.utc)
        categories = ["catarrhal_gingivitis", "hypertrophic_gingivitis", "ulcerative_gingivitis",
                      "mild_periodontitis", "moderate_periodontitis", "severe_periodontitis",
                      "periodontosis", "mucosal_disease"]
        version, _ = open_primary_encounter(actor=self.doctor, business_id=self.business.pk,
            patient_id=self.patient.pk, record_id=self.record.pk, appointment_id=self.appointment.pk,
            expected_patient_revision=1, expected_appointment_updated_at=self.appointment.updated_at,
            idempotency_key="all-course-graphs", content={"form_057_courses": [
                {"state": "completed_here", "category": category, "outcome": "Synthetic outcome"}
                for category in categories]})
        self.assertNotIn("courses", self.request().json())
        MedicalEncounter.objects.filter(pk=version.encounter_id).update(
            state="finalized", started_at=instant, ended_at=instant, finalized_at=instant, finalized_by=self.doctor)
        Appointment.objects.filter(pk=self.appointment.pk).update(status="completed")
        self.assertEqual(self.request().json()["courses"]["totals"], [
            {"graph": number, "category": category, "total": 1} for number, category in enumerate(categories, 21)])

    def test_orthodontic_visits_and_first_enrollment_use_confirmed_facts(self):
        RolePermission.objects.create(business_role=self.role, resource="medical_documents", action="create", scope="own")
        import_employee_fixtures()
        api = APIClient()
        api.force_authenticate(self.doctor)
        scope = {"business_id": self.business.pk, "patient_id": self.patient.pk}
        clinical = dict.fromkeys(COMPLETION_CLINICAL_FIELDS, "Synthetic orthodontic exam")
        # 21:00 UTC is the next calendar day in the clinic. The repeat visit
        # is on the patient's 15th birthday.
        first_day = datetime(2026, 11, 30, 21, tzinfo=timezone.utc)
        repeat_day = first_day + timedelta(days=1)
        MedicalRoleAssignment.objects.filter(pk=self.assignment.pk).update(granted_at=first_day - timedelta(days=2))
        import_employee_fixtures()
        PatientProfile.objects.filter(pk=self.patient.pk).update(verified_at=first_day - timedelta(days=2))
        participation = TreatmentParticipation.objects.create(patient=self.patient, member=self.member,
            branch=self.first, proposed_by=self.owner, state="active",
            proposed_at=first_day - timedelta(days=1), accepted_at=first_day - timedelta(days=1))

        def demographics(patient, birth, settlement="city"):
            patient.demographics_encrypted = encrypt_medical_value(
                json.dumps({"date_of_birth": birth, "settlement_type": settlement}), business_id=self.business.pk,
                subject_id=patient.client_id, purpose="demographics")
            patient.save(update_fields=["demographics_encrypted"])

        def new_patient(name, birth):
            client = Client.objects.create(business=self.business, full_name=name)
            patient = PatientProfile.objects.create(business=self.business, client=client, created_by=self.owner)
            demographics(patient, birth)
            return patient

        def visit(moment, *, patient=self.patient, branch=self.first, finalized=False, residence=None):
            appointment = Appointment.objects.create(business=self.business, branch=branch, client=patient.client,
                resource=self.appointment.resource, service=self.appointment.service,
                start_at=moment, end_at=moment + timedelta(minutes=20))
            record, _ = DentalMedicalRecord.objects.get_or_create(business=self.business, patient=patient,
                state="active", defaults={"number": str(uuid4()), "opened_by": self.doctor})
            encounter = MedicalEncounter.objects.create(business=self.business, branch=branch, appointment=appointment,
                patient=patient, record=record, primary_clinician=self.member, started_at=moment)
            append_encounter_revision(encounter=encounter, author=self.doctor, content={
                **clinical, **({"form_057_orthodontics": {"residence": residence}} if residence else {})})
            if finalized:
                MedicalEncounter.objects.filter(pk=encounter.pk).update(state="finalized",
                    ended_at=appointment.end_at, finalized_at=appointment.end_at, finalized_by=self.doctor)
                Appointment.objects.filter(pk=appointment.pk).update(status="completed")
            return encounter

        def post(encounter, action, key, **payload):
            return api.post(f"/api/medical/encounters/{encounter.pk}/{action}/",
                {**scope, **payload}, format="json", HTTP_IDEMPOTENCY_KEY=key)

        def save(encounter, orthodontics, *, revision=1):
            return post(encounter, "draft", str(uuid4()), expected_revision=revision,
                content={**clinical, "form_057_orthodontics": orthodontics})

        def complete(encounter, key, *, revision=2, stale=False):
            expected = encounter.appointment.updated_at - (timedelta(days=1) if stale else timedelta())
            with patch("apps.medical.encounter_completion.timezone.now",
                       return_value=encounter.started_at + timedelta(minutes=30)):
                return post(encounter, "complete", key, expected_revision=revision,
                    expected_appointment_updated_at=expected.isoformat(), participation_id=participation.pk)

        demographics(self.patient, "2011-12-02")
        first = visit(first_day)
        repeat = visit(repeat_day)
        enrollment = {"residence": "city", "enroll": True}
        api.force_authenticate(ungranted_employee(self.business))
        self.assertEqual(save(first, enrollment).status_code, 403)
        api.force_authenticate(self.doctor)
        for invalid in ({"enroll": True}, {"residence": "suburb"}, {"residence": "city", "enroll": 1}):
            response = save(first, invalid)
            self.assertEqual(response.status_code, 400, response.data)
        for encounter in (first, repeat):
            response = save(encounter, enrollment)
            self.assertEqual(response.status_code, 200, response.data)
        period = {"date_from": "2026-12-01", "date_to": "2026-12-02"}
        draft_snapshot = self.request(**period).json()["snapshot"]
        self.assertNotIn("orthodontics", self.request(**period).json())

        rejected = complete(first, "ortho-stale-appointment", stale=True)
        self.assertEqual(rejected.status_code, 409, rejected.data)
        self.assertFalse(Form057OrthodonticEnrollment.objects.exists())
        first.refresh_from_db()
        self.assertEqual(first.state, "draft")
        completed = complete(first, "ortho-first-enrollment")
        self.assertEqual(completed.status_code, 200, completed.data)
        self.assertEqual(Form057OrthodonticEnrollment.objects.get(patient=self.patient).version_id,
                         completed.data["version_id"])
        self.assertTrue(complete(first, "ortho-first-enrollment").data["replayed"])
        duplicate = complete(repeat, "ortho-duplicate")
        self.assertEqual(duplicate.status_code, 409, duplicate.data)
        self.assertEqual(duplicate.data["errors"], {"form_057_orthodontics": "enrollment_unavailable"})
        repeat.refresh_from_db()
        self.assertEqual(repeat.state, "draft")

        self.assertEqual(save(repeat, {"residence": "city"}, revision=2).status_code, 200)
        self.assertEqual(complete(repeat, "ortho-repeat-visit", revision=3).status_code, 200)
        rural = new_patient("Synthetic rural child", "2016-03-10")
        unknown = new_patient("Synthetic unknown age", "")
        visit(repeat_day + timedelta(hours=1), patient=rural, residence="village", finalized=True)
        visit(repeat_day + timedelta(hours=2), patient=unknown, residence="unknown", finalized=True)
        visit(repeat_day + timedelta(hours=3), finalized=True)
        visit(repeat_day + timedelta(hours=4), branch=self.second, residence="city", finalized=True)
        # Residence must remain as confirmed in the examination, even if the
        # current profile has moved to a different type of locality.
        demographics(self.patient, "2011-12-02", settlement="village")

        report = self.request(**period).json()
        self.assertEqual(report["total_visits"], 5)
        self.assertEqual(report["orthodontics"]["totals"], {
            "visits": 4, "city": 2, "city_children": 1, "village": 1, "village_children": 1,
            "enrolled": 1, "enrolled_children": 1, "unknown_residence": 1, "unknown_age": 1,
            "unknown_enrollment_age": 0,
        })
        self.assertEqual([(row["date"], row["visits"], row["city_children"], row["enrolled"])
            for row in report["orthodontics"]["days"]], [("2026-12-01", 1, 1, 1), ("2026-12-02", 3, 0, 0)])
        self.assertNotIn("orthodontics", self.request(date_from="2026-11-30", date_to="2026-11-30").json())
        self.assertEqual(self.request(actor=ungranted_employee(self.business), **period).status_code, 403)
        self.assertEqual(self.request(branch_id=self.second.pk, **period).status_code, 403)
        other_clinic = Business.objects.create(owner=self.owner, name="Synthetic foreign orthodontics clinic")
        self.assertEqual(self.request(business_id=other_clinic.pk, **period).status_code, 403)

        save_url = "/api/medical/records/form-057-save/"
        draft = {"business_id": self.business.pk, **period, "snapshot": report["snapshot"]}
        self.assertEqual(api.post(save_url, {**draft, "snapshot": draft_snapshot}, format="json").status_code, 409)
        saved = api.post(save_url, draft, format="json")
        self.assertEqual(saved.status_code, 201, saved.data)
        pdf_url = "/api/medical/records/form-057-pdf/"
        file = {"business_id": self.business.pk, "draft_id": saved.data["id"]}
        pdf = api.post(pdf_url, file, format="json")
        self.assertEqual(pdf.status_code, 200)
        self.assertTrue(pdf.content.startswith(b"%PDF-"))
        self.assertEqual(api.post(pdf_url, file, format="json").content, pdf.content)
        self.assignment.branches.remove(self.first)
        import_employee_fixtures()
        self.assertEqual(api.post(pdf_url, file, format="json").status_code, 403)

    def test_orthodontic_installations_count_completed_units_and_exclude_plans(self):
        RolePermission.objects.create(business_role=self.role, resource="medical_documents", action="create", scope="own")
        import_employee_fixtures()
        api = APIClient()
        api.force_authenticate(self.doctor)
        scope = {"business_id": self.business.pk, "patient_id": self.patient.pk}
        profile = {"form_057_orthodontics": {"residence": "unknown"}}
        plan = {"plan_steps": [{"id": str(uuid4()), "description": "План: установить ещё 99 аппаратов и 99 протезов"}]}
        start = datetime(2026, 11, 25, 21, tzinfo=timezone.utc)

        def item(kind, quantity, orthopedic=None):
            value = {"kind": kind, "quantity": quantity}
            if orthopedic is not None:
                value["orthopedic"] = orthopedic
            return {"id": str(uuid4()), "service_name": "Synthetic installation",
                    "teeth": [11, 12], "duration_minutes": 20, "description": "Private synthetic work description",
                    "orthodontic_installation": value}

        def new_visit(offset, content, *, hour=0, branch=self.first, finalize=True):
            moment = start + timedelta(days=offset, hours=hour)
            appointment = Appointment.objects.create(business=self.business, branch=branch,
                client=self.patient.client, service=self.appointment.service,
                resource=self.appointment.resource, start_at=moment, end_at=moment + timedelta(minutes=30))
            encounter = MedicalEncounter.objects.create(business=self.business, branch=branch,
                appointment=appointment, patient=self.patient, record=self.record, primary_clinician=self.member,
                started_at=moment)
            append_encounter_revision(encounter=encounter, author=self.doctor, content=content)
            if finalize:
                finish(encounter)
            return encounter

        def finish(encounter):
            end = encounter.appointment.end_at
            MedicalEncounter.objects.filter(pk=encounter.pk).update(state="finalized",
                ended_at=end, finalized_at=end, finalized_by=self.doctor)
            Appointment.objects.filter(pk=encounter.appointment_id).update(status="completed")

        def save(encounter, key, content, *, revision=1):
            return api.post(f"/api/medical/encounters/{encounter.pk}/draft/",
                            {**scope, "expected_revision": revision, "content": content},
                            format="json", HTTP_IDEMPOTENCY_KEY=key)

        work = [item("fixed_mechanical", 1), item("fixed_functional", 2), item("removable_mechanical", 3),
                item("removable_functional", 4), item("combined", 5), item("fixed_prosthesis", 6, "yes"),
                item("removable_prosthesis", 7, "no")]
        first = new_visit(0, profile, finalize=False)
        invalid_items = [item("unknown", 1), item("combined", 0), item("combined", True), item("combined", 1.5),
                         item("fixed_mechanical", 3, "yes"), item("fixed_prosthesis", 3),
                         item("fixed_mechanical", 1) | {"surgery": {"kind": "operation", "urgency": "planned"}},
                         item("fixed_mechanical", 1) | {"filling_indication": "pulpitis"}]
        for invalid in invalid_items:
            self.assertEqual(save(first, str(uuid4()), {**profile, "procedure_items": [invalid]}).status_code, 400)
        self.assertEqual(save(first, "wrong-visit-profile", {"procedure_items": work}).status_code, 400)
        typed_plan = {**profile, "plan_steps": [plan["plan_steps"][0] | {
            "orthodontic_installation": work[0]["orthodontic_installation"]}]}
        self.assertEqual(save(first, "plan-cannot-confirm-installation", typed_plan).status_code, 400)
        api.force_authenticate(self.owner)
        self.assertEqual(save(first, "denied-ortho-work", {**profile, "procedure_items": work}).status_code, 403)
        api.force_authenticate(self.doctor)
        earlier = save(first, "initial-ortho-work", {**profile, "procedure_items": [item("combined", 42)]})
        self.assertEqual(earlier.status_code, 200, earlier.data)
        content = {**profile, **plan, "procedure_items": work}
        saved = save(first, "latest-ortho-work", content, revision=2)
        self.assertEqual(saved.status_code, 200, saved.data)
        self.assertTrue(save(first, "latest-ortho-work", content, revision=2).data["replayed"])
        period = {"date_from": "2026-11-26", "date_to": "2026-11-29"}
        self.assertNotIn("orthodontics", self.request(**period).json())
        finish(first)

        new_visit(1, {**profile, **plan})
        new_visit(2, {**profile, "procedure_items": [item("combined", 88)]}, finalize=False)
        new_visit(3, {**profile, "procedure_items": [item("combined", 77)]}, branch=self.second)
        initial = self.request(**period).json()
        self.assertEqual(initial["orthodontics"]["totals"]["visits"], 2)
        self.assertEqual([row["date"] for row in initial["orthodontics"]["work"]["days"]], ["2026-11-26"])
        counts = initial["orthodontics"]["work"]["totals"]
        self.assertEqual([row["graph"] for row in counts["counts"]], list(range(9, 17)))
        self.assertEqual([row["total"] for row in counts["counts"]], [1, 2, 3, 4, 5, 6, 7, 6])
        self.assertEqual(counts["unknown_orthopedic"], 0)
        self.assertNotIn("Private synthetic work description", str(initial))
        self.assertEqual(self.request(branch_id=self.second.pk, **period).status_code, 403)
        foreign = Business.objects.create(owner=self.owner, name="Synthetic foreign orthodontics work clinic")
        self.assertEqual(self.request(business_id=foreign.pk, **period).status_code, 403)

        def draft(action, **body):
            return api.post(f"/api/medical/records/form-057-{action}/",
                {"business_id": self.business.pk, **body}, format="json")

        stored = draft("save", **period, snapshot=initial["snapshot"])
        self.assertEqual(stored.status_code, 201, stored.data)
        file = {"draft_id": stored.data["id"]}
        original = draft("pdf", **file)
        self.assertEqual(original.status_code, 200)
        self.assertTrue(original.content.startswith(b"%PDF-"))
        new_visit(2, {**profile, "procedure_items": [
            item("removable_prosthesis", 2, "yes"), item("removable_prosthesis", 3, "unknown")]}, hour=1)
        current = self.request(**period).json()["orthodontics"]["work"]
        self.assertEqual([row["date"] for row in current["days"]], ["2026-11-26", "2026-11-28"])
        self.assertEqual([row["total"] for row in current["totals"]["counts"]], [1, 2, 3, 4, 5, 6, 12, 8])
        self.assertEqual(current["totals"]["unknown_orthopedic"], 3)
        self.assertEqual(draft("save", **period, snapshot=initial["snapshot"]).status_code, 409)
        self.assertEqual(draft("pdf", **file).content, original.content)
        self.assignment.branches.remove(self.first)
        import_employee_fixtures()
        self.assertEqual(draft("pdf", **file).status_code, 403)

    def test_orthodontic_completion_counts_people_and_never_infers_from_installation(self):
        RolePermission.objects.create(business_role=self.role, resource="medical_documents", action="create", scope="own")
        import_employee_fixtures()
        api = APIClient()
        api.force_authenticate(self.doctor)
        scope = {"business_id": self.business.pk, "patient_id": self.patient.pk}
        clinical = dict.fromkeys(COMPLETION_CLINICAL_FIELDS, "Synthetic exam")
        start = datetime(2026, 11, 25, 21, tzinfo=timezone.utc)
        period = {"date_from": "2026-11-26", "date_to": "2026-11-29"}
        outcome = "Private synthetic orthodontic outcome"
        profile = {"residence": "unknown"}
        MedicalRoleAssignment.objects.filter(pk=self.assignment.pk).update(granted_at=start - timedelta(days=2))
        import_employee_fixtures()
        PatientProfile.objects.filter(pk=self.patient.pk).update(verified_at=start - timedelta(days=2))
        participation = TreatmentParticipation.objects.create(patient=self.patient, member=self.member,
            branch=self.first, proposed_by=self.owner, state="active",
            proposed_at=start - timedelta(days=1), accepted_at=start - timedelta(days=1))

        def with_completion(*categories):
            return {**profile, "completion": {"anomalies": list(categories), "outcome": outcome}}

        def visit(offset, *, patient=self.patient, branch=self.first, orthodontics=profile, items=(), finalize=True, hour=0):
            moment = start + timedelta(days=offset, hours=hour)
            appointment = Appointment.objects.create(business=self.business, branch=branch, client=patient.client,
                resource=self.appointment.resource, service=self.appointment.service, booked_price="950000.00",
                start_at=moment, end_at=moment + timedelta(minutes=20))
            record, _ = DentalMedicalRecord.objects.get_or_create(business=self.business, patient=patient,
                state="active", defaults={"number": str(uuid4()), "opened_by": self.doctor})
            encounter = MedicalEncounter.objects.create(business=self.business, branch=branch,
                appointment=appointment, patient=patient, record=record, primary_clinician=self.member, started_at=moment)
            append_encounter_revision(encounter=encounter, author=self.doctor, content={
                **clinical, "form_057_orthodontics": orthodontics, "procedure_items": list(items)})
            if finalize:
                MedicalEncounter.objects.filter(pk=encounter.pk).update(state="finalized",
                    ended_at=appointment.end_at, finalized_at=appointment.end_at, finalized_by=self.doctor)
                Appointment.objects.filter(pk=appointment.pk).update(status="completed")
            return encounter

        def post(encounter, action, key, **payload):
            return api.post(f"/api/medical/encounters/{encounter.pk}/{action}/",
                {**scope, **payload}, format="json", HTTP_IDEMPOTENCY_KEY=key)

        def draft(action, **payload):
            return api.post(f"/api/medical/records/form-057-{action}/",
                {"business_id": self.business.pk, **payload}, format="json")

        equipment = {"id": str(uuid4()), "service_name": "Synthetic fitted appliance", "teeth": [11, 21],
            "duration_minutes": 30, "description": "Synthetic work",
            "orthodontic_installation": {"kind": "fixed_mechanical", "quantity": 2}}
        visit(0, items=[equipment])
        initial = self.request(**period).json()
        self.assertEqual(initial["orthodontics"]["work"]["totals"]["counts"][0], {"graph": 9, "total": 2})
        self.assertNotIn("completion", initial["orthodontics"])
        self.assertIsNone(initial["orthodontics"]["cost_total"])
        stored = draft("save", **period, snapshot=initial["snapshot"])
        self.assertEqual(stored.status_code, 201, stored.data)
        pdf_id = {"draft_id": stored.data["id"]}
        original = draft("pdf", **pdf_id)
        self.assertEqual(original.status_code, 200)

        closing = visit(1, finalize=False)

        def save(value, key):
            return post(closing, "draft", key, expected_revision=1,
                content={**clinical, "form_057_orthodontics": value})

        confirmed = with_completion("sagittal_bite", "individual_teeth")
        for invalid in (with_completion(), with_completion("unknown"), with_completion("dental_arches", "dental_arches"),
                        {**confirmed, "completion": {"anomalies": ["sagittal_bite"], "outcome": " "}},
                        {**confirmed, "cost_total": 100}):
            self.assertEqual(save(invalid, str(uuid4())).status_code, 400)
        api.force_authenticate(ungranted_employee(self.business))
        self.assertEqual(save(confirmed, "deny-orthodontic-completion").status_code, 403)
        api.force_authenticate(self.doctor)
        saved = save(confirmed, "save-orthodontic-completion")
        self.assertEqual(saved.status_code, 200, saved.data)
        self.assertTrue(save(confirmed, "save-orthodontic-completion").data["replayed"])
        self.assertNotIn("completion", self.request(**period).json()["orthodontics"])
        with patch("apps.medical.encounter_completion.timezone.now", return_value=closing.appointment.end_at):
            done = post(closing, "complete", "finish-orthodontic-treatment", expected_revision=2,
                expected_appointment_updated_at=closing.appointment.updated_at.isoformat(), participation_id=participation.pk)
        self.assertEqual(done.status_code, 200, done.data)
        self.assertEqual(self.request(**period).json()["orthodontics"]["completion"]["totals"][0], {"graph": 17, "total": 1})

        visit(2, orthodontics=with_completion("individual_teeth", "dental_arches", "transverse_bite"))
        second_client = Client.objects.create(business=self.business, full_name="Second synthetic orthodontics patient")
        second_patient = PatientProfile.objects.create(business=self.business, client=second_client, created_by=self.owner)
        visit(2, hour=1, patient=second_patient, orthodontics=with_completion("sagittal_bite", "vertical_bite"))
        visit(3)  # A routine return visit does not confirm treatment completion.
        visit(3, hour=1, branch=self.second, orthodontics=with_completion("vertical_bite"))
        report = self.request(**period).json()
        ortho = report["orthodontics"]
        self.assertEqual([row["total"] for row in ortho["completion"]["totals"]], [2, 1, 1, 2, 1, 1])
        self.assertEqual([(row["date"], [count["total"] for count in row["counts"]]) for row in ortho["completion"]["days"]],
            [("2026-11-27", [1, 1, 0, 1, 0, 0]), ("2026-11-28", [1, 0, 1, 1, 1, 1])])
        self.assertEqual(ortho["work"], initial["orthodontics"]["work"])
        self.assertIsNone(ortho["cost_total"])
        self.assertNotIn(outcome, str(report))
        self.assertNotIn("950000", str(report))
        self.assertEqual(self.request(branch_id=self.second.pk, **period).status_code, 403)
        foreign = Business.objects.create(owner=self.owner, name="Foreign synthetic orthodontic outcomes clinic")
        self.assertEqual(self.request(business_id=foreign.pk, **period).status_code, 403)
        self.assertEqual(draft("save", **period, snapshot=initial["snapshot"]).status_code, 409)
        updated = draft("save", **period, snapshot=report["snapshot"])
        self.assertEqual(updated.status_code, 201, updated.data)
        self.assertNotEqual(updated.data["id"], pdf_id["draft_id"])
        self.assertEqual(draft("pdf", **pdf_id).content, original.content)
        self.assignment.branches.remove(self.first)
        import_employee_fixtures()
        self.assertEqual(draft("pdf", draft_id=updated.data["id"]).status_code, 403)

    def test_prosthetic_sheet_counts_visits_and_confirmed_natural_tooth_placements(self):
        for resource, action in (("appointments", "update"), ("medical_documents", "create")):
            RolePermission.objects.get_or_create(business_role=self.role, resource=resource, action=action,
                defaults={"scope": "own"})
            import_employee_fixtures()
        self.member.business_role = self.role
        self.member.save(update_fields=["business_role"])
        start = datetime(2026, 11, 25, 21, tzinfo=timezone.utc)
        MedicalRoleAssignment.objects.filter(pk=self.assignment.pk).update(granted_at=start - timedelta(days=2))
        import_employee_fixtures()
        PatientProfile.objects.filter(pk=self.patient.pk).update(verified_at=start - timedelta(days=2))
        participation = TreatmentParticipation.objects.create(patient=self.patient, member=self.member,
            branch=self.first, proposed_by=self.owner, state="active",
            proposed_at=start - timedelta(days=1), accepted_at=start - timedelta(days=1))
        api = APIClient()
        api.force_authenticate(self.doctor)
        scope = {"business_id": self.business.pk, "patient_id": self.patient.pk}
        clinical = dict.fromkeys(COMPLETION_CLINICAL_FIELDS, "Private synthetic clinical notes")
        period = {"date_from": "2026-11-26", "date_to": "2026-11-30"}

        def fixture(offset, residence=None, *, branch=self.first, finalized=True):
            moment = start + timedelta(days=offset)
            end = moment + timedelta(minutes=30)
            appt = Appointment.objects.create(business=self.business, branch=branch, client=self.patient.client,
                resource=self.appointment.resource, service=self.appointment.service, start_at=moment, end_at=end,
                status=Appointment.Statuses.COMPLETED if finalized else Appointment.Statuses.CREATED)
            encounter = MedicalEncounter.objects.create(business=self.business, branch=branch, appointment=appt,
                patient=self.patient, record=self.record, primary_clinician=self.member, started_at=moment,
                **({"state": "finalized", "ended_at": end, "finalized_at": end, "finalized_by": self.doctor}
                   if finalized else {}))
            append_encounter_revision(encounter=encounter, author=self.doctor, content={
                **clinical, **({"form_057_prosthetics": {"residence": residence}} if residence else {}),
                "plan_steps": [{"id": str(uuid4()), "description": "Plan for 99 crowns"}],
            })
            return encounter

        def position(kind, *teeth):
            return {"id": str(uuid4()), "service_name": "Synthetic placement", "teeth": list(teeth),
                "description": "Private synthetic crown detail", "duration_minutes": 20,
                **({"prosthetic_placement": {"kind": kind}} if kind else {})}

        def post(encounter, action, key, **payload):
            return api.post(f"/api/medical/encounters/{encounter.pk}/{action}/", {**scope, **payload},
                format="json", HTTP_IDEMPOTENCY_KEY=key)

        def document(action, **payload):
            return api.post(f"/api/medical/records/form-057-{action}/",
                {"business_id": self.business.pk, **payload}, format="json")

        fixture(0, "out_of_town")
        fixture(1, "unknown")
        fixture(2, "out_of_town", branch=self.second)
        fixture(3)
        encounter = fixture(4, finalized=False)
        items = [position("ceramic", 11, 21), position("stamped", 23), position("cast", 24),
                 position("metal", 25), position("plastic", 26), position("veneer", 27),
                 position("other_crown", 28), position(None, 31)]
        profile = {"residence": "out_of_town"}

        def save(key, body):
            return post(encounter, "draft", key, expected_revision=1, content=body)

        draft = {**clinical, "form_057_prosthetics": profile, "procedure_items": items}
        for invalid in (
            {**clinical, "procedure_items": items},
            {**draft, "form_057_prosthetics": {"residence": "guessed"}},
            {**draft, "procedure_items": [position("ceramic")]},
            {**draft, "procedure_items": [position("implant", 11)]},
            {**draft, "procedure_items": [position("veneer", 11), position("ceramic", 11)]},
            {**draft, "procedure_items": [position("ceramic", 11) | {"filling_indication": "pulpitis"}]},
            {**draft, "procedure_items": [position("ceramic", 11) | {"prosthetic_placement": {"kind": "ceramic", "quantity": 2}}]},
        ):
            response = save(str(uuid4()), invalid)
            self.assertEqual(response.status_code, 400, response.data)
        api.force_authenticate(ungranted_employee(self.business))
        self.assertEqual(save("deny-prosthetics", draft).status_code, 403)
        api.force_authenticate(self.doctor)
        saved = save("save-prosthetics", draft)
        self.assertEqual(saved.status_code, 200, saved.data)
        self.assertTrue(save("save-prosthetics", draft).data["replayed"])
        self.assertEqual(read_encounter_revision(encounter.clinical_revisions.get(pk=saved.data["version_id"]))["content"],
                         draft)
        initial = self.request(**period).json()
        self.assertEqual([row["total"] for row in initial["prosthetics"]["totals"]["counts"]],
                         [2, 1, 0, None, 0, 0, 0, 0, 0])
        old_save = document("save", **period, snapshot=initial["snapshot"])
        self.assertEqual(old_save.status_code, 201, old_save.data)
        old_doc = {"draft_id": old_save.data["id"]}
        original = document("pdf", **old_doc).content
        with patch("apps.medical.encounter_completion.timezone.now", return_value=encounter.appointment.end_at):
            completed = post(encounter, "complete", "finish-prosthetics", expected_revision=saved.data["revision"],
                expected_appointment_updated_at=encounter.appointment.updated_at.isoformat(),
                participation_id=participation.pk)
        self.assertEqual(completed.status_code, 200, completed.data)
        report = self.request(**period).json()
        data = report["prosthetics"]
        self.assertEqual([row["date"] for row in data["days"]], ["2026-11-26", "2026-11-27", "2026-11-30"])
        self.assertEqual([row["total"] for row in data["totals"]["counts"]], [3, 2, 7, None, 1, 1, 1, 1, 2])
        self.assertEqual(data["totals"]["unknown_residence"], 1)
        self.assertEqual(data["totals"]["metal_without_subtype"], 1)
        self.assertNotIn("Private synthetic", str(report))
        self.assertEqual(self.request(branch_id=self.second.pk, **period).status_code, 403)
        foreign = Business.objects.create(owner=self.owner, name="Foreign synthetic prosthetic clinic")
        self.assertEqual(self.request(business_id=foreign.pk, **period).status_code, 403)
        self.assertEqual(document("save", **period, snapshot=initial["snapshot"]).status_code, 409)
        new_save = document("save", **period, snapshot=report["snapshot"])
        self.assertEqual(new_save.status_code, 201, new_save.data)
        pdf = document("pdf", draft_id=new_save.data["id"])
        self.assertEqual(pdf.status_code, 200)
        appendix = PdfReader(BytesIO(pdf.content)).pages[-1].extract_text()
        self.assertIn("Ведомость стоматолога-ортопеда", appendix)
        self.assertIn("Металлических коронок без подтипа: 1", appendix)
        self.assertNotIn("Private synthetic", appendix)
        self.assertEqual(document("pdf", **old_doc).content, original)
        self.assignment.branches.remove(self.first)
        import_employee_fixtures()
        self.assertEqual(document("pdf", draft_id=new_save.data["id"]).status_code, 403)

    def test_prosthetic_implant_crowns_and_bridges_use_distinct_units(self):
        RolePermission.objects.create(business_role=self.role, resource="medical_documents", action="create", scope="own")
        import_employee_fixtures()
        api = APIClient()
        api.force_authenticate(self.doctor)
        scope = {"business_id": self.business.pk, "patient_id": self.patient.pk}
        start = datetime(2026, 11, 25, 21, tzinfo=timezone.utc)
        period = {"date_from": "2026-11-26", "date_to": "2026-11-29"}
        clinical = dict.fromkeys(COMPLETION_CLINICAL_FIELDS, "Private synthetic exam")
        profile = {"form_057_prosthetics": {"residence": "local"}}
        MedicalRoleAssignment.objects.filter(pk=self.assignment.pk).update(granted_at=start - timedelta(days=2))
        import_employee_fixtures()
        PatientProfile.objects.filter(pk=self.patient.pk).update(verified_at=start - timedelta(days=2))
        participation = TreatmentParticipation.objects.create(patient=self.patient, member=self.member,
            branch=self.first, proposed_by=self.owner, state="active",
            proposed_at=start - timedelta(days=1), accepted_at=start - timedelta(days=1))

        def visit(offset, items=(), *, branch=self.first, finalized=True):
            moment = start + timedelta(days=offset)
            end = moment + timedelta(minutes=30)
            appointment = Appointment.objects.create(business=self.business, branch=branch, client=self.patient.client,
                resource=self.appointment.resource, service=self.appointment.service, start_at=moment, end_at=end,
                status=Appointment.Statuses.COMPLETED if finalized else Appointment.Statuses.CREATED)
            encounter = MedicalEncounter.objects.create(business=self.business, branch=branch, appointment=appointment,
                patient=self.patient, record=self.record, primary_clinician=self.member, started_at=moment,
                **({"state": "finalized", "ended_at": end, "finalized_at": end, "finalized_by": self.doctor}
                   if finalized else {}))
            append_encounter_revision(encounter=encounter, author=self.doctor, content={
                **clinical, **profile, "procedure_items": list(items),
                "plan_steps": [{"id": str(uuid4()), "description": "Planned 99 implant crowns and 99 bridges"}],
            })
            return encounter

        def position(teeth, placement=None, **metadata):
            return {"id": str(uuid4()), "service_name": "Private synthetic work", "teeth": list(teeth),
                "description": "", "duration_minutes": 20, **metadata,
                **({"prosthetic_placement": placement} if placement else {})}

        def implants(material, *teeth):
            return position(teeth, {"kind": "implant_crown", "material": material})

        def bridge(*units):
            return position([tooth for tooth, _ in units], {"kind": "bridge",
                "units": [{"tooth": tooth, "material": material} for tooth, material in units]})

        def document(action, **payload):
            return api.post(f"/api/medical/records/form-057-{action}/",
                {"business_id": self.business.pk, **payload}, format="json")

        visit(0, [position([16], {"kind": "ceramic"}), position([17], surgery={"kind": "implantation", "implant_count": 1})])
        encounter = visit(1, finalized=False)
        visit(2)  # This follow-up has a plan and no performed prosthetic work.
        visit(3, [implants("zirconia", 17)], branch=self.second)
        context = f"/api/medical/encounters/{encounter.pk}"
        pieces = [implants("metal_ceramic", 11, 12), implants("zirconia", 13), implants("all_ceramic", 14),
                  implants("unknown", 15), bridge((21, "metal_ceramic"), (22, "all_ceramic"), (23, "cast_metal")),
                  bridge((31, "zirconia"), (32, "unknown"), (33, "metal_ceramic"))]

        def save(key, items):
            return api.post(f"{context}/draft/", {**scope, "expected_revision": 1,
                "content": {**clinical, **profile, "procedure_items": items}}, format="json", HTTP_IDEMPOTENCY_KEY=key)

        for invalid in (implants("cast_metal", 11), implants("zirconia"), bridge((21, "metal_ceramic")),
                        {**bridge((21, "metal_ceramic"), (22, "unknown")), "teeth": [21, 23]},
                        {**bridge((21, "metal_ceramic"), (21, "unknown")), "teeth": [21, 22]},
                        pieces[-1] | {"surgery": {"kind": "implantation", "implant_count": 3}}):
            response = save(str(uuid4()), [invalid])
            self.assertEqual(response.status_code, 400, response.data)
        self.assertEqual(save("duplicate-crown-and-bridge",
            [implants("metal_ceramic", 21), pieces[-2]]).status_code, 400)
        api.force_authenticate(ungranted_employee(self.business))
        self.assertEqual(save("prosthetic-owner-denied", pieces).status_code, 403)
        api.force_authenticate(self.doctor)
        initial = self.request(**period).json()
        old_save = document("save", **period, snapshot=initial["snapshot"])
        self.assertEqual(old_save.status_code, 201, old_save.data)
        old_pdf = document("pdf", draft_id=old_save.data["id"]).content
        saved = save("prosthetic-certified", pieces)
        self.assertEqual(saved.status_code, 200, saved.data)
        self.assertTrue(save("prosthetic-certified", pieces).data["replayed"])
        content = read_encounter_revision(encounter.clinical_revisions.get(pk=saved.data["version_id"]))["content"]
        self.assertEqual(content["procedure_items"], pieces)
        self.assertNotIn("implant_bridge", self.request(**period).json()["prosthetics"])
        with patch("apps.medical.encounter_completion.timezone.now", return_value=encounter.appointment.end_at):
            completed = api.post(f"{context}/complete/", {**scope, "expected_revision": saved.data["revision"],
                "expected_appointment_updated_at": encounter.appointment.updated_at.isoformat(),
                "participation_id": participation.pk}, format="json", HTTP_IDEMPOTENCY_KEY="prosthetic-finalize")
        self.assertEqual(completed.status_code, 200, completed.data)
        report = self.request(**period).json()
        prosthetics = report["prosthetics"]
        self.assertEqual(prosthetics["totals"]["counts"][2], {"graph": 4, "total": 1})
        work = prosthetics["implant_bridge"]
        expected = [5, 2, 1, 1, 2, None, None, 2, 1]
        self.assertEqual(work["totals"], {
            "counts": [{"graph": graph, "total": total} for graph, total in enumerate(expected, 11)],
            "bridge_units": 6, "unknown_implant_material": 1, "unknown_bridge_material": 1,
        })
        self.assertEqual([(row["date"], row["bridge_units"]) for row in work["days"]],
                         [("2026-11-26", 0), ("2026-11-27", 6), ("2026-11-28", 0)])
        self.assertNotIn("Private synthetic", str(report))
        self.assertEqual(self.request(branch_id=self.second.pk, **period).status_code, 403)
        foreign = Business.objects.create(owner=self.owner, name="Other synthetic prosthetic clinic")
        self.assertEqual(self.request(business_id=foreign.pk, **period).status_code, 403)
        self.assertEqual(document("save", **period, snapshot=initial["snapshot"]).status_code, 409)
        new = document("save", **period, snapshot=report["snapshot"])
        self.assertEqual(new.status_code, 201, new.data)
        pdf = document("pdf", draft_id=new.data["id"])
        self.assertEqual(pdf.status_code, 200)
        text = " ".join(page.extract_text() for page in PdfReader(BytesIO(pdf.content)).pages)
        self.assertIn("Графы 11–19", text)
        self.assertIn("Единиц в установленных мостах: 6", text)
        self.assertNotIn("Private synthetic", text)
        self.assertEqual(document("pdf", draft_id=old_save.data["id"]).content, old_pdf)
        self.assertEqual(document("pdf", draft_id=new.data["id"]).content, pdf.content)
        self.assignment.branches.remove(self.first)
        import_employee_fixtures()
        self.assertEqual(document("pdf", draft_id=new.data["id"]).status_code, 403)

    def test_prosthetic_delivery_counts_appliances_and_people_separately(self):
        RolePermission.objects.create(business_role=self.role, resource="medical_documents", action="create", scope="own")
        import_employee_fixtures()
        api = APIClient()
        api.force_authenticate(self.doctor)
        scope = {"business_id": self.business.pk, "patient_id": self.patient.pk}
        start = datetime(2026, 11, 25, 21, tzinfo=timezone.utc)
        period = {"date_from": "2026-11-26", "date_to": "2026-11-29"}
        clinical = dict.fromkeys(COMPLETION_CLINICAL_FIELDS, "Private synthetic exam")
        profile = {"form_057_prosthetics": {"residence": "local"}}
        basis = "Private confirmation of synthetic free delivery"
        free = {"funding": "free", "basis": basis}
        paid = {"funding": "paid"}
        unknown = {"funding": "unknown"}
        MedicalRoleAssignment.objects.filter(pk=self.assignment.pk).update(granted_at=start - timedelta(days=2))
        import_employee_fixtures()
        PatientProfile.objects.filter(pk=self.patient.pk).update(verified_at=start - timedelta(days=2))
        participation = TreatmentParticipation.objects.create(patient=self.patient, member=self.member,
            branch=self.first, proposed_by=self.owner, state="active",
            proposed_at=start - timedelta(days=1), accepted_at=start - timedelta(days=1))

        def visit(offset, items=(), *, patient=self.patient, branch=self.first, finalized=True):
            moment = start + timedelta(days=offset)
            end = moment + timedelta(minutes=30)
            appointment = Appointment.objects.create(business=self.business, branch=branch, client=patient.client,
                resource=self.appointment.resource, service=self.appointment.service, start_at=moment, end_at=end,
                booked_price="0.00", status=Appointment.Statuses.COMPLETED if finalized else Appointment.Statuses.CREATED)
            record, _ = DentalMedicalRecord.objects.get_or_create(business=self.business, patient=patient,
                state="active", defaults={"number": str(uuid4()), "opened_by": self.doctor})
            encounter = MedicalEncounter.objects.create(business=self.business, branch=branch, appointment=appointment,
                patient=patient, record=record, primary_clinician=self.member, started_at=moment,
                **({"state": "finalized", "ended_at": end, "finalized_at": end, "finalized_by": self.doctor}
                   if finalized else {}))
            append_encounter_revision(encounter=encounter, author=self.doctor, content={
                **clinical, **profile, "procedure_items": list(items),
                "plan_steps": [{"id": str(uuid4()), "description": "Synthetic plan for 99 prostheses"}],
            })
            return encounter

        def position(kind, *, teeth=(), **detail):
            return {"id": str(uuid4()), "service_name": "Private fitted synthetic work", "teeth": list(teeth),
                "description": "", "duration_minutes": 20, "prosthetic_placement": {"kind": kind, **detail}}

        def removable(appliance, receipt):
            return position("removable", appliance=appliance, receipt=receipt)

        def document(action, **payload):
            return api.post(f"/api/medical/records/form-057-{action}/",
                {"business_id": self.business.pk, **payload}, format="json")

        visit(0, [position("post_tooth", teeth=(11, 12)), position("ceramic", teeth=(11,), receipt=unknown),
                  removable("partial_plate", paid)])
        encounter = visit(1, finalized=False)
        visit(2, [removable("full_plastic", free)])
        other_client = Client.objects.create(business=self.business, full_name="Synthetic recipient with unknown funding")
        other = PatientProfile.objects.create(business=self.business, client=other_client, created_by=self.owner)
        visit(1, [removable("full_plate", unknown)], patient=other)
        visit(3)  # A control visit alone does not deliver another prosthesis.
        visit(3, [removable("full_plastic", free)], branch=self.second)
        context = f"/api/medical/encounters/{encounter.pk}"
        pieces = [removable("partial_attachment", free), removable("partial_clasp", paid)]

        def save(key, items):
            return api.post(f"{context}/draft/", {**scope, "expected_revision": 1,
                "content": {**clinical, **profile, "procedure_items": items}}, format="json", HTTP_IDEMPOTENCY_KEY=key)

        for invalid in (position("post_tooth"), position("removable", appliance="full_plate"),
                        removable("unsupported", paid), removable("full_plate", {"funding": "free", "basis": " "}),
                        removable("full_plate", {"funding": "paid", "basis": basis}),
                        removable("full_plate", {"funding": "free", "basis": "a" * 501}),
                        removable("full_plate", {"funding": "unknown", "price": 0}),
                        position("veneer", teeth=(22,), receipt=free)):
            response = save(str(uuid4()), [invalid])
            self.assertEqual(response.status_code, 400, response.data)
        self.assertEqual(save("duplicate-posts",
            [position("post_tooth", teeth=(21,)), position("post_tooth", teeth=(21,))]).status_code, 400)
        api.force_authenticate(ungranted_employee(self.business))
        self.assertEqual(save("delivery-role-denied", pieces).status_code, 403)
        api.force_authenticate(self.doctor)
        saved = save("prosthetic-deliveries-confirmed", pieces)
        self.assertEqual(saved.status_code, 200, saved.data)
        self.assertTrue(save("prosthetic-deliveries-confirmed", pieces).data["replayed"])
        content = read_encounter_revision(encounter.clinical_revisions.get(pk=saved.data["version_id"]))["content"]
        self.assertEqual(content["procedure_items"], pieces)
        initial = self.request(**period).json()
        self.assertEqual([row["total"] for row in initial["prosthetics"]["delivery"]["totals"]["counts"]],
                         [2, 1, 1, 0, 0, 1, 2, 1])
        old_save = document("save", **period, snapshot=initial["snapshot"])
        self.assertEqual(old_save.status_code, 201, old_save.data)
        old_pdf = document("pdf", draft_id=old_save.data["id"]).content
        with patch("apps.medical.encounter_completion.timezone.now", return_value=encounter.appointment.end_at):
            completed = api.post(f"{context}/complete/", {**scope, "expected_revision": saved.data["revision"],
                "expected_appointment_updated_at": encounter.appointment.updated_at.isoformat(),
                "participation_id": participation.pk}, format="json", HTTP_IDEMPOTENCY_KEY="finish-prosthetic-delivery")
        self.assertEqual(completed.status_code, 200, completed.data)
        report = self.request(**period).json()
        prosthetics = report["prosthetics"]
        delivery = prosthetics["delivery"]
        self.assertEqual(prosthetics["totals"]["counts"][2], {"graph": 4, "total": 1})
        self.assertEqual(delivery["totals"]["unknown_funding_recipients"], 1)
        self.assertEqual([row["total"] for row in delivery["totals"]["counts"]], [2, 1, 1, 1, 1, 1, 2, 1])
        self.assertEqual([(row["date"], [cell["total"] for cell in row["counts"][-2:]])
                         for row in delivery["days"]], [
            ("2026-11-26", [1, 0]), ("2026-11-27", [2, 1]), ("2026-11-28", [1, 1]), ("2026-11-29", [0, 0]),
        ])
        self.assertNotIn(basis, str(report))
        self.assertEqual(self.request(branch_id=self.second.pk, **period).status_code, 403)
        foreign = Business.objects.create(owner=self.owner, name="Other synthetic delivery clinic")
        self.assertEqual(self.request(business_id=foreign.pk, **period).status_code, 403)
        self.assertEqual(document("save", **period, snapshot=initial["snapshot"]).status_code, 409)
        new = document("save", **period, snapshot=report["snapshot"])
        self.assertEqual(new.status_code, 201, new.data)
        pdf = document("pdf", draft_id=new.data["id"])
        self.assertEqual(pdf.status_code, 200)
        text = " ".join(page.extract_text() for page in PdfReader(BytesIO(pdf.content)).pages)
        self.assertIn("Графы 20–27", text)
        self.assertNotIn(basis, text)
        self.assertNotIn("Synthetic recipient", text)
        self.assertEqual(document("pdf", draft_id=old_save.data["id"]).content, old_pdf)
        self.assertEqual(document("pdf", draft_id=new.data["id"]).content, pdf.content)
        self.assignment.branches.remove(self.first)
        import_employee_fixtures()
        self.assertEqual(document("pdf", draft_id=new.data["id"]).status_code, 403)

    def test_surgery_counts_finalized_positions_teeth_and_implant_units(self):
        RolePermission.objects.create(business_role=self.role, resource="medical_documents", action="create", scope="own")
        import_employee_fixtures()
        api = APIClient()
        api.force_authenticate(self.doctor)
        scope = {"business_id": self.business.pk, "patient_id": self.patient.pk}
        start = datetime(2026, 11, 25, 21, tzinfo=timezone.utc)

        def position(name, surgery=None, teeth=()):
            row = {"id": str(uuid4()), "service_name": name, "teeth": list(teeth),
                   "description": "Private synthetic evidence", "duration_minutes": 20}
            return row if surgery is None else {**row, "surgery": surgery}

        def store(appointment, key, positions=()):
            return open_primary_encounter(actor=self.doctor, **scope, record_id=self.record.pk,
                appointment_id=appointment.pk, expected_patient_revision=1,
                expected_appointment_updated_at=appointment.updated_at,
                idempotency_key=key, content={"procedure_items": list(positions)})[0]

        def finalize(version, moment):
            ended = moment + timedelta(minutes=30)
            MedicalEncounter.objects.filter(pk=version.encounter_id).update(
                state="finalized", started_at=moment, ended_at=ended, finalized_at=ended, finalized_by=self.doctor)
            Appointment.objects.filter(pk=version.encounter.appointment_id).update(status="completed")

        def draft(action, **body):
            return api.post(f"/api/medical/records/form-057-{action}/",
                {"business_id": self.business.pk, **body}, format="json")

        first = store(self.appointment, "surgery-first")
        url = f"/api/medical/encounters/{first.encounter_id}/draft/"

        def save(key, positions):
            return api.post(url, {**scope, "expected_revision": 1, "content": {"procedure_items": positions}},
                format="json", HTTP_IDEMPOTENCY_KEY=key)

        extraction = {"kind": "extraction", "reason": "periodontal"}
        implants = {"kind": "implantation", "implant_count": 3}
        emergency = {"kind": "operation", "urgency": "emergency"}
        work = [position("Extraction", extraction, (16, 54)),
                position("Extraction of another tooth", {"kind": "extraction", "reason": "unknown"}, (21,)),
                position("Emergency operation", emergency), position("Placement", implants, (17,)),
                position("Плановая операция по названию")]
        for invalid in (position("Duplicate tooth", extraction, (16,)), position("Without teeth", extraction),
                        position("Float count", implants | {"implant_count": 1.5}),
                        position("Boolean count", implants | {"implant_count": True}),
                        position("Unknown urgency", {"kind": "operation", "urgency": "unknown"}),
                        position("Overlap", emergency, (15,)) | {"filling_indication": "pulpitis"}):
            response = save(f"invalid-{invalid['id']}", [*work, invalid])
            self.assertEqual(response.status_code, 400, response.data)
        api.force_authenticate(self.owner)
        self.assertEqual(save("not-clinician", work).status_code, 403)
        api.force_authenticate(self.doctor)
        saved = save("surgery-checked", work)
        self.assertEqual(saved.status_code, 200, saved.data)
        replay = save("surgery-checked", work)
        self.assertTrue(replay.data["replayed"])
        self.assertEqual(replay.data["version_id"], saved.data["version_id"])
        self.assertNotIn("surgery", self.request().json())
        finalize(first, start)

        period = {"date_from": "2026-11-26", "date_to": "2026-11-28"}
        initial_report = self.request(**period).json()
        self.assertEqual(initial_report["surgery"]["totals"], {
            "removed": 3, "permanent": 2, "primary": 1, "periodontal": 2, "unknown_reason": 1,
            "emergency": 1, "planned": 0, "implants": 3,
        })
        saved_draft = draft("save", **period, snapshot=initial_report["snapshot"])
        self.assertEqual(saved_draft.status_code, 201, saved_draft.data)
        draft_id = saved_draft.json()["id"]
        original = draft("pdf", draft_id=draft_id)
        self.assertEqual(original.status_code, 200)
        self.assertTrue(original.content.startswith(b"%PDF-"))

        for offset, positions in ((1, [position("Контроль после удаления")]), (2, [
            position("Planned operation", {"kind": "operation", "urgency": "planned"}),
            position("Additional placements", implants | {"implant_count": 2}),
        ])):
            moment = start + timedelta(days=offset)
            repeat = Appointment.objects.create(business=self.business, branch=self.first,
                client=self.patient.client, service=self.appointment.service,
                resource=self.appointment.resource, start_at=moment, end_at=moment + timedelta(minutes=30))
            finalize(store(repeat, f"surgery-visit-{offset}", positions), moment)
        current = self.request(**period).json()
        self.assertEqual([row["date"] for row in current["surgery"]["days"]], ["2026-11-26", "2026-11-28"])
        self.assertEqual(current["surgery"]["totals"], initial_report["surgery"]["totals"] | {"planned": 1, "implants": 5})
        self.assertNotIn("Private", str(current))
        self.assertEqual(draft("save", **period, snapshot=initial_report["snapshot"]).status_code, 409)
        self.assertEqual(draft("pdf", draft_id=draft_id).content, original.content)
        self.assertEqual(self.request(**period, branch_id=self.second.pk).status_code, 403)
        self.assignment.branches.clear()
        import_employee_fixtures()
        self.assertEqual(draft("pdf", draft_id=draft_id).status_code, 403)

    def test_head_sees_legacy_actual_visit_gap_only_in_accessible_branches(self):
        from apps.core.domain_errors import InvalidTransition
        from .appointment_lifecycle import validate_appointment_transition

        head, head_member, permission = self.create_medical_head()
        assignment = MedicalRoleAssignment.objects.get(member=head_member)
        instant = datetime(2026, 11, 25, 19, tzinfo=timezone.utc)

        def record_legacy(appointment):
            evidence = encrypt_medical_value(json.dumps({"appointment_id": appointment.pk,
                "patient_id": self.patient.pk, "business_id": self.business.pk,
                "actor_id": self.owner.pk, "started_at": instant.isoformat(), "reason": "Private synthetic reason"}),
                business_id=self.business.pk, subject_id=appointment.pk, purpose="actual_visit")
            MedicalActualVisit.objects.create(appointment=appointment, patient=self.patient,
                recorded_by=self.owner, started_at=instant, evidence_encrypted=evidence)

        with self.assertRaises(InvalidTransition):
            validate_appointment_transition(appointment=self.appointment, actor=self.doctor, target="completed")
        record_legacy(self.appointment)
        for branch, status in ((self.second, "completed"), (self.first, "cancelled"), (self.first, "no_show")):
            appointment = Appointment.objects.create(business=self.business, client=self.patient.client,
                service=self.appointment.service, resource=self.appointment.resource, branch=branch,
                start_at=instant, end_at=instant + timedelta(minutes=30), status=status)
            record_legacy(appointment)

        initial = self.request(actor=head, branch_id=self.first.pk).json()
        self.assertNotIn("branch_unverified_visits", initial)
        Appointment.objects.filter(pk=self.appointment.pk).update(status="completed")
        result = self.request(actor=head, branch_id=self.first.pk).json()
        self.assertEqual(result["branch_unverified_visits"], 1)
        self.assertEqual(result["total_visits"], 0)
        self.assertEqual(result["snapshot"], initial["snapshot"])
        self.assertNotIn("Private synthetic reason", str(result))
        self.assertNotIn("branch_unverified_visits", self.request(branch_id=self.first.pk).json())
        self.assertEqual(self.request(actor=head, branch_id=self.second.pk).status_code, 403)
        foreign = Business.objects.create(owner=self.owner, name="Other clinic with legacy visits")
        self.assertEqual(self.request(actor=head, business_id=foreign.pk).status_code, 403)

        assignment.branches.add(self.second)
        import_employee_fixtures()
        self.assertEqual(self.request(actor=head).json()["branch_unverified_visits"], 2)
        assignment.branches.remove(self.second)
        import_employee_fixtures()
        permission.scope = "own"
        permission.save(update_fields=["scope"])
        import_employee_fixtures()
        self.assertNotIn("branch_unverified_visits", self.request(actor=head).json())
        permission.scope = "business"
        permission.save(update_fields=["scope"])
        import_employee_fixtures()

        encounter = MedicalEncounter.objects.create(business=self.business, patient=self.patient, record=self.record,
            appointment=self.appointment, branch=self.first, primary_clinician=self.member, state="finalized",
            started_at=instant, ended_at=instant, finalized_at=instant, finalized_by=self.doctor)
        append_encounter_revision(encounter=encounter, author=self.doctor, content={})
        completed = self.request(actor=head, doctor_id=self.member.pk).json()
        self.assertEqual(completed["total_visits"], 1)
        self.assertNotIn("branch_unverified_visits", completed)

    def test_saved_draft_requires_create_and_current_access_to_the_whole_snapshot(self):
        head, head_member, _ = self.create_medical_head()
        grant = MedicalRoleAssignment.objects.get(member=head_member)
        grant.branches.add(self.second)
        import_employee_fixtures()
        api = APIClient()

        def post(action, body, actor=head):
            api.force_authenticate(actor)
            return api.post(f"/api/medical/records/form-057-{action}/", body, format="json")

        scope = {"business_id": self.business.pk}
        period = {**scope, "date_from": "2026-11-01", "date_to": "2026-11-30"}
        preview = post("preview", period)
        self.assertEqual(preview.status_code, 200, preview.data)
        self.assertFalse(preview.data["can_save"])
        request = {**period, "snapshot": preview.data["snapshot"]}
        self.assertEqual(post("save", request).status_code, 403)
        create = RolePermission.objects.create(business_role=grant.business_role, resource="medical_documents",
            action="create", scope="business")
        import_employee_fixtures()
        with patch("apps.medical.form_057_versions.encrypt_medical_value", side_effect=MedicalKeyUnavailable):
            self.assertEqual(post("save", request).status_code, 503)
            self.assertFalse(Form057Draft.objects.exists())

        saved = post("save", request)
        self.assertEqual(saved.status_code, 201, saved.data)
        repeated = post("save", request)
        self.assertEqual(repeated.status_code, 200)
        self.assertEqual(repeated.json(), saved.json())
        draft = Form057Draft.objects.get()
        self.assertEqual(draft.branch_count, 2)
        self.assertEqual(post("drafts", scope).json()["results"], [saved.json()])
        self.assertEqual(post("drafts", {**scope, "before": draft.pk}).json()["results"], [])
        file = {**scope, "draft_id": draft.pk}
        pdf = post("pdf", file)
        self.assertEqual(pdf.status_code, 200)
        self.assertEqual(pdf["Cache-Control"], "no-store, private")
        self.assertEqual(pdf["Content-Type"], "application/pdf")
        self.assertTrue(pdf.content.startswith(b"%PDF-"))
        self.assertEqual(hashlib.sha256(pdf.content).hexdigest(), draft.sha256)
        self.assertNotIn("%PDF", draft.pdf_encrypted)
        self.assertCountEqual(AuditLog.objects.filter(entity_type="Form057Draft", entity_id=draft.pk)
            .values_list("action", flat=True), ["create", "download"])
        create.delete()
        import_employee_fixtures()
        self.assertEqual(post("save", request).status_code, 403)
        self.assertEqual(post("pdf", file).content, pdf.content)

        foreign = Business.objects.create(owner=self.owner, name="Foreign 057", slug="foreign-057")
        self.assertEqual(post("pdf", {**file, "business_id": foreign.pk}).status_code, 403)
        self.assertEqual(post("pdf", file, actor=self.doctor).status_code, 403)
        self.assertEqual(post("pdf", file, actor=ungranted_employee(self.business)).status_code, 403)
        grant.branches.remove(self.second)
        import_employee_fixtures()
        self.assertEqual(post("drafts", scope).json()["results"], [])
        self.assertEqual(post("pdf", file).status_code, 403)
        grant.branches.add(self.second)
        import_employee_fixtures()
        draft.branches.remove(self.second)
        self.assertEqual(post("pdf", file).status_code, 403)

    def test_pdf_layout_revision_creates_a_new_draft_without_replacing_previous_bytes(self):
        RolePermission.objects.create(business_role=self.role, resource="medical_documents", action="create", scope="own")
        import_employee_fixtures()
        api = APIClient()
        api.force_authenticate(self.doctor)
        period = {"business_id": self.business.pk, "date_from": "2026-11-26", "date_to": "2026-11-26"}

        def save(snapshot):
            return api.post("/api/medical/records/form-057-save/", {**period, "snapshot": snapshot}, format="json")

        def read_pdf(draft_id):
            response = api.post("/api/medical/records/form-057-pdf/", {
                "business_id": self.business.pk, "draft_id": draft_id,
            }, format="json")
            self.assertEqual(response.status_code, 200)
            return response.content

        with patch("apps.medical.form_057.FORM_057_LAYOUT_REVISION", 4):
            previous_preview = self.request().json()
            previous = save(previous_preview.pop("snapshot"))
        self.assertEqual(previous.status_code, 201, previous.data)
        previous_pdf = read_pdf(previous.data["id"])

        new_preview = self.request().json()
        snapshot = new_preview.pop("snapshot")
        self.assertEqual(new_preview, previous_preview)
        updated = save(snapshot)
        self.assertEqual(updated.status_code, 201, updated.data)
        self.assertNotEqual(updated.data["id"], previous.data["id"])
        repeat = save(snapshot)
        self.assertEqual((repeat.status_code, repeat.data), (200, updated.data))
        self.assertEqual(read_pdf(previous.data["id"]), previous_pdf)
        self.assertTrue(read_pdf(updated.data["id"]).startswith(b"%PDF-"))

    def test_cannot_save_a_stale_snapshot_and_saved_bytes_do_not_change(self):
        RolePermission.objects.create(business_role=self.role, resource="medical_documents", action="create", scope="own")
        import_employee_fixtures()
        version, _ = open_primary_encounter(actor=self.doctor, business_id=self.business.pk,
            patient_id=self.patient.pk, record_id=self.record.pk, appointment_id=self.appointment.pk,
            expected_patient_revision=1, expected_appointment_updated_at=self.appointment.updated_at,
            idempotency_key="057-change-after-preview")
        period = {"business_id": self.business.pk, "date_from": "2026-11-26", "date_to": "2026-11-26"}
        api = APIClient()
        api.force_authenticate(self.doctor)
        save_url = "/api/medical/records/form-057-save/"
        original = {**period, "snapshot": self.request().data["snapshot"]}
        saved = api.post(save_url, original, format="json")
        self.assertEqual(saved.status_code, 201, saved.data)
        pdf_url = "/api/medical/records/form-057-pdf/"
        file = {"business_id": self.business.pk, "draft_id": saved.data["id"]}
        pdf = api.post(pdf_url, file, format="json").content

        instant = datetime(2026, 11, 25, 21, tzinfo=timezone.utc)
        MedicalEncounter.objects.filter(pk=version.encounter_id).update(state="finalized", started_at=instant,
            ended_at=instant, finalized_at=instant, finalized_by=self.doctor)
        Appointment.objects.filter(pk=self.appointment.pk).update(status="completed")
        self.assertEqual(api.post(save_url, original, format="json").status_code, 409)
        current = {**period, "snapshot": self.request().data["snapshot"]}
        self.assertNotEqual(current["snapshot"], original["snapshot"])
        amended = api.post(save_url, current, format="json")
        self.assertEqual(amended.status_code, 201, amended.data)
        self.assertNotEqual(amended.data["id"], saved.data["id"])
        self.assertEqual(api.post(pdf_url, file, format="json").content, pdf)
        Form057Draft.objects.filter(pk=saved.data["id"]).update(sha256="0" * 64)
        self.assertEqual(api.post(pdf_url, file, format="json").status_code, 503)

    def create_medical_head(self):
        head = type(self.doctor).objects.create_user(username="form-057-head", email="head-057@example.test")
        member = BusinessMember.objects.create(user=head, business=self.business, role="specialist")
        role = BusinessRole.objects.create(business=self.business, name="Synthetic head for 057")
        grant = MedicalRoleAssignment.objects.create(member=member, business_role=role, kind="head", granted_by=self.owner)
        import_employee_fixtures()
        grant.branches.add(self.first)
        BranchAccess.objects.create(member=member, all_branches=True)
        permission = RolePermission.objects.create(business_role=role, resource="medical_documents", action="view", scope="business")
        import_employee_fixtures()
        return head, member, permission

    def test_head_can_select_historical_clinician_only_within_granted_branches(self):
        version, _ = open_primary_encounter(
            actor=self.doctor, business_id=self.business.pk, patient_id=self.patient.pk,
            record_id=self.record.pk, appointment_id=self.appointment.pk, expected_patient_revision=1,
            expected_appointment_updated_at=self.appointment.updated_at, idempotency_key="form-057-head",
        )
        instant = datetime(2026, 11, 25, 21, tzinfo=timezone.utc)
        MedicalEncounter.objects.filter(pk=version.encounter_id).update(
            state="finalized", started_at=instant, ended_at=instant, finalized_at=instant, finalized_by=self.doctor)
        type(self.appointment).objects.filter(pk=self.appointment.pk).update(status="completed")
        head, member, permission = self.create_medical_head()
        api = APIClient()
        api.force_authenticate(head)
        choices = api.post("/api/medical/records/form-057-options/", {"business_id": self.business.pk}, format="json")
        self.assertEqual(choices.status_code, 200, choices.data)
        self.assertEqual({option["id"] for option in choices.data["doctors"]}, {member.id, self.member.id})
        self.assertEqual([option["id"] for option in choices.data["branches"]], [self.first.pk])
        report = self.request(actor=head, doctor_id=self.member.pk, branch_id=self.first.pk)
        self.assertEqual(report.status_code, 200, report.data)
        self.assertEqual(report.data["total_visits"], 1)
        self.assertFalse(report.data["ready_to_issue"])
        self.assertEqual(self.request(actor=head, doctor_id=self.member.pk, branch_id=self.second.pk).status_code, 403)
        self.assertEqual(self.request(doctor_id=member.pk).status_code, 403)

        foreign = Business.objects.create(owner=self.owner, name="Other form business", slug="other-057")
        self.assertEqual(self.request(actor=head, doctor_id=self.member.pk, business_id=foreign.pk).status_code, 403)
        permission.scope = "own"
        permission.save(update_fields=["scope"])
        import_employee_fixtures()
        self.assertEqual(self.request(actor=head, doctor_id=self.member.pk).status_code, 403)

    def test_head_counts_children_and_age_gaps_for_a_control_month(self):
        head, _, _ = self.create_medical_head()
        zone = ZoneInfo("Asia/Qyzylorda")
        self.business.timezone = zone.key
        self.business.save(update_fields=["timezone"])

        def patient_record(label, birth_date):
            client = Client.objects.create(business=self.business, full_name=f"Synthetic {label}")
            demographics = ""
            if birth_date is not None:
                demographics = encrypt_medical_value(json.dumps({"date_of_birth": birth_date}),
                    business_id=self.business.pk, subject_id=client.pk, purpose="demographics")
            patient = PatientProfile.objects.create(business=self.business, client=client,
                created_by=self.owner, demographics_encrypted=demographics)
            return DentalMedicalRecord.objects.create(business=self.business, patient=patient,
                number=label, opened_by=self.doctor)

        def visit(record, stamp, *, branch=None, revise=False):
            start = datetime.fromisoformat(stamp).replace(tzinfo=zone)
            end = start + timedelta(minutes=20)
            branch = branch or self.first
            appointment = Appointment.objects.create(business=self.business, branch=branch,
                client_id=record.patient.client_id, service=self.service, start_at=start, end_at=end, status="completed")
            encounter = MedicalEncounter.objects.create(business=self.business, record=record,
                patient=record.patient, appointment=appointment, branch=branch, primary_clinician=self.member,
                started_at=start, ended_at=end, finalized_at=end, finalized_by=self.doctor, state="finalized")
            append_encounter_revision(encounter=encounter, author=self.doctor, content={})
            if revise:
                encounter.revision = 2
                encounter.save(update_fields=["revision"])
                append_encounter_revision(encounter=encounter, author=self.doctor, content={})

        birthday = patient_record("turns fourteen", "2012-11-15")
        child = patient_record("younger child", "2018-09-01")
        adult = patient_record("adult", "1990-11-20")
        future = patient_record("birth after visit", "2026-11-21")
        invalid = patient_record("invalid source value", "2018-02-30")
        denied = patient_record("outside medical scope", "2018-01-01")
        visit(birthday, "2026-10-31T23:59")
        visit(birthday, "2026-11-01T00:00")
        visit(birthday, "2026-11-14T11:00")
        visit(birthday, "2026-11-14T23:59", revise=True)
        visit(birthday, "2026-11-15T00:00")
        visit(self.record, "2026-11-15T16:00")
        visit(adult, "2026-11-20T09:00")
        visit(future, "2026-11-20T10:00")
        visit(invalid, "2026-11-21T10:00")
        visit(child, "2026-11-30T23:59")
        visit(child, "2026-12-01T00:00")
        visit(denied, "2026-11-14T12:00", branch=self.second)

        filters = {"doctor_id": self.member.pk, "date_from": "2026-11-01", "date_to": "2026-11-30"}
        response = self.request(actor=head, **filters)
        self.assertEqual(response.status_code, 200, response.data)
        expected = [(1, 1, 1, 0), (14, 2, 2, 0), (15, 2, 0, 1),
                    (20, 2, 0, 1), (21, 1, 0, 1), (30, 1, 1, 0)]
        result = response.json()
        self.assertRegex(result.pop("snapshot"), r"^[0-9a-f]{64}$")
        self.assertFalse(result.pop("can_save"))
        def unclassified(visits, possible_children):
            return {"benefit": 0, "primary": 0, "primary_child": 0, "repeat": 0, "graph_7": 0,
                    "unknown_benefit": visits, "unknown_kind": visits, "unknown_primary_child": possible_children}

        self.assertEqual(result, {
            "rows": [{"date": f"2026-11-{day:02}", "visits": visits, "child_visits": children, "unknown_age_visits": unknown}
                     for day, visits, children, unknown in expected],
            "total_visits": 9, "total_child_visits": 4, "total_unknown_age_visits": 3,
            "columns": ["visits", "child_visits"], "ready_to_issue": False,
            "visit_statistics": {
                "days": [{"date": f"2026-11-{day:02}", **unclassified(visits, children + unknown)}
                         for day, visits, children, unknown in expected],
                "totals": unclassified(9, 7),
            },
            "prevention": {
                "days": [{"date": f"2026-11-{day:02}", "examined": 0, "needed": 0, "completed": 0,
                          "unknown_exam": visits, "unknown_need": 0, "unlinked_outcomes": 0}
                         for day, visits, _, _ in expected],
                "totals": {"examined": 0, "needed": 0, "completed": 0,
                           "unknown_exam": 9, "unknown_need": 0, "unlinked_outcomes": 0},
            },
        })
        self.assertEqual(response["Cache-Control"], "no-store, private")
        self.assertEqual(self.request(actor=head, branch_id=self.second.pk, **filters).status_code, 403)
        audits = MedicalAuditEvent.objects.filter(actor=head, action=MedicalAuditEvent.Actions.READ,
            encounter_version__isnull=True).values_list("patient_id", flat=True)
        self.assertCountEqual(audits, [record.patient_id for record in (birthday, child, adult, future, invalid)])

        with patch("apps.medical.form_057.write_patient_audit", side_effect=MedicalAuditUnavailable):
            response = self.request(actor=head, **filters)
        self.assertEqual(response.status_code, 503)
        self.assertNotIn("child_visits", response.data)

    def test_graph_7_counts_two_separate_fillings_on_one_tooth(self):
        self._assert_graph_7(["Mesial filling", "Occlusal filling"], 2)

    def test_graph_7_counts_one_filling_covering_two_surfaces(self):
        self._assert_graph_7(["One mesio-occlusal filling"], 1)

    def _assert_graph_7(self, descriptions, expected):
        RolePermission.objects.create(business_role=self.role, resource="medical_documents", action="create", scope="own")
        import_employee_fixtures()
        version, _ = open_primary_encounter(
            actor=self.doctor, business_id=self.business.pk, patient_id=self.patient.pk,
            record_id=self.record.pk, appointment_id=self.appointment.pk, expected_patient_revision=1,
            expected_appointment_updated_at=self.appointment.updated_at, idempotency_key=str(uuid4()),
            content={"procedure_items": [
                {"id": str(uuid4()), "service_name": "Synthetic filling", "teeth": [16],
                 "description": description, "duration_minutes": 15, "filling_indication": "medium_caries"}
                for description in descriptions
            ]},
        )
        started = datetime(2026, 11, 26, 9, tzinfo=timezone.utc)
        finished = started + timedelta(minutes=30)
        MedicalEncounter.objects.filter(pk=version.encounter_id).update(state="finalized", started_at=started,
            ended_at=finished, finalized_at=finished, finalized_by=self.doctor)
        Appointment.objects.filter(pk=self.appointment.pk).update(status="completed")

        preview = self.request()
        self.assertEqual(preview.status_code, 200, preview.data)
        report = preview.json()
        self.assertEqual(report["visit_statistics"]["totals"]["graph_7"], expected)
        self.assertEqual([day["graph_7"] for day in report["visit_statistics"]["days"]], [expected])
        self.assertEqual(sum(row["total"] for row in report["fillings"]["totals"]), expected)

        api = APIClient()
        api.force_authenticate(self.doctor)
        scope = {"business_id": self.business.pk}
        saved = api.post("/api/medical/records/form-057-save/", {
            **scope, "date_from": "2026-11-26", "date_to": "2026-11-26", "snapshot": report["snapshot"],
        }, format="json")
        self.assertEqual(saved.status_code, 201, saved.data)
        file = api.post("/api/medical/records/form-057-pdf/", {**scope, "draft_id": saved.data["id"]}, format="json")
        self.assertEqual(file.status_code, 200)
        page_text = PdfReader(BytesIO(file.content)).pages[0].extract_text(extraction_mode="layout")
        self.assertIn("7. Пломб всего", page_text)
        visit_table = page_text.split("7. Пломб всего", 1)[1].split("Графы 4–6", 1)[0]
        self.assertRegex(visit_table, rf"(?m)^ *26\.11\.2026[^\n]* +{expected} *$")
        self.assertRegex(visit_table, rf"(?m)^ *Итого[^\n]* +{expected} *$")

    def test_fillings_pin_catalogue_across_edits_and_report_each_performed_position(self):
        head, head_member, permission = self.create_medical_head()
        head_member.refresh_from_db(fields=["crm_access"])
        head_member.crm_access.update(clinic_services={"update": "business"}, appointments={"view": "business"},
                                      clients={"view": "business"})
        head_member.save(update_fields=["crm_access"])
        grant = MedicalRoleAssignment.objects.get(member=head_member)
        grant.branches.add(*self.business.branches.all())
        for resource, action in (("clinic_services", "update"), ("medical_records", "view"),
                                 ("appointments", "view"), ("medical_documents", "create"), ("clients", "view")):
            RolePermission.objects.create(business_role=permission.business_role, resource=resource,
                                          action=action, scope="business")
            import_employee_fixtures()
        api = APIClient()

        def post(action, body, actor=head):
            api.force_authenticate(actor)
            return api.post(f"/api/medical/records/form-057-{action}/", {"business_id": self.business.pk, **body}, format="json")

        service = {"service_id": self.appointment.service_id}
        mapping = dict(service, indication="medium_caries", expected_version_id=None)
        self.assertEqual(post("catalog", mapping, actor=self.doctor).status_code, 403)
        other = Business.objects.create(owner=self.owner, name="Synthetic foreign catalogue")
        foreign = Service.objects.create(business=other, name="Private foreign service")
        self.assertEqual(post("catalog", mapping | {"service_id": foreign.pk}).status_code, 403)
        initial = post("catalog", mapping)
        self.assertEqual(initial.status_code, 200, initial.data)
        old_id = initial.json()["version_id"]
        BranchService.objects.create(business=self.business, branch=self.first, service=self.appointment.service,
                                     duration_minutes=30)
        suggestion = service | {"appointment_id": self.appointment.pk}
        self.assertEqual(post("catalog", suggestion, actor=self.doctor).json(), initial.json())
        self.assertEqual(post("catalog", suggestion, actor=head).status_code, 403)

        def position(indication=None, *teeth):
            item = {"id": str(uuid4()), "service_name": "Private synthetic work", "teeth": list(teeth),
                    "description": "Private clinical text", "duration_minutes": 15}
            return item | {"filling_indication": indication, **service} if indication else item

        positions = [position("medium_caries", 16, 54), position("medium_caries", 16), position(None, 16)]
        api.force_authenticate(self.doctor)
        forged = api.post("/api/medical/encounters/", {"business_id": self.business.pk, "patient_id": self.patient.pk,
            "record_id": self.record.pk, "appointment_id": self.appointment.pk, "expected_patient_revision": 1,
            "expected_appointment_updated_at": self.appointment.updated_at.isoformat(),
            "content": {"procedure_items": [positions[0] | {"filling_catalog_version_id": old_id + 999999}]}},
            format="json", HTTP_IDEMPOTENCY_KEY="057-forged-mapping")
        self.assertEqual(forged.status_code, 400, forged.data)
        self.assertFalse(MedicalEncounter.objects.filter(appointment=self.appointment).exists())
        first = open_primary_encounter(actor=self.doctor, business_id=self.business.pk, patient_id=self.patient.pk,
            record_id=self.record.pk, appointment_id=self.appointment.pk, expected_patient_revision=1,
            expected_appointment_updated_at=self.appointment.updated_at, idempotency_key="057-filling-first",
            content={"procedure_items": positions})[0]
        self.assertEqual(read_encounter_revision(first)["content"]["procedure_items"][0]["filling_catalog_version_id"], old_id)
        edited = post("catalog", mapping | {"indication": "deep_caries", "expected_version_id": old_id})
        self.assertEqual(edited.status_code, 200, edited.data)
        new_id = edited.json()["version_id"]
        self.assertNotEqual(old_id, new_id)
        self.assertEqual(post("catalog", mapping).status_code, 409)
        grant.branches.remove(self.second)
        import_employee_fixtures()
        self.assertEqual(post("catalog", service).status_code, 403)
        grant.branches.add(self.second)
        import_employee_fixtures()

        first.encounter.revision = 2
        first.encounter.save(update_fields=["revision"])
        current = append_encounter_revision(encounter=first.encounter, author=self.doctor, content={"procedure_items": positions})
        self.assertEqual(read_encounter_revision(current)["content"]["procedure_items"][0]["filling_catalog_version_id"], old_id)
        start = datetime(2026, 11, 26, 9, tzinfo=timezone.utc)

        def close_legacy(encounter, timestamp):
            MedicalEncounter.objects.filter(pk=encounter.pk).update(state="finalized", started_at=timestamp,
                ended_at=timestamp + timedelta(minutes=20), finalized_at=timestamp + timedelta(minutes=20), finalized_by=self.doctor)
            Appointment.objects.filter(pk=encounter.appointment_id).update(status="completed")

        close_legacy(first.encounter, start)
        repeat = Appointment.objects.create(business=self.business, client=self.patient.client,
            service=self.appointment.service, resource=self.appointment.resource, branch=self.first,
            start_at=start + timedelta(days=1), end_at=start + timedelta(days=1, minutes=20))
        next_visit = open_primary_encounter(actor=self.doctor, business_id=self.business.pk, patient_id=self.patient.pk,
            record_id=self.record.pk, appointment_id=repeat.pk, expected_patient_revision=1,
            expected_appointment_updated_at=repeat.updated_at, idempotency_key="057-filling-repeat",
            content={"procedure_items": [position("deep_caries", 16), position("noncarious", 55)]})[0]
        self.assertEqual(read_encounter_revision(next_visit)["content"]["procedure_items"][0]["filling_catalog_version_id"], new_id)
        close_legacy(next_visit.encounter, start + timedelta(days=1))

        period = {"doctor_id": self.member.pk, "branch_id": self.first.pk, "date_from": "2026-11-26", "date_to": "2026-11-27"}
        report = post("preview", period)
        self.assertEqual(report.status_code, 200, report.data)
        self.assertNotIn("filling_sources", report.json())
        self.assertNotIn("Private", report.content.decode())
        totals = {row["graph"]: (row["permanent"], row["primary"], row["total"]) for row in report.json()["fillings"]["totals"]}
        self.assertEqual(totals, {8: (0, 0, 0), 9: (2, 1, 3), 10: (1, 0, 1), 11: (0, 0, 0),
                                  12: (0, 0, 0), 13: (None, None, 1)})
        self.assertEqual([sum(row["total"] for row in day["counts"]) for day in report.json()["fillings"]["days"]], [3, 2])
        statistics = report.json()["visit_statistics"]
        self.assertEqual([row["graph_7"] for row in statistics["days"]], [3, 2])
        self.assertEqual(statistics["totals"]["graph_7"], 5)
        moment = now()
        basis = TreatmentParticipation.objects.create(patient=self.patient, member=head_member, branch=self.first,
            proposed_by=self.owner, state="active", proposed_at=moment, accepted_at=moment)
        with_sources = post("preview", period).json()
        self.assertEqual([row["version_id"] for row in with_sources["filling_sources"]], [current.pk, next_visit.pk])
        self.assertEqual(with_sources["snapshot"], report.json()["snapshot"])
        head_member.refresh_from_db(fields=["crm_access"])
        head_member.crm_access.pop("clients")
        head_member.save(update_fields=["crm_access"])
        self.assertNotIn("filling_sources", post("preview", period).json())
        head_member.crm_access["clients"] = {"view": "business"}
        head_member.save(update_fields=["crm_access"])
        draft = post("save", {**period, "snapshot": with_sources["snapshot"]})
        self.assertEqual(draft.status_code, 201, draft.data)
        pdf = post("pdf", {"draft_id": draft.json()["id"]})
        self.assertEqual(pdf.status_code, 200)
        self.assertTrue(pdf.content.startswith(b"%PDF-"))
        basis.state, basis.closed_at, basis.closed_by = "ended", now(), self.owner
        basis.save(update_fields=["state", "closed_at", "closed_by"])
        self.assertNotIn("filling_sources", post("preview", period).json())
        self.assertEqual(post("pdf", {"draft_id": draft.json()["id"]}).content, pdf.content)
