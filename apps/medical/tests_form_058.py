from django.test import SimpleTestCase

from .encounter_content import CLINICAL_FIELDS
from .form_058 import build_form_058_data, form_058_tooth_findings


class Form058FindingsTests(SimpleTestCase):
    def test_form_data_distinguishes_missing_fields_and_inapplicable_treatment(self):
        context = {
            "patient_identity": {"full_name": "Demo", "iin": None, "demographics": {"locality": "Demo city"}},
            "encounter_source": {"record_number": "058-DEMO"},
            "doctor": {"name": "Doctor"},
            "business": {},
            "branch": {},
            "clinical": {"plan_steps": [{"description": "Follow-up"}],
                         "not_applicable": {"procedures": "Consultation only"}},
        }
        result = build_form_058_data(context=context, tooth_findings=[{"tooth": 16}, {"tooth": 16}])
        self.assertEqual(result["profile"]["address"], "Demo city")
        self.assertEqual(result["field_statuses"]["patient"]["iin"], "missing")
        self.assertEqual(result["field_statuses"]["patient"]["insurer"], "optional")
        self.assertEqual(result["field_statuses"]["clinical"]["plan"], "filled")
        self.assertEqual(result["field_statuses"]["clinical"]["procedures"], "not_applicable")
        self.assertEqual(result["tooth_count"], 1)
        self.assertFalse(result["ready"])
        self.assertIn("patient.iin", result["missing_fields"])
        self.assertIn("clinical.examination", result["missing_fields"])
        self.assertNotIn("clinical.procedures", result["missing_fields"])
        self.assertEqual(len(result["missing_fields"]), result["counts"]["missing"])

    def test_form_requires_recorded_diagnosis_and_exam_and_accepts_justified_sections(self):
        clinical = dict.fromkeys(CLINICAL_FIELDS, "Recorded section")
        clinical.pop("investigation_results")
        clinical["not_applicable"] = {"investigation_results": "No additional studies performed"}
        context = {
            "patient_identity": {"full_name": "Synthetic patient", "iin": "000000000000",
                                 "demographics": {"date_of_birth": "1985-01-15", "sex": "female",
                                                  "address": "Synthetic address"}},
            "encounter_source": {"record_number": "058-DEMO"},
            "doctor": {"name": "Synthetic doctor"},
            "business": {},
            "branch": {},
            "clinical": clinical,
        }
        ready = build_form_058_data(context=context, tooth_findings=[])
        self.assertTrue(ready["ready"])
        self.assertEqual(ready["missing_fields"], [])
        for field in ("diagnosis", "examination"):
            clinical.pop(field)
            clinical["not_applicable"][field] = "Not applicable"
        blocked = build_form_058_data(context=context, tooth_findings=[])
        self.assertFalse(blocked["ready"])
        self.assertCountEqual(blocked["missing_fields"], ["clinical.diagnosis", "clinical.examination"])

    def test_printable_findings_keep_statuses_and_legacy_text(self):
        def row(tooth, status=None, observation="", diagnosis="", surface=""):
            return dict(tooth=tooth, tooth_status=status, observation=observation,
                        diagnosis=diagnosis, surface=surface, history_id=tooth)

        observations = [
            row(51, observation="  Наблюдение  ", surface="M"),
            row(11, "no_findings"), row(12, "not_examined"),
            row(13, "no_findings", diagnosis="Отметка врача"),
            row(14, "caries"), row(15, "filling"), row(16, "crown"),
            row(17, "implant"), row(18, "absent"), row(21, "treated"),
        ]
        results = form_058_tooth_findings(observations)
        self.assertEqual([item["tooth"] for item in results], [13, 14, 15, 16, 17, 18, 21, 51])
        self.assertEqual([item["status"] for item in results],
                         [None, "caries", "filling", "crown", "implant", "absent", "treated", None])
        self.assertEqual(results[0]["diagnosis"], "Отметка врача")
        self.assertEqual(results[-1], dict(tooth=51, status=None, diagnosis="",
                                           observation="Наблюдение", surface="M", source_history_id=51))
