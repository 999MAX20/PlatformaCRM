import json
from datetime import datetime, timezone
from unittest.mock import patch

from django.test import TestCase, override_settings
from rest_framework.exceptions import ValidationError
from rest_framework.test import APIClient

from apps.businesses.models import Business
from .audit import MedicalAuditUnavailable
from .document_rendering import render_document_text
from .document_templates import read_template_revision
from .identity_crypto import MedicalDataUnavailable, decrypt_medical_value
from .models import MedicalDocumentTemplateRevision
from .template_layout import validate_template_layout
from . import tests_common_templates as fixtures
from .tests_patient_services import key


def example():
    blocks = [
        {"kind": "text", "text": "{{patient.full_name}}"},
        {"kind": "section", "title": "Этапы", "text": "Памятка",
         "style": {"bold": True, "italic": False, "underline": True, "align": "center"}},
        {"kind": "table", "headers": ["Врач", "Дата"],
         "rows": [["{{doctor.full_name}}", "{{encounter.date}}"], ["<b>Клиника</b>", "{{clinic.name}}"]]},
        {"kind": "plan"},
    ]
    return {"title": "План", "layout": {"schema": 1, "blocks": blocks},
        "text": "{{patient.full_name}}\n\nЭтапы\nПамятка\n\nВрач | Дата\n{{doctor.full_name}} | {{encounter.date}}"
                "\n<b>Клиника</b> | {{clinic.name}}\n\n{{clinical.plan_steps}}"}


@override_settings(MEDICAL_DATA_KEYS={"test": key(7)}, MEDICAL_DATA_ACTIVE_KEY_ID="test",
                   MEDICAL_IDENTITY_INDEX_KEY=key(8))
class VisualTemplateTests(TestCase):
    @classmethod
    def setUpTestData(cls):
        fixtures.CommonTemplateTests.setUpTestData.__func__(cls)

    def setUp(self):
        self.api = APIClient()
        self.api.force_authenticate(self.doctor)
        self.url = "/api/medical/document-templates/"
        self.scope = {"business_id": self.business.pk}

    def post(self, data, path="", command="create"):
        return self.api.post(self.url + path, self.scope | data, format="json", HTTP_IDEMPOTENCY_KEY=command)

    def read(self, result, folder=""):
        return self.api.get(f"{self.url}{folder}versions/{result['version_id']}/", self.scope)

    def test_dual_representation_is_immutable_encrypted_and_idempotent(self):
        body = example()
        response = self.post(body)
        self.assertEqual(response.status_code, 201, response.data)
        created = response.data
        self.assertTrue(self.post(body).data["replayed"])
        original = self.read(created)
        self.assertEqual(original["Cache-Control"], "no-store, private")
        self.assertEqual(original.data["layout"], body["layout"])
        self.assertEqual(original.data["template"]["text"], body["text"])
        version = MedicalDocumentTemplateRevision.objects.get(pk=created["version_id"])
        self.assertNotIn("patient.full_name", str(version.snapshot_encrypted))
        self.assertNotIn("Памятка", str(version.snapshot_encrypted))
        body["layout"]["blocks"][1]["style"]["bold"] = False
        self.assertEqual(self.post(body).status_code, 409)
        path = f"{created['id']}/draft/"
        updated = self.post(body | {"expected_revision": 1}, path, "update")
        self.assertEqual(updated.status_code, 200, updated.data)
        self.assertEqual(self.read(updated.data).data["layout"], body["layout"])
        self.assertEqual(self.read(created).data["layout"], example()["layout"])
        self.assertEqual(self.post(body | {"expected_revision": 1}, path, "stale").status_code, 409)
        self.assertEqual(MedicalDocumentTemplateRevision.objects.filter(template_id=created["id"]).count(), 2)

    def test_common_library_layout_keeps_provenance_and_exact_submitted_layout(self):
        self.api.force_authenticate(self.head)
        origin = {"code": "care_plan", "revision": 1, "language": "ru"}
        response = self.post(example() | {"library_source": origin, "metadata": {"language": "ru",
            "category": "План", "specialty": "", "service_ids": []}}, "common/")
        self.assertEqual(response.status_code, 201, response.data)
        snapshot = self.read(response.data, "common/").data
        self.assertEqual(snapshot["library_source"], origin)
        self.assertEqual(snapshot["layout"], example()["layout"])
        version = response.data["version_id"]
        submit = self.post({}, f"common/versions/{version}/submit/", "submit")
        self.assertIn(submit.status_code, (200, 201))
        review = self.api.get(f"{self.url}versions/{version}/review/", self.scope)
        self.assertEqual(review.data["layout"], snapshot["layout"])
        self.assertEqual(review.data["template"], snapshot["template"])

    def test_invalid_layout_fails_closed_before_new_version(self):
        valid = example()
        invalid = [None, True, {"schema": 2, "blocks": []}, {"schema": True, "blocks": []},
                   {"schema": 1, "blocks": []}, {"schema": 1, "blocks": [{"kind": "plan"}] * 65}]
        for layout in invalid:
            with self.subTest(layout=type(layout)):
                self.assertEqual(self.post(valid | {"layout": layout}).status_code, 400)
        for block in ({"kind": "section", "text": "x", "title": " "},
                      {"kind": "text", "text": "x", "html": "x"},
                      {"kind": "text", "text": "x", "style": {"bold": True}},
                      {"kind": "formula", "text": "x"},
                      {"kind": "plan", "patient_id": 44},
                      {"kind": "table", "headers": ["x", "y"], "rows": [["a"]]},
                      {"kind": "table", "headers": ["x"] * 7, "rows": [["a"] * 7]},
                      {"kind": "table", "headers": ["x"], "rows": [["a"]] * 41},
                      {"kind": "table", "headers": ["x"], "rows": [["a" * 2049]]},
                      {"kind": "table", "headers": ["x"], "rows": [[3]]}):
            with self.subTest(kind=block["kind"]):
                self.assertEqual(self.post(valid | {"layout": {"schema": 1, "blocks": [block]}}).status_code, 400)
        self.assertEqual(self.post(valid | {"text": "Different text"}).status_code, 400)
        self.assertFalse(MedicalDocumentTemplateRevision.objects.exists())

    def test_markers_and_limits_are_enforced_in_plain_text_and_cells(self):
        for text in ("{{patient.unknown}}", "{{}}", "{{patient.full_name", "{{ clinic.name + 4 }}", "}}", "{{{doctor.full_name}}}"):
            for block, projection in (({"kind": "text", "text": text}, text),
                    ({"kind": "table", "headers": ["x"], "rows": [[text]]}, "x\n" + text)):
                with self.subTest(text=text, kind=block["kind"]):
                    response = self.post({"title": "План", "text": projection, "layout": {"schema": 1, "blocks": [block]}})
                    self.assertEqual(response.status_code, 400)
                    self.assertNotIn(text, str(response.data))
        full = {"kind": "table", "headers": ["x"] * 6, "rows": [["a"] * 6] * 40}
        table = "\n".join(" | ".join(row) for row in [full["headers"], *full["rows"]])
        self.assertEqual(self.post({"title": "План", "text": "\n\n".join([table] * 3),
            "layout": {"schema": 1, "blocks": [full] * 3}}).status_code, 400)
        self.assertFalse(MedicalDocumentTemplateRevision.objects.exists())

    def test_exact_limits_use_the_matching_projection(self):
        def check(blocks, expected_text, *, valid):
            layout = {"schema": 1, "blocks": blocks}
            if valid:
                self.assertEqual(validate_template_layout(layout, expected_text), layout)
            else:
                with self.assertRaises(ValidationError):
                    validate_template_layout(layout, expected_text)

        for count in (64, 65):
            check([{"kind": "plan"}] * count, "\n\n".join(["{{clinical.plan_steps}}"] * count), valid=count == 64)
        for rows, cols, header, cell, valid in (
            (40, 6, "x" * 128, "a", True), (41, 6, "x", "a", False), (1, 7, "x", "a", False),
            (1, 1, "x" * 129, "a", False), (1, 1, "x", "a" * 2048, True), (1, 1, "x", "a" * 2049, False),
            (1, 1, "x\ny", "a", False), (1, 1, " ", "a", False),
        ):
            with self.subTest(rows=rows, cols=cols, header=len(header), cell=len(cell)):
                block = {"kind": "table", "headers": [header] * cols, "rows": [[cell] * cols] * rows}
                text = "\n".join(" | ".join(line) for line in [block["headers"], *block["rows"]])
                check([block], text, valid=valid)
        for size in (131072, 131073):
            text = "A" * (size - 3)
            check([{"kind": "text", "text": text}, {"kind": "text", "text": "B"}],
                  text + "\n\nB", valid=size == 131072)

    def test_old_client_can_change_reason_but_not_silently_erase_layout(self):
        old = {"title": "Старая версия", "text": "Только текст"}
        original = self.post(old).data
        self.assertNotIn("layout", self.read(original).data)
        path = f"{original['id']}/draft/"
        structured = self.post(example() | {"expected_revision": 1}, path, "structure")
        self.assertEqual(structured.status_code, 200)
        self.assertNotIn("layout", self.read(original).data)
        self.assertEqual(self.post(old | {"expected_revision": 2}, path, "flatten").status_code, 400)
        changed = self.post(old | {"text": example()["text"], "reason": "Уточнение", "expected_revision": 2},
                            path, "reason")
        self.assertEqual(self.read(changed.data).data["layout"], example()["layout"])

    def test_other_author_and_other_business_cannot_read_or_write(self):
        created = self.post(example()).data
        other = Business.objects.create(owner=self.owner, name="Other", slug="visual-other")
        self.assertEqual(self.post(example() | {"business_id": other.pk}, command="outside").status_code, 403)
        self.assertEqual(self.post(example(), "common/", "not-common").status_code, 403)
        self.api.force_authenticate(self.head)
        self.assertEqual(self.read(created).status_code, 403)
        result = self.post(example() | {"expected_revision": 1}, f"{created['id']}/draft/", "foreign")
        self.assertEqual(result.status_code, 403)
        self.assertEqual(MedicalDocumentTemplateRevision.objects.count(), 1)

    def test_failed_audit_rolls_back_and_corrupt_layout_does_not_open_as_plain_text(self):
        with patch("apps.medical.template_services.write_template_audit", side_effect=MedicalAuditUnavailable()):
            self.assertEqual(self.post(example()).status_code, 503)
        self.assertFalse(MedicalDocumentTemplateRevision.objects.exists())
        version = MedicalDocumentTemplateRevision.objects.get(pk=self.post(example()).data["version_id"])
        data = json.loads(decrypt_medical_value(version.snapshot_encrypted, business_id=self.business.pk,
            subject_id=version.pk, purpose="document_template"))
        data["layout"]["blocks"][2]["rows"].pop()
        with patch("apps.medical.document_templates.decrypt_medical_value", return_value=json.dumps(data)):
            with self.assertRaises(MedicalDataUnavailable):
                read_template_revision(version)

    def test_saved_projection_uses_existing_single_pass_renderer_and_ordered_steps(self):
        result = self.read(self.post(example()).data)
        context = {"patient_identity": {"full_name": "Алия {{doctor.full_name}}", "iin": "", "demographics": {}},
            "encounter_source": {"timezone": "UTC", "record_number": "12"}, "doctor": {"name": "Марат"},
            "business": dict(name="Клиника", legal_name="", tax_id="", address="", phone=""),
            "branch": dict(name="Филиал", address="", city="", phone=""),
            "clinical": {"plan_steps": [{"teeth": [16], "description": "Осмотр"}, {"description": "Контроль"}]}}
        rendered = render_document_text(result.data["template"]["text"], context,
                                        started_at=datetime(2026, 12, 13, tzinfo=timezone.utc))
        self.assertEqual(rendered["unknown_fields"], [])
        self.assertEqual(rendered["missing_fields"], [])
        self.assertEqual(rendered["document_text"], "Алия {{doctor.full_name}}\n\nЭтапы\nПамятка\n\nВрач | Дата\n"
            "Марат | 2026-12-13\n<b>Клиника</b> | Клиника\n\n1. [FDI: 16] Осмотр\n2. Контроль")
