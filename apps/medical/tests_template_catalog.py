from unittest.mock import patch

from django.test import TestCase, override_settings
from rest_framework.test import APIClient

from apps.medical.employee_test_data import import_employee_fixtures, ungranted_employee
from apps.branches.models import Branch, BranchService
from apps.businesses.models import Business, BusinessCapability, RolePermission
from apps.services.models import Service
from . import tests_template_search as fixtures
from .audit import MedicalAuditUnavailable
from .document_rendering import DOCUMENT_FIELDS
from .document_templates import read_template_revision
from .models import MedicalDocumentTemplate, MedicalDocumentTemplateRevision
from .template_availability import set_template_availability
from .template_reviews import submit_personal_template
from .tests_patient_services import key


@override_settings(MEDICAL_DATA_KEYS={"test": key(7)}, MEDICAL_DATA_ACTIVE_KEY_ID="test",
                   MEDICAL_IDENTITY_INDEX_KEY=key(8))
class TemplateCatalogTests(TestCase):
    @classmethod
    def setUpTestData(cls):
        fixtures.TemplateSearchTests.setUpTestData.__func__(cls)

    create = fixtures.TemplateSearchTests.create

    def setUp(self):
        self.api = APIClient()
        self.api.force_authenticate(self.doctor)
        self.root = "/api/medical/document-templates/"
        self.scope = {"business_id": self.business.pk}
        self.source = {"code": "history_child", "language": "kk", "revision": 1}
        self.body = {**self.scope, "title": "Баланың сауалнамасы", "text": "{{patient.full_name}}",
            "metadata": {"language": "kk", "specialty": "", "category": "Анкета", "service_ids": [self.service.pk]}}

    def post(self, path="", key="create", **changes):
        return self.api.post(self.root + path, self.body | changes, format="json", HTTP_IDEMPOTENCY_KEY=key)

    def assert_no_writes(self):
        # The shared storage fixture creates one empty synthetic template.
        self.assertEqual(list(MedicalDocumentTemplate.objects.values_list("pk", "revision")), [(self.template.pk, 0)])
        self.assertFalse(MedicalDocumentTemplateRevision.objects.exists())

    def test_structure_catalog_only_contains_renderer_fields_and_requires_view(self):
        url = self.root + "library/"
        response = self.api.get(url, self.scope)
        self.assertEqual(response.status_code, 200, response.data)
        self.assertEqual(response["Cache-Control"], "no-store, private")
        self.assertEqual(response.data["languages"], ("ru", "kk", "en"))
        rows = response.data["results"]
        self.assertEqual(len({item["code"] for item in rows}), len(rows))
        self.assertEqual({item["code"] for item in rows if item["group"] == "system"},
                         {"invasive_consent", "dental_form_058"})
        self.assertEqual(len(rows), 21)
        self.assertNotIn("dental_form_057", {item["code"] for item in rows})
        for item in rows:
            self.assertFalse(set(item["fields"]) - set(DOCUMENT_FIELDS))
            self.assertEqual(bool(item["sections"]), item["group"] != "system")
        self.assert_no_writes()
        self.assertEqual(self.api.get(url, self.scope | {"patient_id": 1}).status_code, 400)
        foreign = Business.objects.create(owner=self.owner, name="Other", slug="library-other")
        self.assertEqual(self.api.get(url, {"business_id": foreign.pk}).status_code, 403)
        self.api.force_authenticate(self.owner)
        self.assertEqual(self.api.get(url, self.scope).status_code, 200)
        self.assertEqual(self.api.get(url, {"business_id": foreign.pk}).status_code, 403)

    def test_owner_reads_library_and_only_current_approved_clinic_templates(self):
        personal = self.create("personal")
        first = self.create("clinic-first", common=True)
        current = self.create("clinic-current", common=True, template_id=first.template_id,
            expected_revision=1, reason="Internal change note", text="Approved text")
        draft = self.create("clinic-draft", common=True, approved=False, template_id=first.template_id,
            expected_revision=2, text="Internal text")
        self.api.force_authenticate(self.owner)
        params = self.scope | {"catalog": True}
        access = self.api.get(self.root + "workspace-access/", params)
        self.assertEqual(access.status_code, 200, access.data)
        self.assertEqual(access.data["kind"], "head")
        self.assertEqual(access.data["actions"], {"view": True, "create": True, "update": True, "approve": True})
        approved = self.root + "approved/"
        choices = self.api.get(approved, params | {"scope": "common", "q": "clinic"})
        self.assertEqual(choices.status_code, 200, choices.data)
        self.assertEqual([row["version_id"] for row in choices.data["results"]], [current.pk])
        self.assertEqual(choices.data["results"][0]["current_revision"], 2)
        self.assertNotIn("clinic-draft", str(choices.data))
        detail = approved + f"versions/{current.pk}/"
        read = self.api.get(detail, params)
        self.assertEqual(read.status_code, 200, read.data)
        self.assertEqual(read["Cache-Control"], "no-store, private")
        self.assertEqual(read.data["template"]["text"], "Approved text")
        self.assertEqual(read.data["current_revision"], 2)
        self.assertNotIn("Internal", str(read.data))
        self.assertEqual(read.data["review"]["decision_reason"], "")
        for hidden in (personal, first, draft):
            self.assertEqual(self.api.get(approved + f"versions/{hidden.pk}/", params).status_code, 403)
        with patch("apps.medical.template_services.write_template_audit", side_effect=MedicalAuditUnavailable()):
            self.assertEqual(self.api.get(detail, params).status_code, 503)
            self.assertEqual(self.api.get(approved, params | {"scope": "common"}).status_code, 503)
        set_template_availability(actor=self.head, business_id=self.business.pk, template_id=first.template_id,
            is_active=False, expected_revision=0, reason="Review", idempotency_key="archive")
        self.assertEqual(self.api.get(approved, params | {"scope": "common"}).data["results"], [])
        self.assertEqual(self.api.get(detail, params).status_code, 403)

    def test_employee_without_medical_document_access_cannot_edit_or_use_catalog(self):
        current = self.create("clinic", common=True)
        self.api.force_authenticate(ungranted_employee(self.business))
        for path in ("", "workspace-access/", "common/workspace-access/", "field-options/", "service-options/",
                     "common/", "managed/", "pending-reviews/", "approved/",
                     f"approved/versions/{current.pk}/", f"common/versions/{current.pk}/",
                     f"{current.template_id}/availability/"):
            with self.subTest(path=path):
                self.assertEqual(self.api.get(self.root + path, self.scope).status_code, 403)
        for scope in ("all", "personal"):
            self.assertEqual(self.api.get(self.root + "approved/", self.scope | {"scope": scope, "catalog": True}).status_code, 403)
        self.assertEqual(self.api.get(self.root + f"versions/{current.pk}/docx-access/", self.scope).status_code, 403)
        for path, data in ((f"common/versions/{current.pk}/submit/", {}),
                           (f"versions/{current.pk}/decision/", {"decision": "approved"}),
                           (f"versions/{current.pk}/docx-download/", {"language": "ru"})):
            with self.subTest(path=path):
                result = self.api.post(self.root + path, self.scope | data, format="json", HTTP_IDEMPOTENCY_KEY="blocked")
                self.assertEqual(result.status_code, 403)
        self.assertEqual(self.post(library_source=self.source).status_code, 403)
        self.assertEqual(self.post("common/", library_source=self.source).status_code, 403)
        self.assertEqual(self.post(f"common/{current.template_id}/draft/", expected_revision=1).status_code, 403)
        change = self.api.post(self.root + f"{current.template_id}/availability/", self.scope | {
            "is_active": False, "expected_revision": 0, "reason": "No management access"},
            format="json", HTTP_IDEMPOTENCY_KEY="change")
        self.assertEqual(change.status_code, 403)
        self.assertEqual(MedicalDocumentTemplateRevision.objects.count(), 1)
        self.assertTrue(MedicalDocumentTemplate.objects.get(pk=current.template_id).is_active)

    def test_owner_cannot_read_a_version_from_another_owned_clinic(self):
        version = self.create("clinic", common=True)
        second = Business.objects.create(owner=self.owner, name="Second clinic", slug="catalog-second",
            business_type="dentistry", profile_key="dentistry", profile_version=2,
            profile_assigned_at=self.business.profile_assigned_at)
        for key in ("clients", "appointments", "medical_records"):
            BusinessCapability.objects.create(business=second, module_key=key, is_enabled=True)
        self.api.force_authenticate(self.owner)
        params = {"business_id": second.pk, "catalog": True}
        approved = self.root + "approved/"
        result = self.api.get(approved, params | {"scope": "common"})
        self.assertEqual(result.status_code, 200, result.data)
        self.assertEqual(result.data["results"], [])
        self.assertEqual(self.api.get(approved + f"versions/{version.pk}/", params).status_code, 403)

    def test_owner_catalog_rechecks_tenant_role_account_and_module(self):
        version = self.create("clinic", common=True)
        self.api.force_authenticate(self.owner)

        def check_denied():
            for path, options in (("workspace-access/", {"catalog": True}), ("library/", {}),
                ("approved/", {"catalog": True, "scope": "common"}), (f"approved/versions/{version.pk}/", {"catalog": True})):
                self.assertEqual(self.api.get(self.root + path, self.scope | options).status_code, 403, path)

        original_role = self.owner.role
        self.owner.role = self.owner.Roles.PLATFORM_MANAGER
        check_denied()
        self.owner.role = original_role
        self.owner.is_active = False
        check_denied()
        self.owner.is_active = True
        Business.objects.filter(pk=self.business.pk).update(owner=self.doctor)
        check_denied()
        Business.objects.filter(pk=self.business.pk).update(owner=self.owner)
        self.assertEqual(self.api.get(self.root + "library/", self.scope).status_code, 200)
        BusinessCapability.objects.filter(business=self.business, module_key="medical_records").update(is_enabled=False)
        check_denied()

    def test_protected_invalid_and_wrong_language_sources_fail_without_writes(self):
        for invalid in ({"code": "invasive_consent"}, {"code": "dental_form_058"}, {"code": "dental_form_057"},
                        {"revision": 2}, {"revision": True}, {"code": "unknown"}, {"code": []},
                        {"language": "ru"}, {"data": "private"}):
            with self.subTest(invalid=invalid):
                self.assertEqual(self.post(library_source=self.source | invalid).status_code, 400)
        self.assertEqual(self.post("common/", library_source=self.source).status_code, 403)
        self.assertEqual(self.post(text="   ", library_source=self.source).status_code, 400)
        self.assert_no_writes()

    def test_common_source_is_immutable_encrypted_and_never_auto_approved(self):
        self.api.force_authenticate(self.head)
        first = self.post("common/", library_source=self.source)
        self.assertEqual(first.status_code, 201, first.data)
        row = MedicalDocumentTemplateRevision.objects.get(pk=first.data["version_id"])
        self.assertNotIn("history_child", row.snapshot_encrypted)
        self.assertEqual(read_template_revision(row)["library_source"], self.source)
        retry = self.post("common/", library_source=self.source)
        self.assertEqual(retry.data["id"], first.data["id"])
        self.assertTrue(retry.data["replayed"])
        self.assertEqual(self.post("common/", library_source=self.source | {"code": "history_adult"}).status_code, 409)
        path = f"common/{row.template_id}/draft/"
        self.assertEqual(self.post(path, "other", expected_revision=1, library_source=self.source).status_code, 400)
        edited = self.post(path, "edit", expected_revision=1, text="New", metadata=self.body["metadata"] | {"specialty": "New"})
        self.assertEqual(edited.status_code, 200, edited.data)
        self.assertEqual(self.post(path, "stale", expected_revision=1, text="Stale").status_code, 409)
        detail = self.api.get(self.root + f'common/versions/{edited.data["version_id"]}/', self.scope)
        self.assertEqual(detail.data["library_source"], self.source)
        self.assertIsNone(detail.data["review"])
        self.assertEqual(read_template_revision(row)["template"]["text"], self.body["text"])
        self.assertEqual(self.api.get(self.root + "approved/", self.scope).data["results"], [])
        self.api.force_authenticate(self.doctor)
        self.assertEqual(self.api.get(self.root + f"common/versions/{row.pk}/", self.scope).status_code, 403)

    def test_revoked_view_blocks_replay_and_audit_failure_rolls_back(self):
        with patch("apps.medical.template_services.write_template_audit", side_effect=MedicalAuditUnavailable()):
            self.assertEqual(self.post(library_source=self.source).status_code, 503)
        self.assert_no_writes()
        self.assertEqual(self.post(library_source=self.source).status_code, 201)
        RolePermission.objects.filter(business_role=self.role, resource="medical_documents", action="view").update(is_allowed=False)
        import_employee_fixtures()
        self.assertEqual(self.post(library_source=self.source).status_code, 403)
        self.assertEqual(self.api.get(self.root + "library/", self.scope).status_code, 403)
        self.assertEqual(MedicalDocumentTemplate.objects.exclude(pk=self.template.pk).count(), 1)
        self.assertEqual(MedicalDocumentTemplateRevision.objects.count(), 1)

    def test_filters_apply_before_pagination_without_exposing_other_drafts(self):
        old = self.create("old", approved=False)
        approved = self.create("approved")
        recent = self.create("recent", approved=False, library_source=self.source)
        self.create("common", common=True, approved=False)
        self.create("private", actor=self.head, approved=False)
        pending = self.create("pending", approved=False)
        submit_personal_template(actor=self.doctor, business_id=self.business.pk, version_id=pending.pk,
                                 idempotency_key="send")
        params = self.scope | {"language": "kk", "service_id": self.service.pk, "limit": 1, "review_state": "draft"}
        first = self.api.get(self.root, params)
        self.assertEqual(first.status_code, 200, first.data)
        row = first.data["results"][0]
        self.assertEqual(row["library_source"], self.source)
        self.assertEqual(row["version_id"], recent.pk)
        self.assertEqual(row["metadata"]["services"][0]["id"], self.service.pk)
        self.assertNotIn("text", row)
        self.assertNotIn("reason", row)
        more = self.api.get(self.root, params | {"before_id": first.data["next_before_id"]})
        self.assertEqual(more.data["results"][0]["version_id"], old.pk)
        self.assertIsNone(more.data["next_before_id"])
        for state, expected in (("approved", approved), ("pending", pending)):
            result = self.api.get(self.root, self.scope | {"review_state": state}).data["results"]
            self.assertEqual([r["version_id"] for r in result], [expected.pk])
            self.assertEqual(result[0]["review"], {"state": state})
        self.assertEqual(self.api.get(self.root, self.scope | {"review_state": "published"}).status_code, 400)
        self.assertEqual(self.api.get(self.root + "common/", params).status_code, 403)
        self.assertEqual(self.api.get(self.root + "approved/", params).status_code, 400)

    def test_branch_offers_intersect_service_and_current_medical_and_crm_grants(self):
        other = Service.objects.create(business=self.business, name="Other service")
        self.doctor.full_name = "Сауле Бекова"
        self.doctor.save(update_fields=["full_name"])
        version = self.create("both", metadata={**self.body["metadata"], "service_ids": [self.service.pk, other.pk]})
        self.create("without-linked-service", approved=False, metadata=None)
        self.create("only-second", approved=False, metadata={**self.body["metadata"], "service_ids": [other.pk]})
        params = self.scope | {"branch_id": self.first.pk, "review_state": "all"}
        offer = BranchService.objects.create(business=self.business, branch=self.first, service=self.service,
                                              duration_minutes=20)
        result = self.api.get(self.root, params)
        self.assertEqual(result.status_code, 200, result.data)
        self.assertEqual(result.data["branches"], [{"id": self.first.pk, "name": self.first.name}])
        self.assertEqual([row["version_id"] for row in result.data["results"]], [version.pk])
        row = result.data["results"][0]
        self.assertEqual((row["author_name"], row["by_me"], row["available_revision"], row["scope"]),
                         (self.doctor.full_name, True, 1, "personal"))
        self.assertEqual(self.api.get(self.root, params | {"service_id": other.pk}).data["results"], [])
        self.assertEqual(self.api.get(self.root, params | {"branch_id": self.second.pk}).status_code, 403)
        foreign = Business.objects.create(owner=self.owner, name="Third", slug="third")
        branch = Branch.objects.create(business=foreign, name="Foreign")
        self.assertEqual(self.api.get(self.root + "approved/", params | {"branch_id": branch.pk}).status_code, 400)
        self.assertEqual(self.api.get(self.root + "approved/", self.scope | {"branch_id": branch.pk}).status_code, 403)
        offer.is_active = False
        offer.save(update_fields=["is_active"])
        self.assertEqual(self.api.get(self.root, params).data["results"], [])
        self.first.uses_business_defaults = True
        self.first.save(update_fields=["uses_business_defaults"])
        self.assertEqual(len(self.api.get(self.root, params).data["results"]), 2)
        self.crm_grant.all_branches = False
        self.crm_grant.save(update_fields=["all_branches"])
        self.assertEqual(self.api.get(self.root, params).status_code, 403)
        self.assertEqual(self.api.get(self.root, self.scope | {"review_state": "all"}).data["branches"], [])

    def test_archive_separates_current_draft_and_approved_version_and_restores_only_previous_approval(self):
        version = self.create("original", common=True, library_source=self.source)
        newer = self.create("newer", common=True, approved=False, template_id=version.template_id, expected_revision=1)
        params = self.scope | {"catalog": True, "scope": "common"}
        approved = self.root + "approved/"
        visible = self.api.get(approved, params).data["results"]
        self.assertEqual([row["version_id"] for row in visible], [version.pk])
        self.assertEqual(visible[0]["library_source"], self.source)
        self.assertEqual(visible[0]["available_revision"], 1)
        self.assertFalse(visible[0]["by_me"])
        self.assertEqual(visible[0]["scope"], "common")
        self.assertNotIn("decision_reason", visible[0]["review"])
        url = self.root + "common/"
        archive = self.scope | {"activity": "inactive", "review_state": "all"}
        self.assertEqual(self.api.get(url, archive).status_code, 403)
        change = dict(actor=self.head, business_id=self.business.pk, template_id=version.template_id)
        set_template_availability(**change, is_active=False, expected_revision=0, reason="Закрыт",
                                  idempotency_key="archive")
        self.assertEqual(self.api.get(approved, params).data["results"], [])
        self.api.force_authenticate(self.head)
        self.assertEqual(self.api.get(url, archive | {"activity": "active"}).data["results"], [])
        self.assertEqual(self.api.get(url, archive | {"review_state": "approved"}).data["results"], [])
        inactive = self.api.get(url, archive).data["results"]
        self.assertEqual([r["version_id"] for r in inactive], [newer.pk])
        self.assertFalse(inactive[0]["availability"]["is_active"])
        self.assertIsNone(inactive[0]["available_revision"])
        self.assertIsNone(inactive[0]["review"])
        set_template_availability(**change, is_active=True, expected_revision=1, reason="Возобновлён",
                                  idempotency_key="restore")
        self.assertEqual(self.api.get(url, archive).data["results"], [])
        active = self.api.get(url, archive | {"activity": "active"}).data["results"][0]
        self.assertEqual((active["revision"], active["available_revision"]), (2, 1))
        self.assertEqual(self.api.get(approved, params).data["results"][0]["version_id"], version.pk)
