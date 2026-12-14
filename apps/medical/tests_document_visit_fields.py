from datetime import date
from unittest.mock import patch
from uuid import uuid4
from zoneinfo import ZoneInfo

from django.test import TestCase, override_settings
from rest_framework.exceptions import PermissionDenied

from apps.clients.models import Client
from apps.core.domain_errors import InvalidTransition
from apps.scheduling.models import Appointment
from . import tests_document_previews as previews, tests_document_template_source as sources
from . import tests_encounter_services as encounters
from .common_template_services import save_common_template_draft
from .document_content import append_document_text_correction, read_document_revision
from .document_layout import saved_document_layout
from .document_requirements import snapshot_required_fields
from .document_visit_fields import age_on_date, capture_visit_fields, validate_visit_fields, validate_visit_snapshot
from .identity_crypto import MedicalDataUnavailable
from .models import MedicalDocumentRevision
from .tests_patient_services import key


@override_settings(MEDICAL_DATA_KEYS={"test": key(7)}, MEDICAL_DATA_ACTIVE_KEY_ID="test",
                   MEDICAL_IDENTITY_INDEX_KEY=key(8))
class VisitFieldTests(TestCase):
    @classmethod
    def setUpTestData(cls):
        sources.DocumentTemplateSourceTests.setUpTestData.__func__(cls)

    def setUp(self):
        sources.DocumentTemplateSourceTests.setUp(self)
        self.patient_record = Client.objects.filter(pk=self.patient.client_id)
        self.patient_record.update(phone="+70000000001")

    def choose(self, text, *, visual=True):
        self.template, _ = save_common_template_draft(actor=self.head, business_id=self.business.pk,
            title="Осмотр", text=text, idempotency_key="appointment-source",
            layout={"schema": 1, "blocks": [{"kind": "text", "text": text}]} if visual else None)
        sources.DocumentTemplateSourceTests.approve(self)
        return previews.DocumentPreviewTests.preview(self)

    def save(self, preview):
        return sources.DocumentTemplateSourceTests.save(self, document_text=preview["document_text"],
            expected_source_digest=preview["source_digest"], expected_encounter_revision=preview["encounter_revision"])

    def test_age_is_completed_years_at_local_date_and_unknown_stays_empty(self):
        day = date(2026, 1, 1)
        for birth, expected in [("2000-01-01", "26"), ("2000-01-02", "25"), ("2026-01-01", "0"),
                                (None, ""), ("", ""), ("2026-01-02", "")]:
            self.assertEqual(age_on_date(birth, day), expected)

    def test_stale_contact_then_replay_and_correction_retain_exact_visit(self):
        preview = self.choose("{{patient.phone}} · {{appointment.service}} · {{appointment.scheduled_at}} · {{encounter.started_local}}")
        self.assertIn("+70000000001", preview["document_text"])
        local = ZoneInfo(self.business.timezone)
        self.assertIn(self.appointment.start_at.astimezone(local).strftime("%d.%m.%Y %H:%M"), preview["document_text"])
        self.assertIn(self.encounter_record.started_at.astimezone(local).strftime("%d.%m.%Y %H:%M"), preview["document_text"])
        if self.appointment.service_id:
            self.assertIn(self.appointment.service.name, preview["document_text"])
        self.patient_record.update(phone="+70000000002")
        with self.assertRaises(InvalidTransition):
            self.save(preview)
        self.assertFalse(MedicalDocumentRevision.objects.exists())
        fresh = previews.DocumentPreviewTests.preview(self)
        version, _ = self.save(fresh)
        self.assertNotIn("+70000000002", version.snapshot_encrypted)
        self.patient_record.update(phone="+70000000003")
        self.assertTrue(self.save(fresh)[1])
        snapshot = read_document_revision(version)
        self.assertEqual(snapshot["visit_fields"]["patient.phone"], "+70000000002")
        self.assertEqual(saved_document_layout(snapshot), fresh["document_layout"])
        correction = append_document_text_correction(document=version.document, author=self.doctor,
            document_text=snapshot["document_text"] + " (дополнение)", reason="Дополнение")
        self.assertEqual(read_document_revision(correction)["visit_fields"], snapshot["visit_fields"])

    def test_plan_and_performed_teeth_are_not_interchangeable(self):
        encounters.PrimaryEncounterDraftTests.save(self, content={
            "plan": "Продолжить лечение", "plan_steps": [{"id": str(uuid4()), "description": "План", "teeth": [26]}],
            "procedure_items": [{"id": str(uuid4()), "service_name": "Реставрация", "description": "Эмаль",
                                 "teeth": [34], "duration_minutes": 20}]})
        preview = self.choose("{{clinical.care_plan}}\n---\n{{clinical.procedures}}\n---\n{{clinical.procedure_items}}")
        plan, performed, items = preview["document_text"].split("\n---\n")
        self.assertIn("Продолжить лечение", plan)
        self.assertIn("[FDI: 26] План", plan)
        self.assertNotIn("34", plan)
        self.assertEqual(items, "1. [FDI: 34] Реставрация — Эмаль")
        self.assertEqual(performed, items)
        self.assertEqual(preview["missing_fields"], [])
        version, _ = self.save(preview)
        snapshot = read_document_revision(version)
        self.assertEqual(snapshot["visit_fields"], {})
        self.assertEqual(saved_document_layout(snapshot), preview["document_layout"])

    def test_no_contacts_on_unrelated_templates_and_no_fallback_to_another_number(self):
        self.patient_record.update(phone="")
        preview = self.choose("{{patient.phone}}", visual=False)
        self.assertEqual(preview["missing_fields"], ["patient.phone"])
        self.assertEqual(preview["document_text"], "")
        with patch("apps.medical.document_visit_fields.assert_can", side_effect=PermissionDenied):
            with self.assertRaises(PermissionDenied):
                previews.DocumentPreviewTests.preview(self)

    def test_unrequested_data_and_wrong_patient_are_rejected(self):
        with self.assertRaises(MedicalDataUnavailable):
            validate_visit_fields({"patient.phone": "unrequested"}, {"appointment.service"})
        with self.assertRaises(MedicalDataUnavailable):
            capture_visit_fields(actor=self.doctor, business=self.business, encounter=self.encounter_record,
                identity={"client_id": self.patient.client_id + 100}, fields={"appointment.service"})
        preview = self.choose("{{appointment.scheduled_at}}", visual=False)
        self.assertNotIn("+70000000001", preview["document_text"])
        version, _ = self.save(preview)
        self.assertEqual(set(read_document_revision(version)["visit_fields"]), {"appointment.scheduled_at"})

    def test_changed_schedule_blocks_save(self):
        preview = self.choose("{{appointment.scheduled_at}}")
        from datetime import timedelta
        Appointment.objects.filter(pk=self.appointment.pk).update(start_at=self.appointment.start_at - timedelta(minutes=15))
        with self.assertRaises(InvalidTransition):
            self.save(preview)
        self.assertFalse(MedicalDocumentRevision.objects.exists())

    def configure(self, names):
        from .tests_document_rule_snapshots import DocumentRuleSnapshotTests
        from .tests_document_rules import default_rule
        DocumentRuleSnapshotTests.rules(self, content={"name": "Поля приёма",
            "default": default_rule(required_fields=names), "services": []})

    def test_required_contact_not_in_template_captures_only_presence(self):
        preview = self.choose("{{appointment.service}} · {{patient.full_name}}")
        self.configure(["patient.phone", "appointment.service", "appointment.scheduled_at"])
        version, _ = self.save(preview)
        self.patient_record.update(phone="")
        snapshot = read_document_revision(version)
        self.assertNotIn("+70000000001", str(snapshot))
        self.assertEqual(set(snapshot["visit_fields"]), {"appointment.service"})
        self.assertEqual(snapshot["visit_presence"], {"patient.phone": True, "appointment.scheduled_at": True})
        self.assertTrue(all(item["present"] for item in snapshot_required_fields(snapshot)))
        with self.assertRaises(MedicalDataUnavailable):
            validate_visit_snapshot(snapshot | {"visit_presence": {"patient.phone": "true", "appointment.scheduled_at": True}})
        with self.assertRaises(MedicalDataUnavailable):
            validate_visit_snapshot(snapshot | {"visit_presence": {"patient.phone": True}})

    def test_contact_absent_at_save_is_not_filled_later_and_needs_permission(self):
        self.patient_record.update(phone="")
        preview = self.choose("{{patient.full_name}}", visual=False)
        self.configure(["patient.phone"])
        with patch("apps.medical.document_visit_fields.assert_can", side_effect=PermissionDenied):
            with self.assertRaises(PermissionDenied):
                self.save(preview)
        self.assertFalse(MedicalDocumentRevision.objects.exists())
        version, _ = self.save(preview)
        self.patient_record.update(phone="+70000000008")
        corrected = append_document_text_correction(document=version.document, author=self.doctor,
            document_text="Дополнение к тексту", reason="Изменён текст")
        for saved in (version, corrected):
            snapshot = read_document_revision(saved)
            self.assertNotIn("visit_fields", snapshot)
            self.assertEqual(snapshot_required_fields(snapshot), [{"field": "patient.phone", "present": False}])

    def test_blank_steps_do_not_supply_a_plan_and_linked_services_are_visible(self):
        from .document_rendering import render_document_text
        from .tests_document_layout import context, WHEN
        data = context()
        step = {"description": "  ", "teeth": [26]}
        data["clinical"] = {"plan_steps": [step]}
        empty = render_document_text("{{clinical.care_plan}}", data, started_at=WHEN)
        self.assertEqual(empty["document_text"], "")
        self.assertEqual(empty["missing_fields"], ["clinical.care_plan"])
        step["visit_step"] = {"id": 2, "plan_id": 1, "position": 1, "service_name": "Реставрация"}
        for note, expected in (("", "Реставрация"), ("Реставрация", "Реставрация"), ("Эмаль", "Реставрация — Эмаль")):
            step["description"] = note
            result = render_document_text("{{clinical.care_plan}}", data, started_at=WHEN)
            self.assertEqual(result["document_text"], f"1. [FDI: 26] {expected}")
