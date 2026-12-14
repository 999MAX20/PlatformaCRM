from io import BytesIO
from unittest.mock import patch
from uuid import uuid4

from django.test import TestCase, override_settings
from docx import Document
from pypdf import PdfReader
from rest_framework.exceptions import PermissionDenied

from . import tests_document_docx_export as exports, tests_document_previews as previews
from . import tests_document_template_source as documents, tests_template_docx as templates
from .common_template_services import save_common_template_draft
from .document_artifact_content import read_document_artifact_manifest
from .document_artifact_services import (
    prepare_document_draft_docx, prepare_document_draft_pdf, read_document_draft_docx, read_document_draft_pdf,
)
from .document_content import append_document_text_correction, read_document_revision
from .document_layout import saved_document_layout
from .tests_document_layout import example
from . import tests_encounter_services as encounters
from .tests_patient_services import key


def template_fields():
    source = example()
    return {**source["template"], "layout": source["layout"],
            "metadata": {"language": "ru", "category": "План", "specialty": "", "service_ids": []}}


@override_settings(MEDICAL_DATA_KEYS={"test": key(7)}, MEDICAL_DATA_ACTIVE_KEY_ID="test",
                   MEDICAL_IDENTITY_INDEX_KEY=key(8), USE_S3=False)
class SavedPlanLayoutTests(TestCase):
    @classmethod
    def setUpTestData(cls):
        exports.DocumentDOCXExportTests.setUpTestData.__func__(cls)

    def setUp(self):
        exports.DocumentDOCXExportTests.setUp(self)
        self.template, _ = save_common_template_draft(actor=self.head, business_id=self.business.pk,
            template_id=self.template.template_id, expected_revision=1, **template_fields(), idempotency_key="plan")
        documents.DocumentTemplateSourceTests.approve(self)
        encounters.PrimaryEncounterDraftTests.save(self, content={"plan_steps": [
            {"id": str(uuid4()), "teeth": [16, 17], "description": "Этап осмотра"},
            {"id": str(uuid4()), "description": "Повторное посещение"},
        ]})
        self.preview = previews.DocumentPreviewTests.preview(self)
        self.version, _ = documents.DocumentTemplateSourceTests.save(self,
            document_text=self.preview["document_text"], expected_source_digest=self.preview["source_digest"],
            expected_encounter_revision=self.preview["encounter_revision"], idempotency_key="plan-visit")
        self.scope["version_id"] = self.version.pk

    def test_preview_both_downloads_and_replay_use_only_the_same_immutable_visit(self):
        before = read_document_revision(self.version)
        self.assertEqual(before["template_layout"], example()["layout"])
        self.assertEqual(saved_document_layout(before), self.preview["document_layout"])
        self.assertEqual(self.preview["document_layout"]["blocks"][2]["headers"], [["Этап"], ["Зубы"], ["Описание"]])
        encounters.PrimaryEncounterDraftTests.save(self, expected_revision=2, idempotency_key="later",
            content={"plan_steps": [{"id": str(uuid4()), "description": "Другая версия"}]})
        save_common_template_draft(actor=self.head, business_id=self.business.pk, template_id=self.template.template_id,
            expected_revision=2, title="Заменённый план", text="Другая версия", idempotency_key="future",
            layout={"schema": 1, "blocks": [{"kind": "text", "text": "Другая версия"}]})
        for fmt, prepare, read in (("docx", prepare_document_draft_docx, read_document_draft_docx),
                                   ("pdf", prepare_document_draft_pdf, read_document_draft_pdf)):
            with self.subTest(fmt=fmt):
                item, replay = prepare(**self.scope)
                self.assertFalse(replay)
                self.assertEqual(read_document_artifact_manifest(item)["renderer"], f"draft-{fmt}-v2")
                body = exports.DocumentDOCXExportTests.clean(self, item)
                if fmt == "docx":
                    word = Document(BytesIO(body))
                    self.assertEqual(len(word.tables), 2)
                    table = word.tables[1]
                    self.assertEqual([[cell.text for cell in row.cells] for row in table.rows],
                        [["Этап", "Зубы", "Описание"], ["1", "16, 17", "Этап осмотра"], ["2", "—", "Повторное посещение"]])
                    self.assertTrue(next(p for p in word.paragraphs if p.text == "План").runs[0].italic)
                else:
                    text = "\n".join(page.extract_text() for page in PdfReader(BytesIO(body)).pages)
                    self.assertIn("Этап осмотра", text)
                    self.assertIn("16, 17", text)
                    self.assertIn("Повторное посещение", text)
                    self.assertNotIn("Другая версия", text)
                same, repeated = prepare(**self.scope)
                self.assertTrue(repeated)
                self.assertEqual(same.pk, item.pk)
                self.assertEqual(read(**self.scope), body)
        self.assertEqual(read_document_revision(self.version), before)

    def test_correction_preserves_the_grid_and_does_not_mutate_the_previous_version(self):
        new = append_document_text_correction(document=self.version.document, author=self.doctor,
            document_text=self.preview["document_text"].replace("Этап осмотра", "Уточнение"), reason="Уточнён этап")
        layout = saved_document_layout(read_document_revision(new))
        self.assertEqual(layout["blocks"][2]["rows"][0][2], ["Уточнение"])
        self.assertEqual(saved_document_layout(read_document_revision(self.version)), self.preview["document_layout"])

    def test_layout_provides_no_access_to_another_actor(self):
        for prepare in (prepare_document_draft_docx, prepare_document_draft_pdf):
            with self.assertRaises(PermissionDenied):
                prepare(**(self.scope | {"actor": self.head}))


@override_settings(MEDICAL_DATA_KEYS={"test": key(7)}, MEDICAL_DATA_ACTIVE_KEY_ID="test", MEDICAL_IDENTITY_INDEX_KEY=key(8))
class TemplatePlanLayoutTests(TestCase):
    @classmethod
    def setUpTestData(cls):
        templates.TemplateDocxTests.setUpTestData.__func__(cls)

    @patch("apps.medical.template_docx.scan_stream", side_effect=templates.clean)
    def test_download_blank_template_has_native_tables_and_literal_variables(self, scanner):
        self.version, _ = templates.TemplateDocxTests.save(self, **template_fields())
        templates.TemplateDocxTests.configure(self)
        body = templates.TemplateDocxTests.download(self)
        self.assertEqual(body, templates.TemplateDocxTests.download(self))
        doc = Document(BytesIO(body))
        self.assertEqual(len(doc.tables), 2)
        self.assertEqual(doc.tables[0].cell(1, 1).text, "{{patient.full_name}}")
        self.assertEqual(doc.tables[1].cell(1, 2).text, "{{clinical.plan_steps}}")
        self.assertTrue(next(p for p in doc.paragraphs if p.text == "План").runs[0].bold)
        self.assertTrue(scanner.called)
