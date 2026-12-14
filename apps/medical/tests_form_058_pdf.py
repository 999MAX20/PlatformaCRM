from datetime import datetime, timedelta, timezone
from hashlib import sha256
from io import BytesIO
from unittest.mock import patch

from django.test import SimpleTestCase, TestCase, override_settings
from django.utils.timezone import now
from pypdf import PdfReader
from rest_framework.test import APIClient

from apps.medical.employee_test_data import import_employee_fixtures
from apps.businesses.models import RolePermission
from . import tests_document_services as fixtures
from .document_pdf import DocumentRenderUnavailable
from .encounter_content import CLINICAL_FIELDS, append_encounter_revision
from .encounter_services import save_primary_encounter_draft
from .form_058_child_exam import SECTIONS as CHILD_SECTIONS, TITLE as CHILD_TITLE
from .form_058_diary import Form058Visit
from .form_058_pdf import render_form_058_draft
from .models import MedicalAuditEvent, MedicalDocument, MedicalDocumentArtifact, MedicalEncounter, TreatmentParticipation
from .tests_patient_services import key
from .tooth_services import save_primary_tooth_observation


class Form058PdfContext:
    def setUp(self):
        self.stamp = datetime(2026, 11, 26, 11, 30, tzinfo=timezone.utc)
        self.context = {
            "patient_identity": {"full_name": "Вымышленный пациент", "iin": "000000000000",
                                 "demographics": {"date_of_birth": "1985-11-27", "sex": "female",
                                                  "address": "Условный адрес"}},
            "encounter_source": {"record_number": "MODEL-197", "started_at": self.stamp.isoformat(),
                                 "timezone": "Asia/Almaty"},
            "doctor": {"name": "Вымышленный врач"},
            "business": {"name": "Учебная клиника"},
            "branch": {},
            "clinical": dict.fromkeys(CLINICAL_FIELDS, "Записанное значение"),
        }


class Form058PdfTests(Form058PdfContext, SimpleTestCase):
    def test_pdf_keeps_visit_time_and_saved_findings(self):
        finding = dict(tooth=16, surface="", status="treated", diagnosis="", observation="Наблюдение за зубом")
        body = render_form_058_draft(context=self.context, tooth_findings=[finding], created_at=self.stamp)
        text = "\n".join(page.extract_text() for page in PdfReader(BytesIO(body)).pages)
        for content in ("Черновик", "MODEL-197", "26.11.2026 16:30", "40 · на дату первого осмотра",
                        "11. Диагноз", "Записанное значение", "Зуб 16: Вылечен"):
            self.assertIn(content, text)
        self.assertNotIn("Зуб 17", text)
        self.assertNotIn("Молочные зубы", text)
        self.assertNotIn(CHILD_TITLE, text)

    def test_pdf_shows_primary_teeth_in_their_own_formula(self):
        permanent = dict(tooth=16, surface="", status="treated", diagnosis="", observation="")
        primary = dict(tooth=55, surface="", status="caries", diagnosis="", observation="")
        surface = dict(primary, surface="O", status="filling")
        for findings in ([primary, surface], [permanent, primary, surface]):
            with self.subTest(teeth=[finding["tooth"] for finding in findings]):
                pdf = render_form_058_draft(context=self.context, tooth_findings=findings, created_at=self.stamp)
                pages = [page.extract_text() for page in PdfReader(BytesIO(pdf)).pages]
                page = next(text for text in pages if "Осмотр полости рта, состояние зубов" in text)
                formula = page.split("Осмотр полости рта, состояние зубов", 1)[1].split("Пустая клетка:", 1)[0]
                self.assertIn("Молочные зубы", formula)
                self.assertIn("55 54 53 52 51 61 62 63 64 65", " ".join(formula.split()))
                self.assertIn("85 84 83 82 81 71 72 73 74 75", " ".join(formula.split()))
                self.assertRegex(formula, r"65\s+Состояние\s+C\s+Нижняя")
                self.assertEqual("Постоянные зубы" in formula, permanent in findings)
                self.assertEqual("18 17 16 15 14 13 12 11" in " ".join(formula.split()), permanent in findings)
                self.assertIn("Зуб 55: Кариес", "\n".join(pages))
                self.assertIn("Зуб 55: O · Пломба", "\n".join(pages))

    def test_child_sheet_prints_all_recorded_fields_in_order_after_the_main_card(self):
        fields = [field for _, section_fields in CHILD_SECTIONS for field, _ in section_fields]
        self.assertEqual(len(fields), 30)
        values = {field: f"Проверочное значение {index:02d}." for index, field in enumerate(fields)}
        self.context["clinical"]["form_058_child_exam"] = values
        body = render_form_058_draft(context=self.context, tooth_findings=[], created_at=self.stamp)
        pages = [page.extract_text() for page in PdfReader(BytesIO(body)).pages]
        first_child_page = next(index for index, text in enumerate(pages) if CHILD_TITLE in text)
        self.assertGreater(first_child_page, 0)
        self.assertIn("22. Рекомендации", "\n".join(pages[:first_child_page]))
        child = "\n".join(pages[first_child_page:])
        self.assertIn("MODEL-197", child)
        offsets = [child.index(value) for value in values.values()]
        self.assertEqual(offsets, sorted(offsets))

    def test_missing_iin_prevents_pdf_generation(self):
        self.context["patient_identity"]["iin"] = None
        with self.assertRaises(DocumentRenderUnavailable):
            render_form_058_draft(context=self.context, tooth_findings=[], created_at=self.stamp)

    def test_recommendations_are_optional_and_print_separately_from_the_plan(self):
        clinical = self.context["clinical"]
        clinical["plan"] = "План для графы двадцать"
        clinical["recommendations"] = "Текст рекомендаций для отдельной графы"
        for expected in ("Текст рекомендаций для отдельной графы", "—"):
            body = render_form_058_draft(context=self.context, tooth_findings=[], created_at=self.stamp)
            text = "\n".join(page.extract_text() for page in PdfReader(BytesIO(body)).pages)
            plan = text.split("20. План обследования, лечения", 1)[1].split("21. Результаты лечения", 1)[0]
            self.assertIn("План для графы двадцать", plan)
            self.assertNotIn("Текст рекомендаций", plan)
            self.assertIn(f"22. Рекомендации\n{expected}", text)
            clinical.pop("recommendations", None)

    def test_diary_continues_across_pages_without_losing_entries(self):
        visits = [Form058Visit(self.stamp + timedelta(days=index), f"Запись дневника {index:02d}. " * 7,
            "Учебный диагноз", "Вымышленный врач", 482) for index in range(24)]
        body = render_form_058_draft(context=self.context, tooth_findings=[], created_at=self.stamp, diary=visits)
        pages = [page.extract_text() for page in PdfReader(BytesIO(body)).pages]
        diary_pages = [page for page in pages if "ID 482" in page]
        self.assertGreater(len(diary_pages), 1)
        for page in diary_pages:
            self.assertIn("Текст осмотра", page)
        diary = "\n".join(diary_pages)
        self.assertEqual(diary.count("ID 482"), len(visits))
        offsets = [diary.index(f"Запись дневника {index:02d}.") for index in range(len(visits))]
        self.assertEqual(offsets, sorted(offsets))


@override_settings(MEDICAL_DATA_KEYS={"test": key(7)}, MEDICAL_DATA_ACTIVE_KEY_ID="test",
                   MEDICAL_IDENTITY_INDEX_KEY=key(8))
class Form058PdfAPITests(Form058PdfContext, TestCase):
    @classmethod
    def setUpTestData(cls):
        fixtures.DocumentServiceTests.setUpTestData.__func__(cls)

    def setUp(self):
        super().setUp()
        fixtures.DocumentServiceTests.setUp(self)
        self.client = APIClient()
        self.client.force_authenticate(self.doctor)
        self.url = f"/api/medical/encounters/{self.encounter_record.pk}/form-058-preview/"
        self.scope = {"business_id": self.business.pk, "patient_id": self.patient.pk,
                      "appointment_id": self.appointment.pk}

    def test_pdf_is_private_and_audited_without_creating_document(self):
        with patch("apps.medical.form_058_preview.document_source_context", return_value=self.context):
            response = self.client.get(self.url, self.scope)
        self.assertEqual(response.status_code, 200, getattr(response, "data", None))
        self.assertEqual(response["Content-Type"], "application/pdf")
        self.assertEqual(response["Cache-Control"], "no-store, private")
        self.assertTrue(response.content.startswith(b"%PDF-"))
        self.assertTrue(MedicalAuditEvent.objects.filter(action="read", encounter_version=self.first_version).exists())
        self.assertFalse(MedicalDocument.objects.exists())

    def test_missing_iin_returns_addressable_field(self):
        self.context["patient_identity"]["iin"] = None
        with patch("apps.medical.form_058_preview.document_source_context", return_value=self.context):
            response = self.client.get(self.url, self.scope)
        self.assertEqual(response.status_code, 400, response.data)
        self.assertIn("patient.iin", str(response.data))
        self.assertFalse(MedicalDocument.objects.exists())

    def test_open_encounter_readiness_returns_missing_keys_from_latest_saved_revision(self):
        url = self.url.replace("form-058-preview", "form-058-readiness")
        self.doctor.full_name = self.context["doctor"]["name"]
        self.doctor.save(update_fields=["full_name"])
        content = {field: "Synthetic visit content" for field in CLINICAL_FIELDS
                   if field not in {"bite", "investigation_results"}}
        content["not_applicable"] = {"investigation_results": "No investigations performed"}
        actor_scope = {"actor": self.doctor, "business_id": self.business.pk, "patient_id": self.patient.pk,
                       "encounter_id": self.encounter_record.pk}
        version, _ = save_primary_encounter_draft(**actor_scope, expected_revision=self.first_version.revision,
            content=content, idempotency_key="form-058-check-gaps")
        profile = {field: self.context[field] for field in ("patient_identity", "encounter_source")}
        with patch("apps.medical.document_rendering.capture_document_identity", return_value=profile):
            response = self.client.get(url, self.scope)
            self.assertEqual(response.status_code, 200, response.data)
            self.assertEqual(response["Cache-Control"], "no-store, private")
            self.assertEqual(response.data, {"ready": False, "missing_fields": ["clinical.bite"],
                "source_version_id": version.pk, "patient_revision": self.patient.revision, "saved_version": None})
            content["bite"] = "Synthetic exam finding"
            updated, _ = save_primary_encounter_draft(**actor_scope, expected_revision=version.revision,
                content=content, idempotency_key="form-058-check-fixed")
            response = self.client.get(url, self.scope)
            self.assertEqual(response.status_code, 200, response.data)
            self.assertTrue(response.data["ready"])
            self.assertEqual(response.data["source_version_id"], updated.pk)
            self.assertIsNone(response.data["saved_version"])
        self.assertTrue(MedicalAuditEvent.objects.filter(action="read", encounter_version=version).exists())
        self.assertFalse(MedicalDocument.objects.exists())

    def test_open_readiness_denies_unrelated_user_tenant_branch_and_revoked_permission(self):
        url = self.url.replace("form-058-preview", "form-058-readiness")
        other = type(self.business).objects.create(owner=self.owner, name="Foreign readiness clinic", slug="foreign-readiness-clinic")
        with patch("apps.medical.form_058_preview.document_source_context") as source_context:
            self.assertEqual(self.client.get(url, self.scope | {"business_id": other.pk}).status_code, 403)
            self.client.force_authenticate(self.owner)
            self.assertEqual(self.client.get(url, self.scope).status_code, 403)
            self.client.force_authenticate(self.doctor)
            self.assignment.branches.clear()
            import_employee_fixtures()
            self.assertEqual(self.client.get(url, self.scope).status_code, 403)
            self.assignment.branches.add(self.first)
            RolePermission.objects.filter(business_role=self.role, resource="medical_documents", action="create").update(is_allowed=False)
            import_employee_fixtures()
            self.assertEqual(self.client.get(url, self.scope).status_code, 403)
            source_context.assert_not_called()

    def test_director_cannot_generate_new_form_for_colleagues_exam(self):
        self.client.force_authenticate(self.owner)
        with patch("apps.medical.form_058_preview.document_source_context") as source_context:
            response = self.client.get(self.url, self.scope)
        self.assertEqual(response.status_code, 403, response.data)
        source_context.assert_not_called()

    def test_finalized_preview_requires_active_participation(self):
        participation = self._finalize_for_documents()
        scope = self.scope | {"participation_id": participation.pk}
        with patch("apps.medical.form_058_preview.document_source_context", return_value=self.context):
            response = self.client.get(self.url, scope)
        self.assertEqual(response.status_code, 200, getattr(response, "data", None))
        self.assertTrue(response.content.startswith(b"%PDF-"))
        self.assertEqual(self.client.get(self.url, self.scope).status_code, 403)
        self.assertFalse(MedicalDocument.objects.exists())
        self._end_participation(participation)
        self.assertEqual(self.client.get(self.url, scope).status_code, 403)

    def test_diary_reads_closed_visits_in_order_and_audits_only_in_scope_revisions(self):
        cutoff = now()
        contact_time = cutoff - timedelta(days=5)
        MedicalEncounter.objects.filter(pk=self.encounter_record.pk).update(started_at=contact_time)
        first = self._diary_visit("Previous visit A", contact_time - timedelta(days=2), self.first)
        second = self._diary_visit("Previous visit B", contact_time - timedelta(days=1), self.first)
        branch = type(self.first).objects.create(business=self.business, name="Private other branch")
        excluded = [
            self._diary_visit("Private other branch", contact_time - timedelta(days=1), branch),
            self._diary_visit("Outside time cutoff", contact_time + timedelta(days=1), self.first),
            self._diary_visit("Pending draft", contact_time - timedelta(days=3), self.first, finalized=False),
        ]
        participation = self._finalize_for_documents()
        scope = self.scope | {"participation_id": participation.pk}
        with patch("apps.medical.form_058_preview.document_source_context", return_value=self.context):
            response = self.client.get(self.url, scope)
        self.assertEqual(response.status_code, 200, getattr(response, "data", None))
        text = "\n".join(page.extract_text() for page in PdfReader(BytesIO(response.content)).pages)
        diary = text.split("19. Дневниковые записи")[1].split("20. План")[0]
        self.assertLess(diary.index("Previous visit A"), diary.index("Previous visit B"))
        self.assertIn(self.doctor.full_name, diary)
        self.assertIn(f"ID {self.doctor.pk}", diary)
        for title in ("Private other branch", "Outside time cutoff", "Pending draft"):
            self.assertNotIn(title, diary)
        self.assertSetEqual(
            set(MedicalAuditEvent.objects.filter(action="read", encounter_version__isnull=False)
                                     .values_list("encounter_version_id", flat=True)),
            {first.pk, second.pk, self.first_version.pk},
        )
        self.assertFalse(MedicalAuditEvent.objects.filter(encounter_version__in=excluded).exists())

    def _diary_visit(self, label, started_at, branch, *, finalized=True):
        appointment = type(self.appointment).objects.create(
            business=self.business, client=self.patient.client, branch=branch,
            service=self.appointment.service, resource=self.appointment.resource,
            start_at=started_at, end_at=started_at + timedelta(minutes=30),
        )
        encounter = MedicalEncounter.objects.create(
            business=self.business, patient=self.patient, record=self.encounter_record.record, branch=branch,
            appointment=appointment, primary_clinician=self.member, started_at=started_at,
        )
        revision = append_encounter_revision(
            encounter=encounter, author=self.doctor, content={"examination": label, "diagnosis": "Synthetic diagnosis"},
        )
        if finalized:
            MedicalEncounter.objects.filter(pk=encounter.pk).update(
                state="finalized", ended_at=revision.created_at, finalized_at=revision.created_at,
                finalized_by=self.doctor,
            )
        return revision

    def _finalize_for_documents(self):
        cutoff = now()
        type(self.encounter_record).objects.filter(pk=self.encounter_record.pk).update(
            state="finalized", ended_at=cutoff, finalized_at=cutoff, finalized_by=self.doctor)
        type(self.appointment).objects.filter(pk=self.appointment.pk).update(status="completed")
        return TreatmentParticipation.objects.create(patient=self.patient, member=self.member,
            branch=self.first, proposed_by=self.owner, state="active", proposed_at=cutoff, accepted_at=cutoff)

    def _end_participation(self, participation):
        participation.state, participation.closed_at, participation.closed_by = "ended", now(), self.owner
        participation.save(update_fields=["state", "closed_at", "closed_by"])

    def _save(self, participation, **patch_data):
        url = self.url.replace("form-058-preview", "form-058")
        with patch("apps.medical.form_058_preview.document_source_context", return_value=self.context):
            return self.client.post(url, self.scope | {
                "participation_id": participation.pk, "expected_source_version_id": self.first_version.pk,
                "expected_patient_revision": self.patient.revision,
            } | patch_data, format="json")

    def test_completed_form_is_saved_once_and_reopened_from_registry(self):
        participation = self._finalize_for_documents()
        first = self._save(participation)
        self.assertEqual(first.status_code, 201, first.data)
        self.assertEqual(self._save(participation).data, first.data | {"replayed": True})
        self.assertEqual(MedicalDocumentArtifact.objects.count(), 1)
        readiness_url = self.url.replace("form-058-preview", "form-058-readiness")
        readiness_scope = self.scope | {"participation_id": participation.pk}
        with patch("apps.medical.form_058_preview.document_source_context", return_value=self.context):
            readiness = self.client.get(readiness_url, readiness_scope)
            self.assertEqual(readiness.status_code, 200, readiness.data)
            self.assertEqual(readiness.data["saved_version"], {
                "version_id": first.data["version_id"], "revision": first.data["revision"],
            })
        artifact = MedicalDocumentArtifact.objects.get(version_id=first.data["version_id"])
        registry = self.client.post("/api/medical/records/registry/", {
            "business_id": self.business.pk, "record_id": self.encounter_record.record_id,
        }, format="json")
        self.assertEqual(registry.status_code, 200, registry.data)
        row = registry.data["results"][0]["form_058_versions"][0]
        self.assertEqual(row["version_id"], artifact.version_id)
        lookup_scope = {"business_id": self.business.pk, "document_id": artifact.version.document_id,
                        "version_id": artifact.version_id, "kind": "form_058"}
        lookup = self.client.post("/api/medical/documents/registry-match/", lookup_scope, format="json")
        self.assertEqual(lookup.status_code, 200, lookup.data)
        self.assertEqual(lookup.data["result"]["version_id"], artifact.version_id)
        self.assertNotIn("text", lookup.data["result"])
        pdf_scope = {"business_id": self.business.pk, "patient_id": row["patient_id"],
                     "participation_id": row["participation_id"], "language": "ru"}
        self.assertEqual(lookup.data["result"]["scope"] | {"language": "ru"}, pdf_scope)
        root = f"/api/medical/documents/versions/{row['version_id']}/"
        url, print_url = f"{root}pdf/", f"{root}pdf-print/"
        print_permission = RolePermission.objects.create(business_role=self.role, resource="medical_documents",
                                                         action="export", scope="own", is_allowed=False)
        import_employee_fixtures()
        def request_print(**change):
            return self.client.post(print_url, pdf_scope | change, format="json")

        self.assertEqual(request_print().status_code, 403)
        self.assertFalse(self.client.post(f"{root}pdf-prepare/", pdf_scope, format="json").data["can_print"])
        print_permission.is_allowed = True
        print_permission.save(update_fields=["is_allowed"])
        import_employee_fixtures()
        self.assertEqual(request_print().status_code, 423)
        self.assertEqual(self.client.get(url, pdf_scope).status_code, 423)
        artifact.attachment.scan_status = "clean"
        artifact.attachment.scan_sha256 = artifact.sha256
        artifact.attachment.save(update_fields=["scan_status", "scan_sha256"])
        pdf = self.client.get(url, pdf_scope)
        self.assertEqual(pdf.status_code, 200, getattr(pdf, "data", None))
        self.assertEqual(sha256(pdf.content).hexdigest(), artifact.sha256)
        self.assertEqual(pdf["Cache-Control"], "no-store, private")
        capabilities = self.client.post(f"{root}pdf-prepare/", pdf_scope, format="json").data
        self.assertTrue(capabilities["can_print"])
        self.assertFalse(capabilities["can_export"])
        self.assertFalse(capabilities["can_docx"])
        self.assertEqual(request_print(signed=True).status_code, 403)
        self.assertEqual(self.client.post(f"{root}pdf-download/", pdf_scope, format="json").status_code, 403)
        foreign = type(self.business).objects.create(owner=self.owner, name="Another clinic", slug="other-print-clinic")
        self.assertEqual(request_print(business_id=foreign.pk).status_code, 403)
        second_branch = type(self.first).objects.create(business=self.business, name="Another print branch")
        participation.branch = second_branch
        participation.save(update_fields=["branch"])
        self.assertEqual(request_print().status_code, 403)
        participation.branch = self.first
        participation.save(update_fields=["branch"])
        self.assertFalse(MedicalAuditEvent.objects.filter(action="document_print_requested").exists())
        self.client.force_authenticate(self.owner)
        self.assertEqual(request_print().status_code, 403)
        self.client.force_authenticate(self.doctor)
        printed = request_print()
        self.assertEqual(printed.status_code, 200, getattr(printed, "data", None))
        self.assertEqual(printed.content, pdf.content)
        self.assertEqual(printed["Cache-Control"], "no-store, private")
        event = MedicalAuditEvent.objects.get(action="document_print_requested")
        self.assertEqual(event.document_version_id, artifact.version_id)
        self.assertEqual(event.actor_id, self.doctor.pk)
        self.assertEqual(MedicalDocumentArtifact.objects.count(), 1)
        self.assertEqual(MedicalDocument.objects.get().revision, 1)
        self._end_participation(participation)
        self.assertEqual(request_print().status_code, 403)
        self.assertEqual(self.client.get(url, pdf_scope).status_code, 403)
        self.assertEqual(self.client.get(readiness_url, readiness_scope).status_code, 403)
        self.assertEqual(self._save(participation).status_code, 403)

    def test_own_crm_scope_allows_only_the_treating_doctors_058_view(self):
        from apps.businesses.access import Actions, Resources, can

        ordinary_document, _ = fixtures.DocumentServiceTests.save(self)
        self.member.refresh_from_db(fields=["crm_access"])
        self.member.crm_access["clients"] = {"view": "own"}
        self.member.save(update_fields=["crm_access"])
        self.assertFalse(can(self.doctor, self.business, Resources.CLIENTS, Actions.VIEW, obj=self.patient.client).allowed)
        RolePermission.objects.create(business_role=self.role, resource="medical_documents", action="export",
                                      scope="own", is_allowed=True)
        import_employee_fixtures()
        participation = self._finalize_for_documents()
        scope_url = "/api/medical/encounters/completed-form-058-scope/"
        appointment_scope = {"business_id": self.business.pk, "appointment_id": self.appointment.pk}
        context = self.client.get(scope_url, appointment_scope)
        self.assertEqual(context.status_code, 200, context.data)
        self.assertEqual(set(context.data), {"patient_id", "participation_id", "encounter_id", "version_id", "started_at"})
        self.assertEqual(context.data["version_id"], self.first_version.pk)
        self.assertEqual(context.data["participation_id"], participation.pk)
        self.assertEqual(context["Cache-Control"], "no-store, private")

        self.context["clinical"]["form_058_child_exam"] = {"caries_kp": "0", "caries_kpu": "2"}
        saved = self._save(participation)
        self.assertEqual(saved.status_code, 201, saved.data)
        self.assertEqual(self._save(participation).data, saved.data | {"replayed": True})
        artifact = MedicalDocumentArtifact.objects.get(version_id=saved.data["version_id"])
        artifact.attachment.scan_status = "clean"
        artifact.attachment.scan_sha256 = artifact.sha256
        artifact.attachment.save(update_fields=["scan_status", "scan_sha256"])
        root = f"/api/medical/documents/versions/{artifact.version_id}/"
        pdf_scope = {"business_id": self.business.pk, "patient_id": self.patient.pk,
                     "participation_id": participation.pk, "language": "ru"}
        prepared = self.client.post(f"{root}pdf-prepare/", pdf_scope, format="json")
        self.assertEqual(prepared.status_code, 200, prepared.data)
        self.assertFalse(prepared.data["can_print"])
        self.assertFalse(prepared.data["can_export"])
        pdf = self.client.get(f"{root}pdf/", pdf_scope)
        self.assertEqual(pdf.status_code, 200, getattr(pdf, "data", None))
        self.assertEqual(sha256(pdf.content).hexdigest(), artifact.sha256)
        child_pdf = "\n".join(page.extract_text() for page in PdfReader(BytesIO(pdf.content)).pages)
        self.assertIn(CHILD_TITLE, child_pdf)
        self.assertIn("Интенсивность кариеса (КП)\n0", child_pdf)
        self.assertEqual(self.client.post(f"{root}pdf-print/", pdf_scope, format="json").status_code, 403)
        self.assertEqual(self.client.get(f"/api/medical/documents/versions/{ordinary_document.pk}/pdf/", pdf_scope).status_code, 403)

        foreign = type(self.business).objects.create(owner=self.owner, name="Separate clinic", slug="separate-058-scope")
        self.assertEqual(self.client.get(scope_url, appointment_scope | {"business_id": foreign.pk}).status_code, 403)
        self.assertEqual(self.client.get(f"{root}pdf/", pdf_scope | {"business_id": foreign.pk}).status_code, 403)
        other_client = type(self.patient.client).objects.create(business=self.business, full_name="Another synthetic patient")
        other_patient = type(self.patient).objects.create(business=self.business, client=other_client, created_by=self.owner)
        self.assertEqual(self.client.get(f"{root}pdf/", pdf_scope | {"patient_id": other_patient.pk}).status_code, 403)
        self.assignment.branches.clear()
        import_employee_fixtures()
        self.assertEqual(self.client.get(scope_url, appointment_scope).status_code, 403)
        self.assertEqual(self.client.get(f"{root}pdf/", pdf_scope).status_code, 403)
        self.assignment.branches.add(self.first)
        import_employee_fixtures()
        self._end_participation(participation)
        self.assertEqual(self.client.get(scope_url, appointment_scope).status_code, 403)
        self.assertEqual(self.client.get(f"{root}pdf/", pdf_scope).status_code, 403)
        self.assertEqual(self._save(participation).status_code, 403)
        self.assertEqual(MedicalDocumentArtifact.objects.count(), 1)

    def test_stale_and_incomplete_form_leave_no_version(self):
        participation = self._finalize_for_documents()
        response = self._save(participation, expected_source_version_id=self.first_version.pk + 100)
        self.assertEqual(response.status_code, 409, response.data)
        self.context["patient_identity"]["iin"] = None
        response = self._save(participation)
        self.assertEqual(response.status_code, 400, response.data)
        self.assertFalse(MedicalDocument.objects.exists())

    def test_new_layout_creates_a_version_without_replacing_legacy_pdf(self):
        for tooth in (16, 55):
            save_primary_tooth_observation(actor=self.doctor, business_id=self.business.pk, patient_id=self.patient.pk,
                encounter_id=self.encounter_record.pk, tooth=tooth, expected_tooth_revision=0,
                expected_patient_revision=self.patient.revision, expected_encounter_revision=self.first_version.revision,
                observation=f"Учебная отметка {tooth}", tooth_status="caries", idempotency_key=f"058-layout-{tooth}")
        participation = self._finalize_for_documents()
        legacy = render_form_058_draft(context=self.context, tooth_findings=[], created_at=self.stamp)
        with patch("apps.medical.form_058_versions.FORM_058_RENDERER", "form-058-draft-v3"), patch(
                "apps.medical.form_058_versions.render_form_058_pdf", return_value=legacy):
            prior = self._save(participation)
        self.assertEqual(prior.status_code, 201, prior.data)
        readiness_url = self.url.replace("form-058-preview", "form-058-readiness")
        with patch("apps.medical.form_058_preview.document_source_context", return_value=self.context):
            readiness = self.client.get(readiness_url, self.scope | {"participation_id": participation.pk})
        self.assertEqual(readiness.status_code, 200, readiness.data)
        self.assertIsNone(readiness.data["saved_version"])
        updated = self._save(participation)
        self.assertEqual(updated.status_code, 201, updated.data)
        self.assertEqual(updated.data["revision"], 2)
        self.assertEqual(self._save(participation).data, updated.data | {"replayed": True})
        self.assertEqual(MedicalDocumentArtifact.objects.count(), 2)
        downloaded = []
        for saved in (prior, updated):
            item = MedicalDocumentArtifact.objects.select_related("attachment").get(version_id=saved.data["version_id"])
            item.attachment.scan_status = "clean"
            item.attachment.scan_sha256 = item.sha256
            item.attachment.save(update_fields=["scan_status", "scan_sha256"])
            pdf = self.client.get(f"/api/medical/documents/versions/{item.version_id}/pdf/", {
                "business_id": self.business.pk, "patient_id": self.patient.pk,
                "participation_id": participation.pk, "language": "ru",
            })
            self.assertEqual(pdf.status_code, 200)
            self.assertEqual(sha256(pdf.content).hexdigest(), item.sha256)
            downloaded.append(pdf.content)
        self.assertEqual(downloaded[0], legacy)
        text = "\n".join(page.extract_text() for page in PdfReader(BytesIO(downloaded[1])).pages)
        for marker in ("Постоянные зубы", "Молочные зубы", "Учебная отметка 16", "Учебная отметка 55"):
            self.assertIn(marker, text)

    def test_finalized_readiness_uses_clinical_rights_without_returning_identity(self):
        participation = self._finalize_for_documents()
        url = self.url.replace("form-058-preview", "form-058-readiness")
        scope = self.scope | {"participation_id": participation.pk}
        with patch("apps.medical.form_058_preview.document_source_context", return_value=self.context):
            result = self.client.get(url, scope)
            self.assertEqual(result.status_code, 200, result.data)
            self.assertEqual(result.data, {"ready": True, "missing_fields": [],
                "source_version_id": self.first_version.pk, "patient_revision": self.patient.revision,
                "saved_version": None})
            self.context["patient_identity"]["iin"] = None
            self.assertEqual(self.client.get(url, scope).data["missing_fields"], ["patient.iin"])
        self._end_participation(participation)
        self.assertEqual(self.client.get(url, scope).status_code, 403)

    def test_finalized_form_save_requires_exam_author_and_matching_business_and_branch(self):
        participation = self._finalize_for_documents()
        self.client.force_authenticate(self.owner)
        self.assertEqual(self._save(participation).status_code, 403)
        self.client.force_authenticate(self.doctor)
        foreign = type(self.business).objects.create(owner=self.owner, name="Foreign form business", slug="foreign-form-business")
        self.assertEqual(self._save(participation, business_id=foreign.pk).status_code, 403)
        participation.branch = type(self.first).objects.create(business=self.business, name="Another form branch")
        participation.save(update_fields=["branch"])
        self.assertEqual(self._save(participation).status_code, 403)
        self.assertFalse(MedicalDocument.objects.exists())

    def test_storage_failure_rolls_back_document_and_revision(self):
        participation = self._finalize_for_documents()
        with patch("django.core.files.storage.Storage.save", side_effect=OSError):
            response = self._save(participation)
        self.assertEqual(response.status_code, 503, response.data)
        self.assertFalse(MedicalDocument.objects.exists())
        self.assertFalse(MedicalDocumentArtifact.objects.exists())
