from datetime import timedelta
from unittest.mock import patch
from uuid import uuid4

from django.test import TestCase, override_settings
from django.utils import timezone
from rest_framework.test import APIClient

from apps.ai_core.models import AgentTurn
from apps.businesses.models import BusinessCapability, RolePermission
from apps.scheduling.models import Appointment, VisitPlan, VisitPlanStep
from apps.services.models import Service
from . import tests_encounter_storage as fixtures
from . import tests_patient_services as crypto_fixtures
from .audit import MedicalAuditUnavailable
from .encounter_content import append_encounter_revision
from .models import MedicalAuditEvent, MedicalEncounter, MedicalRoleAssignment


REASON = "Учебная причина обращения"
PROCEDURE = "Учебная чистка"
ALLERGY = "Учебная запись об аллергии"
PLAN = "Учебный этап плана"


def seed_previsit_sources(appointment, patient, record, member, historical_branch):
    actor, business = member.user, appointment.business
    appointment.notes = REASON
    appointment.save(update_fields=["notes"])

    def historical(days, content):
        start = timezone.now() - timedelta(days=days)
        end = start + timedelta(minutes=40)
        past = Appointment.objects.create(business=business, client=appointment.client, branch=historical_branch,
            service=appointment.service, resource=appointment.resource, status="completed", start_at=start, end_at=end)
        encounter = MedicalEncounter.objects.create(business=business, patient=patient, record=record, appointment=past,
            branch=historical_branch, primary_clinician=member, state="finalized", started_at=start,
            ended_at=end, finalized_at=end, finalized_by=actor)
        return append_encounter_revision(encounter=encounter, author=actor, content=content)

    newer = historical(7, {"procedure_items": [{"id": str(uuid4()), "service_name": PROCEDURE, "teeth": [16],
                                                  "description": "", "duration_minutes": 20}]})
    older = historical(14, {"allergies": ALLERGY, "procedures": "Учебная предыдущая процедура"})
    service = Service.objects.create(business=business, name=PLAN)
    plan = VisitPlan.objects.create(business=business, client=appointment.client, responsible_user=actor, created_by=actor)
    VisitPlanStep.objects.create(plan=plan, position=1, service=service, resource=appointment.resource, branch=appointment.branch)
    return newer, older, plan


@override_settings(MEDICAL_DATA_KEYS={"test": crypto_fixtures.key(7)}, MEDICAL_DATA_ACTIVE_KEY_ID="test",
                   DENTAL_MEDICAL_RELEASE_ENABLED=True)
class PrevisitSummaryTests(TestCase):
    @classmethod
    def setUpTestData(cls):
        fixtures.MedicalEncounterStorageTests.setUpTestData.__func__(cls)
        cls.member.business_role = cls.role
        cls.member.save(update_fields=["business_role"])
        cls.crm_grant.all_branches = False
        cls.crm_grant.save(update_fields=["all_branches"])
        cls.crm_grant.branches.add(cls.first)
        for module in ("ai", "visit_plans"):
            BusinessCapability.objects.update_or_create(business=cls.business, module_key=module, defaults={"is_enabled": True})
        for resource, action, scope in (("ai_assistant", "suggest", "business"), ("appointments", "view", "own"),
                                        ("clients", "view", "business")):
            RolePermission.objects.update_or_create(business_role=cls.role, resource=resource, action=action,
                                                    defaults={"scope": scope, "is_allowed": True})

    def setUp(self):
        self.api = APIClient()
        self.api.force_authenticate(self.doctor)

    def read(self, **extra):
        return self.api.get("/api/medical/encounters/previsit-summary/",
                            {"business_id": self.business.pk, "appointment_id": self.appointment.pk} | extra)

    def test_assigned_doctor_gets_only_grounded_evidence_from_authorized_sources(self):
        newer, older, plan = seed_previsit_sources(self.appointment, self.patient, self.record, self.member, self.second)
        VisitPlanStep.objects.create(plan=plan, position=2, service=self.service, appointment=newer.encounter.appointment)
        VisitPlanStep.objects.create(plan=plan, position=3, service=self.service, resource=self.staff, branch=self.first,
                                     removed_at=timezone.now())
        VisitPlanStep.objects.create(plan=plan, position=4, service=self.service, resource=self.staff, branch=self.second)
        archived = VisitPlan.objects.create(business=self.business, client=self.patient.client, responsible_user=self.doctor,
            created_by=self.doctor, is_archived=True, archived_at=timezone.now(), archived_by=self.doctor)
        VisitPlanStep.objects.create(plan=archived, position=1, service=self.service, resource=self.staff, branch=self.first)
        result = self.read()
        self.assertEqual(result.status_code, 200, result.data)
        self.assertEqual(result["Cache-Control"], "no-store, private")
        self.assertEqual(result["Pragma"], "no-cache")
        self.assertEqual(result.data["reason"], {"text": REASON, "kind": "booking"})
        self.assertEqual([row["text"] for row in result.data["procedures"]], [f"{PROCEDURE} (16)", "Учебная предыдущая процедура"])
        self.assertEqual([(row["text"], row["version_id"], row["appointment_id"]) for row in result.data["allergies"]],
                         [(ALLERGY, older.pk, older.encounter.appointment_id)])
        self.assertEqual([(row["text"], row["plan_id"]) for row in result.data["plan_steps"]], [(PLAN, plan.pk)])
        self.assertEqual(set(MedicalAuditEvent.objects.exclude(encounter_version=None).values_list("encounter_version_id", flat=True)),
                         {newer.pk, older.pk})
        self.assertFalse(AgentTurn.objects.exists())

    def test_empty_fields_are_unknown_and_current_saved_complaint_takes_precedence(self):
        Appointment.objects.filter(pk=self.appointment.pk).update(notes="Created from inbox conversation #312")
        empty = self.read()
        self.assertEqual(empty.status_code, 200, empty.data)
        self.assertIsNone(empty.data["reason"])
        for key in ("allergies", "procedures", "plan_steps"):
            self.assertEqual(empty.data[key], [])
        current = MedicalEncounter.objects.create(business=self.business, patient=self.patient, record=self.record,
            appointment=self.appointment, branch=self.first, primary_clinician=self.member)
        append_encounter_revision(encounter=current, author=self.doctor,
                                  content={"complaints": "Учебная сохранённая жалоба", "procedures": "Черновик процедуры"})
        later = self.read()
        self.assertEqual(later.data["reason"], {"text": "Учебная сохранённая жалоба", "kind": "complaints"})
        self.assertEqual(later.data["procedures"], [])

    def test_reception_cancelled_booking_mismatched_business_and_revoked_assignment_are_denied(self):
        with patch("apps.medical.previsit_summary.read_encounter_revision") as decrypt:
            self.assertEqual(self.read(business_id=self.business.pk + 999).status_code, 403)
            self.assertEqual(self.read(patient_id=self.patient.pk + 1).status_code, 400)
            MedicalRoleAssignment.objects.filter(pk=self.assignment.pk).update(kind="reception")
            self.assertEqual(self.read().status_code, 403)
            MedicalRoleAssignment.objects.filter(pk=self.assignment.pk).update(kind="doctor")
            Appointment.objects.filter(pk=self.appointment.pk).update(status="cancelled")
            self.assertEqual(self.read().status_code, 403)
            Appointment.objects.filter(pk=self.appointment.pk).update(status="created")
            MedicalRoleAssignment.objects.filter(pk=self.assignment.pk).update(revoked_at=timezone.now())
            self.assertEqual(self.read().status_code, 403)
            decrypt.assert_not_called()
        self.assertFalse(MedicalAuditEvent.objects.exists())

    def test_audit_failure_prevents_returning_patient_data(self):
        with patch("apps.medical.previsit_summary.write_patient_audit", side_effect=MedicalAuditUnavailable):
            result = self.read()
        self.assertEqual(result.status_code, 503, result.data)
        self.assertNotIn("reason", result.data)
