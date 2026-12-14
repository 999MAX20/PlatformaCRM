from datetime import timedelta
from unittest.mock import patch

from django.test import TestCase, override_settings
from django.utils import timezone
from rest_framework.test import APIClient

from apps.core.domain_errors import InvalidTransition
from apps.integrations.providers.smsc import SmsUnavailable
from .identity_crypto import encrypt_medical_value, iin_digest
from .models import MedicalPatientSigningInvite
from . import tests_document_finalization as finalization
from . import tests_document_issuance as issuance
from .tests_document_rules import default_rule
from .tests_patient_services import key


@override_settings(MEDICAL_DATA_KEYS={"test": key(7)}, MEDICAL_DATA_ACTIVE_KEY_ID="test",
    MEDICAL_IDENTITY_INDEX_KEY=key(8), USE_S3=False, MEDICAL_SYNTHETIC_SIGNING_ENABLED=True,
    MEDICAL_SYNTHETIC_SIGNING_BUSINESS_ID=0, MEDICAL_EGOV_PILOT_BUSINESS_ID=0, MEDICAL_SMSC_API_KEY="",
    MEDICAL_SYNTHETIC_ISSUANCE_ENABLED=True, MEDICAL_PATIENT_SMS_PILOT_ENABLED=True, ENVIRONMENT="test",
    FRONTEND_URL="https://crm.example.test")
class PatientSmsSigningTests(TestCase):
    iin = "001122334455"
    setUpTestData = classmethod(finalization.DocumentFinalizationTests.setUpTestData.__func__)
    setUp = issuance.DocumentIssuanceTests.setUp
    rules = finalization.DocumentFinalizationTests.rules
    save = finalization.DocumentFinalizationTests.save
    change = finalization.DocumentFinalizationTests.change
    confirm = finalization.DocumentFinalizationTests.confirm
    render = finalization.DocumentFinalizationTests.render
    start = finalization.DocumentFinalizationTests.start
    finalize = finalization.DocumentFinalizationTests.finalize
    create = issuance.DocumentIssuanceTests.create
    activate = issuance.DocumentIssuanceTests.activate

    def prepare(self):
        self.patient.iin_digest = iin_digest(self.iin, business_id=self.business.pk)
        self.patient.iin_encrypted = encrypt_medical_value(
            self.iin, business_id=self.business.pk, subject_id=self.patient.client_id, purpose="iin",
        )
        self.patient.save(update_fields=["iin_digest", "iin_encrypted"])
        self.rule_version = self.rules(content={"name": "Synthetic patient consent", "services": [],
            "default": default_rule(issuable=True, reviewers=["primary_clinician", "medical_head"],
                signers=["patient_or_representative"])})
        self.version = self.save()
        self.change()

    def begin(self):
        self.patient.client.phone = "+77015550101"
        self.patient.client.save(update_fields=["phone"])
        self.session, _ = self.start()
        self.root = f"/api/medical/documents/versions/{self.version.pk}/"
        self.scope = {"business_id": self.business.pk, "patient_id": self.patient.pk,
            "appointment_id": self.appointment.pk, "session_id": str(self.session.pk), "expected_revision": 1}
        self.staff = APIClient()
        self.staff.force_authenticate(self.doctor)
        response = self.staff.post(self.root + "invite-patient-sms/", self.scope | {"personally_verified": True}, format="json")
        self.assertEqual(response.status_code, 201, response.data)
        self.token = response.data["token"]
        self.message = response.data["message"]
        self.public = APIClient(enforce_csrf_checks=True, REMOTE_ADDR="192.0.2.15")
        self.csrf = self.public.get("/api/auth/csrf/").json()["csrf_token"]

    def patient_post(self, action, **extra):
        return self.public.post(f"/api/medical/patient-signing/{action}/", {"token": self.token, "iin": self.iin} | extra,
            format="json", HTTP_X_CSRFTOKEN=self.csrf)

    def assert_patient_status(self, expected, *, signed=False):
        access = {k: self.scope[k] for k in ("business_id", "patient_id", "appointment_id")}
        page = self.staff.get("/api/medical/documents/", access)
        self.assertEqual(page.status_code, 200, page.data)
        row = next(r for r in page.data["results"] if r["version_id"] == self.version.pk)
        self.assertIsNone(row["egov_state"])
        self.assertTrue(page.data["sms_enabled"])
        signature = row["patient_signature"]
        self.assertEqual(set(signature), {"state", "method", "signed_at"})
        self.assertEqual((signature["method"], signature["state"]), ("sms", expected))
        self.assertEqual(bool(signature["signed_at"]), signed)
        version = self.staff.get(self.root, access)
        self.assertEqual(version.status_code, 200, version.data)
        self.assertEqual(version.data["patient_signature"], signature)
        for path, payload in (("registry-list", {"query": str(self.version.document_id)}),
                              ("registry-match", {"document_id": self.version.document_id, "version_id": self.version.pk})):
            response = self.staff.post(f"/api/medical/documents/{path}/",
                                       {"business_id": self.business.pk, **payload}, format="json")
            self.assertEqual(response.status_code, 200, response.data)
            match = response.data["results"][0] if path == "registry-list" else response.data["result"]
            self.assertEqual(match["version_id"], self.version.pk)
            self.assertEqual(match["patient_signature"], signature)
            self.assertNotIn(self.token, str(match))

    @patch("apps.integrations.providers.smsc.send_consent_code")
    def test_sms_confirmation_to_protected_exact_pdf(self, deliver):
        self.begin()
        self.assert_patient_status("invited")
        with self.assertRaises(InvalidTransition):
            self.finalize()
        denial = self.staff.post(self.root + "advance-signing/", self.scope | {"action": "sign"}, format="json",
            HTTP_IDEMPOTENCY_KEY="staff-cannot-substitute")
        self.assertEqual(denial.status_code, 403)
        for action in ("status", "preview", "download", "request-code"):
            invalid = self.patient_post(action, iin="000000000000")
            self.assertEqual(invalid.status_code, 400)
            self.assertNotIn(self.iin, str(invalid.data))
        deliver.assert_not_called()
        identified = self.patient_post("status").data
        self.assertEqual(identified["iin_masked"], "001*******55")
        self.assertEqual(identified["clinic"], self.business.name)
        self.assertFalse(identified["requested"])
        self.assertEqual(self.patient_post("request-code").status_code, 204)
        phone, code = deliver.call_args.args
        self.assertEqual(phone, "77015550101")
        self.assertEqual(self.patient_post("request-code").status_code, 429)
        deliver.assert_called_once()
        self.assertEqual(self.patient_post("confirm", code=code).status_code, 409)
        preview = self.patient_post("preview")
        self.assertEqual(preview.status_code, 200)
        self.assertEqual(self.patient_post("download").content, preview.content)
        self.assert_patient_status("pending")
        confirmation = self.patient_post("confirm", code=code)
        self.assertEqual(confirmation.status_code, 200)
        self.assertIsNotNone(confirmation.data["signed_at"])
        self.assertEqual(self.patient_post("confirm", code=code).status_code, 403)
        event = self.session.events.get(action="signed")
        self.assertIsNone(event.actor_id)
        self.assertEqual(event.signer, "patient_or_representative")
        self.assertEqual(MedicalPatientSigningInvite.objects.get().code_hash, "")
        self.assert_patient_status("signed", signed=True)
        finalized, _ = self.finalize()
        self.assert_patient_status("signed", signed=True)
        self.assertEqual(finalized.artifact_id, self.artifact.pk)
        self.assertEqual(self.patient_post("status").data["signed_at"], confirmation.data["signed_at"])
        self.assertEqual(self.patient_post("preview").content, preview.content)
        self.assertEqual(self.patient_post("download").content, preview.content)
        grant, access_code, _ = self.create()
        self.activate(grant)
        portal = f"/api/medical/portal/{self.business.slug}/"
        self.assertEqual(self.public.post(portal, {"code": access_code}, format="json",
            HTTP_X_CSRFTOKEN=self.csrf).status_code, 200)
        document_id = self.public.get(portal).data["documents"][0]["id"]
        downloaded = self.public.get(f"{portal}files/{document_id}/?download=1")
        self.assertEqual(downloaded.status_code, 200)
        self.assertEqual(downloaded.content, preview.content)

    @patch("apps.integrations.providers.smsc.send_consent_code")
    def test_expiry_and_changed_phone_close_access(self, deliver):
        self.begin()
        self.assertEqual(self.patient_post("request-code").status_code, 204)
        code = deliver.call_args.args[1]
        self.assertEqual(self.patient_post("preview").status_code, 200)
        self.assertEqual(self.patient_post("confirm", code="999999" if code != "999999" else "000000").status_code, 400)
        MedicalPatientSigningInvite.objects.update(sent_at=timezone.now() - timedelta(minutes=6))
        self.assertEqual(self.patient_post("confirm", code=code).status_code, 400)
        self.patient.client.phone = "+77015550102"
        self.patient.client.save(update_fields=["phone"])
        self.assert_patient_status("invalidated")
        self.assertEqual(self.patient_post("request-code").status_code, 403)
        self.assertEqual(self.patient_post("download").status_code, 403)
        deliver.assert_called_once()

    @patch("apps.integrations.providers.smsc.send_document_link")
    def test_crm_delivers_link_only_for_exact_version_and_original_doctor(self, deliver):
        self.begin()
        route = self.root + "send-patient-sms-link/"
        data = {"token": self.token}
        url = f"https://crm.example.test/medical-signing#{self.token}"
        self.assertEqual(self.message, f"PlatformaCRM: dokument dlya podpisaniya: {url}")
        self.assertNotIn(self.iin, self.message)
        self.assertEqual(self.staff.post(route.replace(f"/{self.version.pk}/", "/999999/"), data).status_code, 403)
        stranger = APIClient()
        stranger.force_authenticate(self.head)
        self.assertEqual(stranger.post(route, data).status_code, 403)
        deliver.assert_not_called()
        deliver.side_effect = SmsUnavailable()
        self.assertEqual(self.staff.post(route, data).status_code, 503)
        self.assertEqual(self.staff.post(route, data).status_code, 429)
        MedicalPatientSigningInvite.objects.update(link_attempted_at=timezone.now() - timedelta(seconds=61))
        deliver.side_effect = None
        self.assertEqual(self.staff.post(route, data).status_code, 204)
        self.assertEqual(self.staff.post(route, data).status_code, 204)
        self.assertEqual(deliver.call_count, 2)
        deliver.assert_called_with("77015550101", url)

    @patch("apps.integrations.providers.smsc.send_consent_code")
    def test_delivery_failure_resend_and_restore_never_expose_or_reactivate_a_code(self, deliver):
        self.begin()
        self.assertEqual(self.patient_post("preview").status_code, 200)
        deliver.side_effect = SmsUnavailable()
        self.assertEqual(self.patient_post("request-code").status_code, 503)
        failed = deliver.call_args.args[1]
        status = self.patient_post("status").data
        self.assertEqual(status["sends_left"], 2)
        self.assertTrue(status["requested"])
        self.assertIsNotNone(status["retry_at"])
        self.assertIsNone(status["code_expires_at"])
        self.assertEqual(self.patient_post("confirm", code=failed).status_code, 400)
        self.assertEqual(MedicalPatientSigningInvite.objects.get().failures, 0)
        deliver.side_effect = None
        with patch("apps.medical.patient_sms_signing.secrets.randbelow", side_effect=[12, 345]):
            for remaining in (1, 0):
                MedicalPatientSigningInvite.objects.update(sent_at=timezone.now() - timedelta(seconds=61))
                self.assertEqual(self.patient_post("request-code").status_code, 204)
                restored = self.patient_post("status").data
                self.assertEqual(restored["sends_left"], remaining)
                self.assertGreater(restored["code_expires_at"], restored["server_time"])
                self.assertNotIn("code", restored)
                self.assertNotIn("code_hash", restored)
        self.assertEqual(self.patient_post("request-code").status_code, 429)
        self.assertEqual(self.patient_post("confirm", code="000012").status_code, 400)
        self.assertEqual(self.patient_post("confirm", code="000345").status_code, 200)
        self.assertEqual(deliver.call_count, 3)
        self.assertIsNone(self.patient_post("status").data["code_expires_at"])

    @patch("apps.integrations.providers.smsc.send_consent_code")
    def test_cancel_during_delivery_does_not_arm_code(self, deliver):
        self.begin()
        self.assertEqual(self.patient_post("preview").status_code, 200)

        def cancel(*_):
            result = self.staff.post(self.root + "advance-signing/", self.scope | {"action": "cancel"},
                                     format="json", HTTP_IDEMPOTENCY_KEY="cancel-during-delivery")
            self.assertEqual(result.status_code, 200, result.data)

        deliver.side_effect = cancel
        self.assertEqual(self.patient_post("request-code").status_code, 409)
        self.assertEqual(MedicalPatientSigningInvite.objects.get().code_hash, "")
        self.assert_patient_status("cancelled")
        self.assertEqual(self.patient_post("confirm", code=deliver.call_args.args[1]).status_code, 403)

    def test_public_rate_limit_is_separate_from_link_failures(self):
        from rest_framework.throttling import ScopedRateThrottle
        self.begin()
        with patch.dict(ScopedRateThrottle.THROTTLE_RATES, {"medical_patient_sms": "1/min"}):
            self.public.defaults["REMOTE_ADDR"] = "192.0.2.45"
            self.assertEqual(self.patient_post("status").status_code, 200)
            self.assertEqual(self.patient_post("status").status_code, 429)
            self.assertEqual(MedicalPatientSigningInvite.objects.get().failures, 0)

    def test_invalid_iin_attempt_limit_and_link_expiry(self):
        self.begin()
        for _ in range(5):
            self.assertEqual(self.patient_post("status", iin="000000000000").status_code, 400)
        self.assertEqual(self.patient_post("preview").status_code, 429)
        self.assert_patient_status("locked")
        with patch("apps.integrations.providers.smsc.send_document_link") as send:
            result = self.staff.post(self.root + "send-patient-sms-link/", {"token": self.token}, format="json")
            self.assertEqual(result.status_code, 403)
            send.assert_not_called()
        MedicalPatientSigningInvite.objects.update(expires_at=timezone.now() - timedelta(seconds=1))
        self.assert_patient_status("expired")
        self.assertEqual(self.patient_post("download").status_code, 403)
