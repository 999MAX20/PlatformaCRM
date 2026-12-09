from tempfile import TemporaryDirectory
from unittest.mock import patch

from django.contrib.auth import get_user_model
from django.core.files.uploadedfile import SimpleUploadedFile
from django.test import TestCase, override_settings
from rest_framework.test import APIClient

from apps.branches.models import Branch, BranchAccess
from apps.businesses.models import Business, BusinessMember
from apps.core.file_scanning import scan_attachment
from apps.core.models import AuditLog, FileAttachment
from apps.core.tests_file_scanning import clean_result
from apps.payments.models import FinancialEvent, Payment

from .stock_models import StockMaterial, StockMovement


class StockReceiptFileTests(TestCase):
    endpoint = "/api/file-attachments/"

    @classmethod
    def setUpTestData(cls):
        users = get_user_model().objects
        cls.owner = users.create_user(username="receipt-file-owner", email="receipt-file-owner@example.test")
        cls.reader = users.create_user(username="receipt-file-reader", email="receipt-file-reader@example.test")
        cls.foreign = users.create_user(username="receipt-file-foreign", email="receipt-file-foreign@example.test")
        cls.business = Business.objects.create(name="Receipt files", slug="receipt-files", owner=cls.owner,
                                               business_type="dentistry", currency="KZT")
        cls.branch = Branch.objects.create(business=cls.business, name="Main")
        cls.other_branch = Branch.objects.create(business=cls.business, name="Other")
        cls.material = StockMaterial.objects.create(business=cls.business, name="Gloves", unit="piece")
        cls.member = BusinessMember.objects.create(business=cls.business, user=cls.reader, role="specialist",
            crm_access={"clinic_services": {"view": "business"}, "payments": {"view": "business"},
                        "sensitive_fields": {"view_all": "business"}})
        cls.branch_access = BranchAccess.objects.create(member=cls.member)
        cls.branch_access.branches.add(cls.branch)
        cls.other_movement = StockMovement.objects.create(material=cls.material, branch=cls.other_branch,
            kind="receipt", previous=0, quantity=1, actor=cls.owner)

    def setUp(self):
        media = self.enterContext(TemporaryDirectory())
        self.enterContext(override_settings(MEDIA_ROOT=media, PRIVATE_MEDIA_ROOT=f"{media}/private", USE_S3=False))
        self.api = APIClient()
        self.api.force_authenticate(self.owner)
        response = self.api.post("/api/stock/movements/", {"business": self.business.pk, "branch": self.branch.pk,
            "kind": "receipt", "lines": [{"material": self.material.pk, "quantity": "2", "revision": 0}]},
            format="json", HTTP_IDEMPOTENCY_KEY="receipt-before-document")
        self.assertEqual(response.status_code, 201, response.data)
        self.receipt = StockMovement.objects.get(branch=self.branch)
        self.scope = {"business": self.business.pk, "entity_type": "stock_receipt", "entity_id": self.receipt.pk}

    def upload(self, *, content_type="application/pdf", content=b"%PDF-1.4\nSynthetic receipt", **params):
        return self.api.post(self.endpoint, self.scope | params | {
            "file": SimpleUploadedFile("receipt.pdf", content, content_type=content_type),
        }, format="multipart")

    def list_attachments(self, **params):
        return self.api.get(self.endpoint, self.scope | params)

    @staticmethod
    def results(response):
        return response.data["results"] if isinstance(response.data, dict) else response.data

    def test_optional_document_after_receipt_is_quarantined_until_scanned(self):
        self.assertEqual(self.results(self.list_attachments()), [])
        before = (StockMovement.objects.count(), Payment.objects.count(), FinancialEvent.objects.count())
        invalid = self.upload(content_type="application/x-unknown")
        self.assertEqual(invalid.status_code, 400, invalid.data)
        self.assertEqual(self.upload(content=b"not PDF").status_code, 400)
        with override_settings(MAX_UPLOAD_SIZE_MB=1):
            self.assertEqual(self.upload(content=b"%PDF-" + b"a" * (1024 * 1024)).status_code, 400)
        self.assertFalse(FileAttachment.objects.exists())

        accepted = self.upload()
        self.assertEqual(accepted.status_code, 201, accepted.data)
        self.assertEqual((accepted.data["scan_status"], accepted.data["download_url"]), ("pending", ""))
        document = FileAttachment.objects.get()
        link = f"{self.endpoint}{document.pk}/download/"
        self.assertEqual(self.api.get(link).status_code, 423)
        with patch("apps.core.file_scanning.scan_stream", side_effect=clean_result):
            self.assertEqual(scan_attachment(document.pk, self.business.pk), "clean")
        response = self.api.get(link)
        self.assertEqual(response.status_code, 200)
        self.assertEqual(b"".join(response.streaming_content), b"%PDF-1.4\nSynthetic receipt")
        self.assertEqual(self.results(self.list_attachments())[0]["id"], document.pk)
        self.assertEqual(self.results(self.api.get(self.endpoint, {"business": self.business.pk})), [])
        self.assertEqual((StockMovement.objects.count(), Payment.objects.count(), FinancialEvent.objects.count()), before)
        self.assertEqual(StockMovement.objects.get(pk=self.receipt.pk).quantity, 2)
        self.assertEqual(set(AuditLog.objects.filter(business=self.business, entity_type="FileAttachment",
            entity_id=str(document.pk)).values_list("metadata__kind", flat=True)),
            {"file_upload", "file_security_scan", "file_download"})

    def test_read_and_write_apply_stock_finance_and_branch_rights(self):
        own = self.upload()
        other = self.upload(entity_id=self.other_movement.pk)
        self.assertEqual((own.status_code, other.status_code), (201, 201))
        own_url = f"{self.endpoint}{own.data['id']}/"
        other_url = f"{self.endpoint}{other.data['id']}/"
        self.api.force_authenticate(self.reader)
        self.assertEqual(self.list_attachments().status_code, 200)
        self.assertEqual(self.api.get(own_url).status_code, 200)
        self.assertEqual(self.upload().status_code, 403)
        self.assertEqual(self.list_attachments(entity_id=self.other_movement.pk).status_code, 404)
        self.assertEqual(self.api.get(other_url).status_code, 404)
        self.assertEqual(self.api.get(other_url + "download/").status_code, 404)
        self.member.crm_access = {"clinic_services": {"view": "business", "update": "business"}, "payments": {}}
        self.member.save(update_fields=["crm_access"])
        self.assertEqual(self.list_attachments().status_code, 403)
        self.assertEqual(self.upload().status_code, 403)
        self.assertEqual(self.api.get(own_url + "download/").status_code, 404)
        self.api.force_authenticate(self.foreign)
        self.assertEqual(self.list_attachments().status_code, 404)
        self.assertEqual(self.upload().status_code, 403)
        self.assertEqual(self.api.get(own_url).status_code, 404)

    def test_cannot_attach_to_a_different_movement_kind_or_malformed_reference(self):
        count = StockMovement.objects.create(material=self.material, branch=self.branch, kind="count", previous=2,
                                             quantity=3, actor=self.owner)
        self.assertEqual(self.upload(entity_id=count.pk).status_code, 404)
        self.assertEqual(self.upload(entity_id="invalid").status_code, 400)
        self.assertEqual(self.list_attachments(business="invalid").status_code, 400)
        self.assertFalse(FileAttachment.objects.exists())

    def test_receipt_document_list_paginates_without_other_entities(self):
        rows = FileAttachment.objects.bulk_create([
            FileAttachment(business=self.business, entity_type="stock_receipt", entity_id=str(self.receipt.pk),
                           original_name=f"receipt-{index}.pdf") for index in range(51)
        ])
        self.upload(entity_id=self.other_movement.pk)
        first = self.results(self.list_attachments())
        second = self.results(self.list_attachments(page=2))
        self.assertEqual(len(first), 50)
        self.assertEqual([item["id"] for item in first + second], [item.pk for item in reversed(rows)])

    def test_material_passport_lists_exact_receipt_files_and_rechecks_download_access(self):
        endpoint = self.endpoint + "stock-material-receipts/"
        scope = {"business": self.business.pk, "branch": self.branch.pk, "material": self.material.pk}
        self.assertEqual(self.results(self.api.get(endpoint, scope)), [])
        second_receipt = StockMovement.objects.create(material=self.material, branch=self.branch,
            kind="receipt", previous=2, quantity=3, actor=self.owner)
        other_material = StockMaterial.objects.create(business=self.business, name=self.material.name, unit="piece")
        other_receipt = StockMovement.objects.create(material=other_material, branch=self.branch,
            kind="receipt", previous=0, quantity=1, actor=self.owner)
        count = StockMovement.objects.create(material=self.material, branch=self.branch,
            kind="count", previous=3, quantity=4, actor=self.owner)
        before = (StockMovement.objects.count(), Payment.objects.count(), FinancialEvent.objects.count())
        first = self.upload(content=b"%PDF-1.4\nExact first receipt")
        second = self.upload(content=b"%PDF-1.4\nPending second receipt", entity_id=second_receipt.pk)
        self.assertEqual((first.status_code, second.status_code), (201, 201))
        for source in (other_receipt, self.other_movement, count):
            FileAttachment.objects.create(business=self.business, entity_type="stock_receipt",
                entity_id=str(source.pk), original_name="Outside count or receipt.pdf")
        with patch("apps.core.file_scanning.scan_stream", side_effect=clean_result):
            self.assertEqual(scan_attachment(first.data["id"], self.business.pk), "clean")

        self.api.force_authenticate(self.reader)
        response = self.api.get(endpoint, scope)
        self.assertEqual((response.status_code, response["Cache-Control"]), (200, "private, no-store"))
        pending, clean = self.results(response)
        self.assertEqual([pending["entity_id"], clean["entity_id"]], [str(second_receipt.pk), str(self.receipt.pk)])
        self.assertEqual(set(clean), {"id", "entity_id", "original_name", "created_at", "scan_status", "download_url"})
        self.assertEqual((pending["scan_status"], pending["download_url"], clean["scan_status"]), ("pending", "", "clean"))
        self.assertEqual(self.api.get(f"{self.endpoint}{pending['id']}/download/").status_code, 423)
        download = f"{self.endpoint}{clean['id']}/download/"
        self.assertEqual(b"".join(self.api.get(download).streaming_content), b"%PDF-1.4\nExact first receipt")
        source = self.api.get(f"/api/stock/{self.material.pk}/history/", {
            "business": self.business.pk, "branch": self.branch.pk, "movement": clean["entity_id"],
        })
        self.assertEqual(source.status_code, 200)
        self.assertEqual([row["id"] for row in source.data["items"]], [self.receipt.pk])
        self.assertEqual(self.api.get(endpoint, scope | {"branch": self.other_branch.pk}).status_code, 404)
        self.assertEqual(self.api.get(endpoint, scope | {"material": 9223372036854775808}).status_code, 400)
        self.assertEqual(self.api.get(endpoint, {"business": self.business.pk, "branch": self.branch.pk}).status_code, 400)
        self.assertEqual(self.api.post(endpoint, scope, format="json").status_code, 405)
        self.member.crm_access = {"clinic_services": {"view": "business"}, "payments": {}}
        self.member.save(update_fields=["crm_access"])
        self.assertEqual(self.api.get(endpoint, scope).status_code, 403)
        self.assertEqual(self.api.get(download).status_code, 404)
        self.api.force_authenticate(self.foreign)
        self.assertEqual(self.api.get(endpoint, scope).status_code, 404)
        self.assertEqual((StockMovement.objects.count(), Payment.objects.count(), FinancialEvent.objects.count()), before)

    def test_material_passport_paginates_current_material_across_multiple_receipts(self):
        second = StockMovement.objects.create(material=self.material, branch=self.branch,
            kind="receipt", previous=2, quantity=3, actor=self.owner)
        receipts = (self.receipt, second)
        rows = FileAttachment.objects.bulk_create([
            FileAttachment(business=self.business, entity_type="stock_receipt", entity_id=str(receipts[i % 2].pk),
                           original_name=f"receipt-{i}.pdf") for i in range(51)
        ])
        self.upload(entity_id=self.other_movement.pk)
        endpoint = self.endpoint + "stock-material-receipts/"
        scope = {"business": self.business.pk, "branch": self.branch.pk, "material": self.material.pk}
        first_page = self.api.get(endpoint, scope)
        second_page = self.api.get(endpoint, scope | {"page": 2})
        self.assertEqual((first_page.data["count"], len(self.results(first_page)), len(self.results(second_page))), (51, 50, 1))
        self.assertEqual([item["id"] for item in self.results(first_page) + self.results(second_page)],
                         [item.pk for item in reversed(rows)])
