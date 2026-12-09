from io import BytesIO
from pathlib import Path
from tempfile import TemporaryDirectory
from unittest.mock import patch
from uuid import uuid4
from zipfile import ZipFile

from django.core.files.uploadedfile import SimpleUploadedFile
from django.test import TestCase, override_settings
from pypdf import PdfWriter

from apps.businesses.models import BusinessMember
from apps.core.file_scanning import scan_attachment
from apps.core.models import AuditLog, FileAttachment
from apps.core.tests_file_scanning import clean_result

from .models import FinancialEvent, Payment
from .payroll_contract_models import PayrollContractDraft
from .payroll_terms_models import PayrollFixedTermsDraft
from .tests_payroll_terms import FixedTermsFixture


def synthetic_pdf(width=100):
    document = PdfWriter()
    document.add_blank_page(width=width, height=100)
    result = BytesIO()
    document.write(result)
    return result.getvalue()


def synthetic_docx(*paragraphs):
    from docx import Document

    document = Document()
    for paragraph in paragraphs:
        document.add_paragraph(paragraph)
    output = BytesIO()
    document.save(output)
    return output.getvalue()


class PayrollContractsTests(FixedTermsFixture, TestCase):
    url = "/api/payroll/contracts/"

    def setUp(self):
        super().setUp()
        folder = self.enterContext(TemporaryDirectory())
        self.storage = Path(folder)
        self.enterContext(override_settings(
            MEDIA_ROOT=folder, PRIVATE_MEDIA_ROOT=str(self.storage / "private"), USE_S3=False,
        ))

    def upload(self, *, key=None, filename="Synthetic-contract.pdf", content=None, mime="application/pdf", **terms):
        return self.api.post(self.url, self.scope | {
            "kind": "contract", "number": "QA-1",
            "file": SimpleUploadedFile(filename, synthetic_pdf() if content is None else content, content_type=mime),
        } | terms, format="multipart", HTTP_IDEMPOTENCY_KEY=key or uuid4().hex)

    def download(self, draft, **scope):
        return self.api.get(f"{self.url}{draft['id']}/download/", self.scope | scope)

    def review(self, draft, **scope):
        return self.api.get(f"{self.url}{draft['id']}/review/", self.scope | scope)

    @patch("apps.core.file_scanning.scan_stream", side_effect=clean_result)
    def test_conflicting_salary_basis_is_private_read_only_and_requires_review(self, scanner):
        result = self.upload(filename="Terms.docx", mime="application/vnd.openxmlformats-officedocument.wordprocessingml.document",
                             content=synthetic_docx("Оклад gross 123456", "Тот же оклад 123456 на руки"))
        self.assertEqual(result.status_code, 201, result.data)
        draft = result.data
        attachment = PayrollContractDraft.objects.get(pk=draft["id"]).attachment
        self.assertEqual(self.review(draft).status_code, 423)
        self.assertEqual(scan_attachment(attachment.pk, self.business.pk), "clean")
        scanner.assert_called_once()

        response = self.review(draft)
        expected = {"contract": draft["id"], "revision": 1, "state": "review_required", "reason": "conflicting_basis",
                    "signals": [{"basis": "gross", "paragraph": 1}, {"basis": "net", "paragraph": 2}]}
        self.assertEqual(response.status_code, 200, response.data)
        self.assertEqual(response.data, expected)
        self.assertEqual(response["Cache-Control"], "private, no-store")
        self.assertEqual(self.review(draft).data, expected)
        self.assertEqual(self.api.post(f"{self.url}{draft['id']}/review/", self.scope, format="json").status_code, 405)
        self.assertEqual(self.review(draft, member=self.namesake.pk).status_code, 404)
        foreign = BusinessMember.objects.get(business=self.other_business, user=self.other_owner)
        self.api.force_authenticate(self.other_owner)
        self.assertEqual(self.review(draft, business=self.other_business.pk, member=foreign.pk).status_code, 404)
        self.employee.crm_access = {"payments": {"view": "business", "manage": "business"}}
        self.employee.save(update_fields=["crm_access"])
        self.api.force_authenticate(self.employee.user)
        self.assertEqual(self.review(draft).status_code, 403)
        self.assertEqual(PayrollContractDraft.objects.count(), 1)
        self.assertFalse(PayrollFixedTermsDraft.objects.exists())
        self.assertFalse(Payment.objects.exists())
        self.assertFalse(FinancialEvent.objects.exists())

    @patch("apps.core.file_scanning.scan_stream", side_effect=clean_result)
    def test_contract_review_does_not_confirm_a_single_signal_or_guess_missing_text(self, _scanner):
        word_mime = "application/vnd.openxmlformats-officedocument.wordprocessingml.document"
        samples = [
            ("Basis.docx", word_mime, synthetic_docx("До удержаний"), "basis_unconfirmed", [{"basis": "gross", "paragraph": 1}]),
            ("Unknown.docx", word_mime, synthetic_docx("Оклад согласуем отдельно"), "basis_not_found", []),
            ("Image.pdf", "application/pdf", synthetic_pdf(), "text_unavailable", []),
        ]
        for filename, mime, content, reason, signals in samples:
            with self.subTest(filename=filename):
                result = self.upload(filename=filename, mime=mime, content=content)
                self.assertEqual(result.status_code, 201, result.data)
                attachment = PayrollContractDraft.objects.get(pk=result.data["id"]).attachment
                self.assertEqual(scan_attachment(attachment.pk, self.business.pk), "clean")
                review = self.review(result.data)
                self.assertEqual(review.status_code, 200, review.data)
                self.assertEqual(review.data["state"], "review_required")
                self.assertEqual(review.data["reason"], reason)
                self.assertEqual(review.data["signals"], signals)

    def test_versions_file_replay_and_duplicate_contents_are_private_drafts(self):
        token = uuid4().hex
        first = self.upload(key=token, signed_on="2026-12-09", ends_on="2027-01-10")
        self.assertEqual(first.status_code, 201, first.data)
        self.assertEqual(first.headers["Cache-Control"], "private, no-store")
        self.assertEqual(self.upload(key=token, signed_on="2026-12-09", ends_on="2027-01-10").data, first.data)
        self.assertEqual(self.upload(key=token, number="Changed").status_code, 409)
        same = self.upload(filename="Another-name.pdf")
        self.assertEqual((same.status_code, same.data), (200, first.data))
        second = self.upload(kind="addendum", content=synthetic_pdf(101), number="QA-2")
        self.assertEqual(second.status_code, 201, second.data)
        self.assertEqual(second.data["revision"], 2)
        listing = self.api.get(self.url, self.scope)
        self.assertEqual(listing.data["items"], [second.data, first.data])
        self.assertEqual(self.api.get(self.url, self.scope | {"before": 2}).data["items"], [first.data])
        self.assertEqual(self.api.get(self.url, self.scope | {"member": self.namesake.pk}).data["items"], [])
        self.assertFalse(FileAttachment.objects.filter(original_name="Synthetic-contract.pdf").exists())
        audit = AuditLog.objects.filter(business=self.business, metadata__kind="payroll_contract_draft")
        self.assertEqual(audit.count(), 2)
        self.assertTrue(all(set(row.metadata) == {"kind", "member", "revision"} for row in audit))
        self.assertFalse(Payment.objects.exists())
        self.assertFalse(FinancialEvent.objects.exists())

    @patch("apps.core.file_scanning.scan_stream", side_effect=clean_result)
    def test_download_checks_quarantine_owner_employee_and_tenant(self, scanner):
        created = self.upload()
        self.assertEqual(created.status_code, 201, created.data)
        draft = created.data
        blob = PayrollContractDraft.objects.get(pk=draft["id"]).attachment
        self.assertFalse(draft["can_download"])
        self.assertEqual(self.download(draft).status_code, 423)
        self.assertEqual(scan_attachment(blob.id, self.business.id), "clean")
        scanner.assert_called_once()
        listing = self.api.get(self.url, self.scope)
        self.assertTrue(listing.data["items"][0]["can_download"])
        response = self.download(draft)
        self.assertEqual(response.status_code, 200)
        self.assertEqual(response["X-Content-Type-Options"], "nosniff")
        self.assertEqual(response["Cache-Control"], "private, no-store")
        self.assertEqual(response["Content-Disposition"], 'attachment; filename="Synthetic-contract.pdf"')
        self.assertEqual(b"".join(response.streaming_content), synthetic_pdf())
        self.assertEqual(self.download(draft, member=self.namesake.pk).status_code, 404)
        path = blob.file.name.removeprefix("private/")
        for route in (f"/api/file-attachments/{blob.pk}/download/", f"/api/files/private/{path}/"):
            with self.subTest(route=route):
                self.assertEqual(self.api.get(route).status_code, 404)
        foreign = BusinessMember.objects.get(business=self.other_business, user=self.other_owner)
        self.assertEqual(self.download(draft, member=foreign.pk).status_code, 404)
        self.api.force_authenticate(self.other_owner)
        self.assertEqual(self.download(draft, business=self.other_business.pk, member=foreign.pk).status_code, 404)
        self.employee.role = BusinessMember.Roles.MANAGER
        self.employee.crm_access = {"payments": {"view": "business", "manage": "business"}}
        self.employee.save(update_fields=["role", "crm_access"])
        self.api.force_authenticate(self.employee.user)
        self.assertEqual(self.api.get(self.url, self.scope).status_code, 403)
        self.assertEqual(self.download(draft).status_code, 403)
        self.assertEqual(self.upload().status_code, 403)
        self.assertEqual(AuditLog.objects.filter(action=AuditLog.Actions.DOWNLOAD,
                                                metadata__kind="payroll_contract_draft").count(), 1)

    def test_invalid_upload_dates_format_and_macros_leave_no_files(self):
        archive = BytesIO()
        with ZipFile(archive, "w") as document:
            document.writestr("[Content_Types].xml", "<Types/>")
            document.writestr("word/document.xml", "<document/>")
            document.writestr("Word/VbaProject.bin", "synthetic-placeholder")
        examples = (
            {"mime": "text/plain"}, {"content": b"plain text"},
            {"signed_on": "2027-01-01", "ends_on": "2026-12-09"},
            {"filename": "Synthetic.docx", "content": archive.getvalue(),
             "mime": "application/vnd.openxmlformats-officedocument.wordprocessingml.document"},
        )
        for changes in examples:
            with self.subTest(changes=changes.keys()):
                self.assertEqual(self.upload(**changes).status_code, 400)
        self.assertFalse(PayrollContractDraft.objects.exists())
        self.assertFalse(FileAttachment.objects.exists())
        self.assertFalse(any(path.is_file() for path in self.storage.rglob("*")))

    def test_audit_failure_rolls_back_storage_and_same_key_can_retry(self):
        token = uuid4().hex
        self.api.raise_request_exception = False
        with patch("apps.payments.payroll_contracts.write_actor_audit_log", side_effect=RuntimeError("Audit unavailable")):
            self.assertEqual(self.upload(key=token).status_code, 500)
        self.assertFalse(FileAttachment.objects.exists())
        self.assertFalse(PayrollContractDraft.objects.exists())
        self.assertFalse(any(path.is_file() for path in self.storage.rglob("*")))
        self.assertEqual(self.upload(key=token).status_code, 201)
        self.employee.is_active = False
        self.employee.save(update_fields=["is_active"])
        self.assertFalse(self.api.get(self.url, self.scope).data["can_upload"])
        self.assertEqual(self.upload(key=token).status_code, 409)

    def test_unapplied_schema_is_explicit_in_list_upload_and_download(self):
        with patch("apps.payments.payroll_contract_views.contracts_available", return_value=False):
            listing = self.api.get(self.url, self.scope)
            self.assertEqual(listing.data["state"], "setup_required")
            self.assertFalse(listing.data["can_upload"])
            self.assertEqual(self.upload().status_code, 503)
            self.assertEqual(self.download({"id": 1}).status_code, 503)
