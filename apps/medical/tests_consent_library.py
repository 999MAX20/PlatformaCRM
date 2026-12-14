from datetime import timedelta
from io import BytesIO
from uuid import uuid4

from django.test import SimpleTestCase, TestCase, override_settings
from docx import Document
from pypdf import PdfReader
from rest_framework.exceptions import PermissionDenied, ValidationError
from rest_framework.test import APIClient

from apps.scheduling.models import Appointment
from apps.services.models import Service
from . import tests_document_layout as layout, tests_document_template_source as documents
from . import tests_encounter_services as encounters
from .common_template_services import save_common_template_draft
from .consents.catalog import CONSENTS, EDITIONS, WRITING_LINE, consent_entry
from .document_content import read_document_revision
from .document_docx import render_draft_docx
from .document_layout import saved_document_layout
from .document_pdf import render_draft_pdf
from .document_previews import preview_document_template
from .document_print_snapshot import draft_print_snapshot
from .document_rendering import DOCUMENT_FIELDS
from .document_templates import read_template_revision
from .models import MedicalDocument, MedicalDocumentTemplateRevision, MedicalEncounter
from .template_library import validate_library_source
from .tests_patient_services import key


def as_draft(row, language):
    blocks = row["layout"]["blocks"]
    return {
        "title": row["code"], "layout": row["layout"],
        "text": "\n\n".join((b["title"] + "\n" if b["kind"] == "section" else "") + b["text"] for b in blocks),
        "metadata": {"language": language, "category": "ИДС", "specialty": "", "service_ids": []},
        "library_source": {"language": language, "code": row["code"], "revision": row["revision"]},
    }


class ConsentEditionTests(SimpleTestCase):
    def test_every_profile_and_language_renders_the_same_patient_and_only_the_intended_plan(self):
        self.assertEqual(len(CONSENTS), 11)
        self.assertEqual(set(EDITIONS), {"ru", "kk", "en"})
        data = layout.context()
        data["patient_identity"].update(full_name="Дана Алимова", iin="000000000000",
                                        demographics={"date_of_birth": "2000-12-14"})
        data["visit_fields"] = {"appointment.service": "Осмотр стоматолога"}
        data["business"]["name"] = "Самал"
        data["branch"]["name"] = "Алатау"
        data["clinical"] = {"diagnosis": "K02.1", "plan": "Два этапа",
            "plan_steps": [{"description": "Восстановление", "teeth": [16]}],
            "procedures": "Выполненная процедура другого типа"}
        for lang, edition in EDITIONS.items():
            for section in ("scope", "purpose", "procedure", "risks", "alternatives", "delay", "follow_up"):
                self.assertEqual(len({getattr(p, section) for p in edition.PROFILES.values()}), 11, (lang, section))
            for code in CONSENTS:
                with self.subTest(code=code, lang=lang):
                    row = consent_entry(code, lang) | {"code": code, "revision": 2}
                    draft = as_draft(row, lang)
                    self.assertFalse(set(row["fields"]) - set(DOCUMENT_FIELDS))
                    self.assertNotIn("patient.phone", row["fields"])
                    self.assertEqual(draft["text"].count(WRITING_LINE), 2)
                    self.assertEqual(validate_library_source(draft["library_source"]), draft["library_source"])
                    source = {**draft, "template": {"title": code, "text": draft["text"]}}
                    result = layout.render(data, source)
                    self.assertEqual((result["unknown_fields"], result["missing_fields"]), ([], []))
                    text = result["document_text"]
                    self.assertNotIn("{{", text)
                    self.assertNotIn(data["clinical"]["procedures"], text)
                    for value in ("Дана Алимова", "000000000000", "2000-12-14", "25", "МК-7", "Самал",
                                  "Алатау", "Арман Сериков", "13.12.2026 12:30", "Осмотр стоматолога"):
                        self.assertIn(value, text)
                    for value in ("K02.1", "Два этапа", "[FDI: 16] Восстановление"):
                        self.assertEqual(value in text, code != "general_consent")
                    for title in edition.HEADINGS:
                        self.assertIn(title, text)
                    self.assertTrue(text.endswith(edition.DECISION[1]))
                    self.assertIsNotNone(result["document_layout"])

    def test_export_keeps_localized_body_and_unfilled_decision(self):
        for language, edition in EDITIONS.items():
            with self.subTest(language=language):
                draft = as_draft(consent_entry("caries_consent", language) |
                                 {"code": "caries_consent", "revision": 2}, language)
                source = {**draft, "template": {"title": draft["title"], "text": draft["text"]}}
                data = layout.context()
                data["patient_identity"]["full_name"] = "Аяжан Ермек"
                data["clinical"] = {"diagnosis": "K02.1", "plan_steps": [{"teeth": [26], "description": "План"}]}
                printing = layout.print_data(source, data, language=language)
                word = Document(BytesIO(render_draft_docx(printing)))
                pages = PdfReader(BytesIO(render_draft_pdf(printing))).pages
                for text in ("\n".join(p.text for p in word.paragraphs), "\n".join(page.extract_text() for page in pages)):
                    compact = "".join(text.split())
                    self.assertNotIn("{{", compact)
                    for value in ("Аяжан Ермек", "K02.1", "[FDI: 26]", *edition.HEADINGS, edition.DECISION[0],
                                  edition.PROFILES["caries"].risks[:55], "____________________"):
                        self.assertIn("".join(value.split()), compact)

    def test_print_includes_verified_identity_once_and_preserves_it_if_the_heading_is_edited(self):
        for lang in EDITIONS:
            with self.subTest(language=lang):
                draft = as_draft(consent_entry("caries_consent", lang) | {"code": "caries_consent", "revision": 2}, lang)
                source = {**draft, "template": {"title": draft["title"], "text": draft["text"]}}
                data = layout.context()
                data["patient_identity"].update(full_name="Дана Алимова", iin="000000000000")
                data["business"].update(name="Самал", legal_name="Клиника на площади", brand_logo_url="")
                data["branch"]["name"] = "Алатау"
                data["doctor"]["member_id"] = 1
                data["encounter_source"]["started_at"] = layout.WHEN.isoformat()
                data["visit_fields"] = {"appointment.service": "Реставрация"}
                data["medical_credentials"] = {"clinic": {"content": {"license": "Лицензия-13"}}, "clinician": None}
                text = layout.render(data, source)["document_text"].replace(WRITING_LINE, "26", 1)
                snapshot = {**data, "performed_by": data["doctor"], "prepared_by": {"name": "Айна Омарова"},
                    "template": source["template"], "document_text": text, "template_layout": draft["layout"],
                    "template_language": lang}
                args = {"language": lang, "created_at": layout.WHEN, "revision": 1}
                printed = draft_print_snapshot(snapshot=snapshot, **args)
                self.assertEqual(printed.text, text)
                self.assertIsNotNone(printed.layout)
                meta = "\n".join((*printed.clinic_lines, *printed.identity_lines))
                for field in ("Лицензия-13", "Клиника на площади", "Айна Омарова"):
                    self.assertIn(field, meta)
                changed = snapshot | {"document_text": text.replace("Дана Алимова", "Другое имя")}
                fallback = draft_print_snapshot(snapshot=changed, **args)
                for field in ("000000000000", "Дана Алимова", "Самал", "Алатау", "Арман Сериков", "МК-7"):
                    self.assertEqual(text.count(field), 1)
                    self.assertNotIn(field, meta)
                    self.assertIn(field, "\n".join((*fallback.clinic_lines, *fallback.identity_lines)))

    def test_retired_structure_is_readable_for_history_but_not_new_copies(self):
        old = {"code": "caries_consent", "revision": 1, "language": "ru"}
        self.assertEqual(validate_library_source(old, historical=True), old)
        with self.assertRaises(ValidationError):
            validate_library_source(old)
        for protected in ("invasive_consent", "dental_form_058", "dental_form_057"):
            with self.assertRaises(ValidationError):
                validate_library_source(old | {"code": protected, "revision": 2}, historical=True)


@override_settings(MEDICAL_DATA_KEYS={"test": key(7)}, MEDICAL_DATA_ACTIVE_KEY_ID="test",
                   MEDICAL_IDENTITY_INDEX_KEY=key(8))
class ConsentVisitTests(TestCase):
    @classmethod
    def setUpTestData(cls):
        documents.DocumentTemplateSourceTests.setUpTestData.__func__(cls)

    def setUp(self):
        documents.DocumentTemplateSourceTests.setUp(self)
        self.api = APIClient()
        self.api.force_authenticate(self.doctor)
        self.url = "/api/medical/document-templates/library/"
        self.scope = {"business_id": self.business.pk}

    def catalog(self, language):
        response = self.api.get(self.url, self.scope | {"language": language})
        self.assertEqual(response.status_code, 200)
        self.assertEqual(response.data["language"], language)
        return {row["code"]: row for row in response.data["results"]}

    def test_catalog_language_is_explicit_and_no_existing_template_is_changed(self):
        for language, edition in EDITIONS.items():
            rows = self.catalog(language)
            self.assertEqual(set(CONSENTS), {code for code, row in rows.items() if "layout" in row})
            for code, row in rows.items():
                self.assertEqual(row["revision"], 2 if code in CONSENTS else 1)
                if code in CONSENTS:
                    self.assertEqual(row["layout"]["blocks"][0]["text"], edition.HEADER)
                    self.assertEqual(row["layout"]["blocks"][-1]["text"], edition.DECISION[1])
        self.assertEqual(self.api.get(self.url, self.scope | {"language": "de"}).status_code, 400)
        self.assertEqual(self.api.get(self.url, self.scope).data["language"], "ru")
        self.assertEqual(MedicalDocumentTemplateRevision.objects.count(), 1)
        self.assertFalse(MedicalDocument.objects.exists())

    def preview(self, encounter, visit):
        return preview_document_template(actor=self.doctor, **self.scope, patient_id=self.patient.pk,
            template_version_id=self.template.pk, encounter_id=encounter.pk, appointment_id=visit.pk)

    def test_two_visits_keep_service_diagnosis_and_plan_separate_in_approved_draft(self):
        from .encounter_content import append_encounter_revision
        first = Service.objects.create(business=self.business, name="Восстановление зуба")
        Appointment.objects.filter(pk=self.appointment.pk).update(service=first)
        encounters.PrimaryEncounterDraftTests.save(self, content={"diagnosis": "K02.1", "plan": "Первый этап",
            "plan_steps": [{"id": str(uuid4()), "description": "Реставрация", "teeth": [26]}]})
        second = Appointment.objects.create(business=self.business, branch=self.first,
            client_id=self.patient.client_id, resource=self.appointment.resource,
            service=Service.objects.create(business=self.business, name="Контроль пломбы"),
            start_at=self.appointment.start_at + timedelta(days=2), end_at=self.appointment.end_at + timedelta(days=2))
        exam = MedicalEncounter.objects.create(business=self.business, record=self.record, patient=self.patient,
            branch=self.first, appointment=second, primary_clinician=self.member)
        append_encounter_revision(encounter=exam, author=self.doctor, content={"diagnosis": "K02.0", "plan": "Наблюдение"})
        draft = as_draft(self.catalog("ru")["caries_consent"], "ru")
        self.template, _ = save_common_template_draft(actor=self.head, **self.scope, **draft, idempotency_key="consent")
        self.assertEqual(read_template_revision(self.template)["library_source"], draft["library_source"])
        with self.assertRaises(PermissionDenied):
            self.preview(self.encounter_record, self.appointment)
        documents.DocumentTemplateSourceTests.approve(self)
        later = self.preview(exam, second)
        earlier = self.preview(self.encounter_record, self.appointment)
        # An appointment can be the read basis for the same patient's history.
        # Only the selected, separately authorized encounter supplies document facts.
        from_history = self.preview(self.encounter_record, second)
        self.assertEqual(from_history["source_digest"], earlier["source_digest"])
        self.assertEqual(from_history["document_text"], earlier["document_text"])
        with self.assertRaises(PermissionDenied):
            self.preview(self.encounter_record, Appointment(pk=second.pk + 100))
        for name in ("Восстановление зуба", "K02.1", "Первый этап", "[FDI: 26] Реставрация"):
            self.assertIn(name, earlier["document_text"])
            self.assertNotIn(name, later["document_text"])
        for name in ("Контроль пломбы", "K02.0", "Наблюдение"):
            self.assertIn(name, later["document_text"])
            self.assertNotIn(name, earlier["document_text"])
        scope = "26, жевательная поверхность\nПрямая реставрация"
        discussion = "Обсудили чувствительность\nИндивидуальные вопросы и ответы врача"
        text = earlier["document_text"].replace(WRITING_LINE, scope, 1)
        text = text.replace(WRITING_LINE, discussion, 1)
        version, _ = documents.DocumentTemplateSourceTests.save(self, document_text=text,
            expected_source_digest=earlier["source_digest"], expected_encounter_revision=earlier["encounter_revision"])
        Service.objects.filter(pk=first.pk).update(name="Новое название")
        snapshot = read_document_revision(version)
        self.assertEqual(snapshot["document_text"], text)
        self.assertEqual(snapshot["visit_fields"], {"appointment.service": "Восстановление зуба"})
        self.assertEqual(snapshot["template_layout"], draft["layout"])
        blocks = saved_document_layout(snapshot)["blocks"]
        self.assertEqual(blocks[2]["text"], [scope])
        self.assertEqual(blocks[-3]["text"], [discussion])
        self.assertEqual(blocks[-1]["text"], [EDITIONS["ru"].DECISION[1]])
        altered = snapshot | {"document_text": text.replace(EDITIONS["ru"].HEADINGS[0], "Новый раздел")}
        self.assertIsNone(saved_document_layout(altered))
        altered = snapshot | {"document_text": text.replace(EDITIONS["ru"].DECISION[1], "Иное решение")}
        self.assertIsNone(saved_document_layout(altered))
        self.assertEqual(version.document.state, "draft")
        self.assertEqual(version.document.encounter_id, self.encounter_record.pk)
        self.assertNotIn("Восстановление зуба", version.snapshot_encrypted)
