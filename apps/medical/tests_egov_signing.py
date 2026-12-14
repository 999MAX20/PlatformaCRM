import hashlib
import json
from datetime import timedelta
from unittest.mock import patch

from django.test import SimpleTestCase, TestCase, override_settings
from django.utils import timezone
from rest_framework.test import APIClient

from apps.medical.employee_test_data import import_employee_fixtures
from apps.businesses.models import Business, RolePermission
from apps.core.domain_errors import ProviderUnavailable
from apps.core.models import FileAttachment
from apps.integrations.providers.egov_signing import EgovSigningGateway, EgovSigningStatus
from apps.integrations.providers.nca_document_signature import NcaVerificationError, VerifiedDocumentCms
from . import tests_document_signing_pdf as fixtures
from .egov_signing_models import MedicalEgovSigningAttempt
from .identity_crypto import decrypt_medical_value, encrypt_medical_value, iin_digest
from .models import MedicalDocumentFinalization, MedicalSigningSession
from .tests_document_rules import default_rule
from .tests_patient_services import key
from .tasks import refresh_egov_signatures


@override_settings(MEDICAL_EGOV_PILOT_GATEWAY_URL="http://127.0.0.1:39842",
                   MEDICAL_EGOV_PILOT_GATEWAY_TOKEN="local-integration-test-token")
class EgovGatewayTransportTests(SimpleTestCase):
    def test_rejects_wrong_gateway_and_untrusted_launch_url(self):
        gateway = EgovSigningGateway()
        for url in ("https://forged.test/launch/1", "http://127.0.0.1:39842/other",
                    "http://127.0.0.1:39842/launch/../other", "http://127.0.0.1:39842/launch/%2e%2e",
                    "javascript:alert(1)"):
            with self.subTest(url=url), self.assertRaises(ValueError):
                gateway.launch_url(url)
        with override_settings(MEDICAL_EGOV_PILOT_GATEWAY_URL="http://127.0.0.1:39842@forged.test"):
            with self.assertRaises(ProviderUnavailable):
                EgovSigningGateway()

    def test_session_binding_and_gateway_payload(self):
        gateway = EgovSigningGateway()
        with patch.object(gateway.opener, "open") as opened:
            response = opened.return_value.__enter__.return_value
            response.read.return_value = b'{"sessionId":"another","documentSha256":"hash","status":"signed"}'
            with self.assertRaises(ProviderUnavailable):
                gateway.start("our-session", "hash", b"PDF", timezone.now())
            request = opened.call_args.args[0]
            self.assertEqual(request.get_method(), "PUT")
            self.assertTrue(request.full_url.endswith("/v1/egov/sessions/our-session"))
            self.assertEqual(json.loads(request.data)["documentBase64"], "UERG")
            self.assertIn("Bearer ", request.get_header("Authorization"))


@override_settings(
    ENVIRONMENT="test", FRONTEND_URL="http://127.0.0.1:5173", MEDICAL_DATA_KEYS={"test": key(7)}, MEDICAL_DATA_ACTIVE_KEY_ID="test",
    MEDICAL_IDENTITY_INDEX_KEY=key(8), USE_S3=False, MEDICAL_SYNTHETIC_SIGNING_ENABLED=True,
    MEDICAL_SYNTHETIC_SIGNING_BUSINESS_ID=0, MEDICAL_PATIENT_SMS_PILOT_ENABLED=False,
    MEDICAL_EGOV_PILOT_GATEWAY_URL="http://127.0.0.1:39842",
    MEDICAL_EGOV_PILOT_GATEWAY_TOKEN="local-integration-test-token",
    NCA_IDENTITY_JAVA_PATH="test-java", NCA_IDENTITY_CLASSPATH="test-classes",
    NCA_IDENTITY_POLICY_PATH="test-policy", NCA_IDENTITY_POLICY_SHA256="1" * 64,
)
class EgovSigningTests(TestCase):
    setUpTestData = classmethod(fixtures.DocumentSigningPDFTests.setUpTestData.__func__)
    rules = fixtures.DocumentSigningPDFTests.rules
    save = fixtures.DocumentSigningPDFTests.save
    change = fixtures.DocumentSigningPDFTests.change
    confirm = fixtures.DocumentSigningPDFTests.confirm
    render = fixtures.DocumentSigningPDFTests.render
    complete_reviews = fixtures.DocumentSigningPDFTests.complete_reviews
    iin = "123456789012"
    launch = "http://127.0.0.1:39842/launch/egov-fixture"

    def prepare(self):
        self.patient.iin_encrypted = encrypt_medical_value(
            self.iin, business_id=self.business.pk, subject_id=self.patient.client_id, purpose="iin",
        )
        self.patient.iin_digest = iin_digest(self.iin, business_id=self.business.pk)
        self.patient.save(update_fields=["iin_encrypted", "iin_digest"])
        self.rules(content={"name": "Consent", "services": [], "default": default_rule(
            reviewers=["primary_clinician", "medical_head"], signers=["patient_or_representative"],
        )})
        self.version = self.save()
        self.change()

    def setUp(self):
        fixtures.DocumentSigningPDFTests.setUp(self)
        self.complete_reviews()
        self.artifact, _ = self.render()
        FileAttachment.objects.filter(pk=self.artifact.attachment_id).update(
            scan_status="clean", scan_sha256=self.artifact.sha256,
        )
        pilot = override_settings(MEDICAL_EGOV_PILOT_BUSINESS_ID=self.business.pk)
        pilot.enable()
        self.addCleanup(pilot.disable)
        self.public = APIClient()
        self.api = APIClient()
        self.api.force_authenticate(self.doctor)
        self.root = f"/api/medical/documents/versions/{self.version.pk}/"
        self.scope = dict(business_id=self.business.pk, patient_id=self.patient.pk, appointment_id=self.appointment.pk)


    def invite(self, key="egov-1", **overrides):
        return self.api.post(self.root + "egov-invite/", self.scope | {"artifact_id": self.artifact.pk} | overrides,
                             format="json", HTTP_IDEMPOTENCY_KEY=key)

    def revoke(self, item):
        return self.api.post(self.root + "egov-revoke/", self.scope | {"session_id": str(item)}, format="json")

    def state(self):
        return self.api.get(self.root + "signing/", self.scope | {"language": "ru"})

    def patient_request(self, action, token, iin=None):
        return self.public.post(f"/api/medical/patient-egov/{action}/",
                                {"token": token, "iin": self.iin if iin is None else iin}, format="json")

    def link(self, response):
        self.assertEqual(response.status_code, 200, response.data)
        return response.data["link"].split("#egov.")[1]

    def start_patient(self, token):
        self.assertEqual(self.patient_request("preview", token).status_code, 200)
        return self.patient_request("start", token)

    def test_staff_invites_patient_reviews_and_worker_archives_exact_pdf(self):
        cms = b"fixture detached CMS"
        pending = EgovSigningStatus("pending", self.launch)
        verified = VerifiedDocumentCms("TEST", self.artifact.sha256, hashlib.sha256(cms).hexdigest(),
                                       "f" * 64, timezone.now())
        with patch("apps.medical.egov_signing.EgovSigningGateway.start", return_value=pending) as create:
            invitation = self.invite()
            token = self.link(invitation)
            item_id = invitation.data["id"]
            self.assertEqual(self.invite("replay").data, invitation.data)
            self.assertEqual(invitation["Cache-Control"], "no-store, private")
            self.assertEqual(self.state().data["egov"]["current"]["state"], "invited")
            self.assertEqual(self.patient_request("start", token).status_code, 409)
            create.assert_not_called()
            preview = self.patient_request("preview", token)
            self.assertEqual(hashlib.sha256(preview.content).hexdigest(), self.artifact.sha256)
            self.assertEqual(preview["Cache-Control"], "no-store, private")
            self.assertEqual(self.patient_request("start", token).data["launch_url"], self.launch)
            self.assertEqual(self.patient_request("start", token).data["launch_url"], self.launch)
            self.assertEqual(create.call_count, 1)
            self.assertEqual(hashlib.sha256(create.call_args.args[2]).hexdigest(), self.artifact.sha256)
        self.assertNotIn("launch_url", self.state().data["egov"]["current"])
        self.assertNotIn(token, self.state().content.decode())
        synthetic = self.api.post(self.root + "start-signing/", self.scope | {"artifact_id": self.artifact.pk},
                                  format="json", HTTP_IDEMPOTENCY_KEY="cannot-bypass")
        self.assertEqual(synthetic.status_code, 409)
        with patch("apps.medical.egov_signing.EgovSigningGateway.read", return_value=EgovSigningStatus("signed", cms=cms)) as read, patch(
            "apps.medical.egov_signing.verify_detached_document_cms", return_value=verified,
        ) as verify:
            self.assertEqual(refresh_egov_signatures(), 1)
            self.assertEqual(refresh_egov_signatures(), 0)
            self.assertEqual(self.patient_request("status", token).data["state"], "signed")
            read.assert_called_once()
            self.assertEqual(verify.call_args.kwargs["expected_iin"], self.iin)
        item = MedicalEgovSigningAttempt.objects.get(pk=item_id)
        evidence = json.loads(decrypt_medical_value(item.evidence_encrypted, business_id=self.business.pk,
                                                   subject_id=item.pk.int, purpose="egov_cms"))
        self.assertEqual(evidence["document_sha256"], self.artifact.sha256)
        self.assertEqual(evidence["cms_sha256"], hashlib.sha256(cms).hexdigest())
        self.assertNotIn(self.iin, json.dumps(evidence))
        self.assertFalse(MedicalSigningSession.objects.exists())
        self.assertFalse(MedicalDocumentFinalization.objects.exists())
        self.assertEqual(self.state().data["egov"]["current"]["state"], "signed")
        card = self.api.get("/api/medical/documents/", self.scope)
        self.assertEqual(card.status_code, 200, card.data)
        self.assertEqual(card.data["results"][0]["egov_state"], "signed")
        signature = card.data["results"][0]["patient_signature"]
        self.assertEqual(signature, {"method": "egov", "state": "signed", "signed_at": item.ended_at})
        version = self.api.get(self.root, self.scope)
        self.assertEqual(version.status_code, 200, version.data)
        self.assertEqual(version.data["patient_signature"], signature)
        registry = self.api.post("/api/medical/documents/registry-list/", {"business_id": self.business.pk}, format="json")
        self.assertEqual(registry.status_code, 200, registry.data)
        self.assertEqual(registry.data["results"][0]["patient_signature"], signature)
        with override_settings(MEDICAL_EGOV_PILOT_BUSINESS_ID=0):
            synthetic = self.api.post(self.root + "start-signing/", self.scope | {"artifact_id": self.artifact.pk},
                                      format="json", HTTP_IDEMPOTENCY_KEY="cannot-bypass-archived")
            self.assertEqual(synthetic.status_code, 409)
        type(self.patient).objects.filter(pk=self.patient.pk).update(revision=self.patient.revision + 1)
        self.assertEqual(self.api.get("/api/medical/documents/", self.scope).data["results"][0]["egov_state"], "signed")

    @override_settings(MEDICAL_PATIENT_SMS_PILOT_ENABLED=True, MEDICAL_SMSC_API_KEY="fake-test-key")
    def test_two_methods_share_one_review_and_require_revocation_to_switch(self):
        self.patient.client.phone = "+77015550101"
        self.patient.client.save(update_fields=["phone"])
        state = self.state().data
        self.assertTrue(state["egov"]["can_start"])
        self.assertEqual(state["sms"], "ready")
        self.assertTrue(state["can_start"])
        self.assertIsNone(state["patient_signature"])
        started = self.api.post(self.root + "start-signing/", self.scope | {"artifact_id": self.artifact.pk},
                                format="json", HTTP_IDEMPOTENCY_KEY="sms-start")
        self.assertEqual(started.status_code, 200, started.data)
        session = self.state().data["current"]
        request = self.scope | {"session_id": session["id"], "expected_revision": session["revision"]}
        linked = self.api.post(self.root + "invite-patient-sms/", request | {"personally_verified": True}, format="json")
        self.assertEqual(linked.status_code, 201, linked.data)
        self.assertEqual(self.invite().status_code, 409)
        state = self.state().data
        self.assertIsNone(state["egov"])
        self.assertFalse(state["can_sign"])
        self.assertEqual(state["patient_signature"]["method"], "sms")
        self.assertNotIn(linked.data["token"], str(state))
        cancelled = self.api.post(self.root + "advance-signing/", request | {"action": "cancel"},
                                  format="json", HTTP_IDEMPOTENCY_KEY="sms-cancel")
        self.assertEqual(cancelled.status_code, 200, cancelled.data)
        self.link(self.invite())
        state = self.state().data
        self.assertEqual(state["patient_signature"]["method"], "egov")
        self.assertFalse(state["can_start"])
        self.assertEqual(self.public.post("/api/medical/patient-signing/status/", {
            "token": linked.data["token"], "iin": self.iin,
        }, format="json").status_code, 403)

    def test_only_initiator_can_refresh_after_patient_leaves_and_claim_is_shared_with_worker(self):
        invitation = self.invite()
        token = self.link(invitation)
        with patch.object(EgovSigningGateway, "start", return_value=EgovSigningStatus("pending", self.launch)):
            self.assertEqual(self.start_patient(token).status_code, 200)
        data = self.scope | {"session_id": invitation.data["id"]}
        url = self.root + "egov-refresh/"
        with patch.object(EgovSigningGateway, "read", return_value=EgovSigningStatus("pending", self.launch)) as read:
            self.api.force_authenticate(self.owner)
            self.assertEqual(self.api.post(url, data, format="json").status_code, 403)
            self.api.force_authenticate(self.doctor)
            self.assertEqual(self.api.post(url, data | {"appointment_id": self.appointment.pk + 1},
                                           format="json").status_code, 403)
            read.assert_not_called()
            self.assertEqual(self.api.post(url, data, format="json").status_code, 200)
            self.assertEqual(self.api.post(url, data, format="json").status_code, 200)
            self.assertEqual(refresh_egov_signatures(), 0)
            read.assert_called_once()
        MedicalEgovSigningAttempt.objects.update(next_check_at=timezone.now() - timedelta(seconds=1))
        with patch.object(EgovSigningGateway, "read", side_effect=ProviderUnavailable()):
            self.assertEqual(self.api.post(url, data, format="json").status_code, 503)
        self.assertEqual(self.state().data["patient_signature"]["state"], "pending")

    def test_gateway_recovery_reuses_pending_attempt_and_delays_retry(self):
        token = self.link(self.invite())
        with patch.object(EgovSigningGateway, "start", return_value=EgovSigningStatus("pending", self.launch)):
            self.assertEqual(self.start_patient(token).status_code, 200)
        with patch.object(EgovSigningGateway, "read", side_effect=ProviderUnavailable()) as read:
            self.assertEqual(refresh_egov_signatures(), 0)
            self.assertEqual(refresh_egov_signatures(), 0)
            read.assert_called_once()
        pending = MedicalEgovSigningAttempt.objects.get()
        self.assertGreater(pending.next_check_at, timezone.now())
        self.assertLessEqual(pending.next_check_at, timezone.now() + timedelta(seconds=10))
        MedicalEgovSigningAttempt.objects.update(next_check_at=timezone.now() - timedelta(seconds=1))
        with patch.object(EgovSigningGateway, "read", return_value=EgovSigningStatus("cancelled")) as read:
            self.assertEqual(refresh_egov_signatures(), 1)
            read.assert_called_once_with(pending.pk, pending.document_sha256)
        self.assertEqual(self.state().data["patient_signature"]["state"], "cancelled")
        self.assertTrue(self.state().data["egov"]["can_start"])

    def test_lost_create_response_reuses_attempt_and_revoke_blocks_results(self):
        invitation = self.invite()
        token = self.link(invitation)
        item = MedicalEgovSigningAttempt.objects.get()
        with patch("apps.medical.egov_signing.EgovSigningGateway.start", side_effect=ProviderUnavailable()):
            self.assertEqual(self.start_patient(token).status_code, 503)
        with patch("apps.medical.egov_signing.EgovSigningGateway.start", return_value=EgovSigningStatus("pending", self.launch)) as start:
            self.assertEqual(self.patient_request("start", token).data["state"], "pending")
            self.assertEqual(start.call_args.args[0], item.pk)
        with patch("apps.medical.egov_signing.EgovSigningGateway.cancel", side_effect=ProviderUnavailable()):
            self.assertEqual(self.revoke(item.pk).status_code, 503)
        self.assertEqual(self.state().data["egov"]["current"]["state"], "cancelling")
        self.assertEqual(self.patient_request("status", token).status_code, 403)
        with patch("apps.medical.egov_signing.EgovSigningGateway.cancel") as cancel, patch("apps.medical.egov_signing.EgovSigningGateway.read") as read:
            self.assertEqual(self.revoke(item.pk).data["state"], "cancelled")
            self.assertEqual(self.revoke(item.pk).data["state"], "cancelled")
            self.assertEqual(refresh_egov_signatures(), 0)
            cancel.assert_called_once()
            read.assert_not_called()

    @override_settings(MEDICAL_SMSC_API_KEY="fake-test-key")
    def test_locked_invitation_is_not_resent_and_can_be_replaced_after_revocation(self):
        invited = self.invite()
        token = self.link(invited)
        for _ in range(5):
            self.assertEqual(self.patient_request("status", token, "123456789011").status_code, 400)
        status = self.state().data
        self.assertTrue(status["egov"]["current"]["locked"])
        self.assertFalse(status["egov"]["can_start"])
        self.assertFalse(status["egov"]["can_send_sms"])
        self.assertEqual(status["patient_signature"]["state"], "locked")
        row = self.api.get("/api/medical/documents/", self.scope).data["results"][0]
        self.assertEqual(row["patient_signature"], status["patient_signature"])
        self.assertEqual(self.invite("cannot-reissue").status_code, 409)
        with patch("apps.medical.egov_signing.smsc.send_document_link") as send:
            response = self.api.post(self.root + "egov-send/", self.scope | {
                "session_id": invited.data["id"], "personally_verified": True,
            }, format="json")
            self.assertEqual(response.status_code, 403)
            send.assert_not_called()
        self.assertEqual(self.revoke(invited.data["id"]).data["state"], "cancelled")
        replacement = self.link(self.invite("after-revocation"))
        self.assertNotEqual(replacement, token)
        self.assertEqual(self.patient_request("status", token).status_code, 403)
        self.assertEqual(self.patient_request("status", replacement).status_code, 200)

    def test_expiry_wrong_iin_revocation_and_new_link(self):
        token = self.link(self.invite())
        for _ in range(5):
            self.assertEqual(self.patient_request("status", token, "123456789011").status_code, 400)
        self.assertEqual(self.patient_request("status", token).status_code, 429)
        item = MedicalEgovSigningAttempt.objects.get()
        now = timezone.now()
        MedicalEgovSigningAttempt.objects.filter(pk=item.pk).update(
            started_at=now - timedelta(minutes=11), expires_at=now - timedelta(minutes=1),
        )
        self.assertEqual(self.state().data["egov"]["current"]["state"], "expired")
        new = self.invite("after-expiry")
        self.assertNotEqual(self.link(new), token)
        self.assertEqual(self.patient_request("status", token).status_code, 403)
        with patch("apps.medical.egov_signing.EgovSigningGateway.cancel") as cancel:
            self.assertEqual(self.revoke(new.data["id"]).data["state"], "cancelled")
            cancel.assert_not_called()

    def test_wrong_signer_rejected_and_role_is_rechecked(self):
        token = self.link(self.invite())
        with patch("apps.medical.egov_signing.EgovSigningGateway.start", return_value=EgovSigningStatus("pending", self.launch)):
            self.assertEqual(self.start_patient(token).status_code, 200)
        with patch("apps.medical.egov_signing.EgovSigningGateway.read", return_value=EgovSigningStatus("signed", cms=b"test")), patch(
            "apps.medical.egov_signing.verify_detached_document_cms", side_effect=NcaVerificationError("IDENTITY_MISMATCH"),
        ):
            self.assertEqual(refresh_egov_signatures(), 1)
        item = MedicalEgovSigningAttempt.objects.get()
        self.assertEqual(item.state, "rejected")
        self.assertEqual(self.state().data["patient_signature"]["state"], "rejected")
        self.assertEqual(item.evidence_encrypted, "")
        other = Business.objects.create(name="Other eGov business", owner=self.owner)
        self.assertEqual(self.invite(business_id=other.pk).status_code, 403)
        self.api.force_authenticate(self.owner)
        self.assertIsNone(self.state().data.get("egov"))
        self.assertEqual(self.invite("owner").status_code, 403)
        self.assertEqual(self.revoke(item.pk).status_code, 403)
        self.api.force_authenticate(self.doctor)
        pending = self.link(self.invite("after-failure"))
        RolePermission.objects.filter(business_role=self.role, resource="medical_documents", action="sign").update(is_allowed=False)
        import_employee_fixtures()
        self.assertEqual(self.patient_request("preview", pending).status_code, 403)

    def test_cancellation_wins_if_verification_finishes_after_revocation(self):
        invitation = self.invite()
        item_id = invitation.data["id"]
        with patch("apps.medical.egov_signing.EgovSigningGateway.start", return_value=EgovSigningStatus("pending", self.launch)):
            self.assertEqual(self.start_patient(self.link(invitation)).status_code, 200)

        def verify(_config, **kwargs):
            self.assertEqual(self.revoke(item_id).data["state"], "cancelled")
            return VerifiedDocumentCms("TEST", kwargs["expected_sha256"], "d" * 64, "f" * 64, timezone.now())

        with patch("apps.medical.egov_signing.EgovSigningGateway.read", return_value=EgovSigningStatus("signed", cms=b"late")), patch(
            "apps.medical.egov_signing.EgovSigningGateway.cancel",
        ), patch("apps.medical.egov_signing.verify_detached_document_cms", side_effect=verify):
            self.assertEqual(refresh_egov_signatures(), 1)
        self.assertEqual(MedicalEgovSigningAttempt.objects.get(pk=item_id).evidence_encrypted, "")

    def test_production_oversize_and_wrong_public_token_never_reach_gateway(self):
        with patch("apps.medical.egov_signing.EgovSigningGateway.start") as start:
            with override_settings(ENVIRONMENT="production"):
                self.assertEqual(self.invite().status_code, 403)
            self.assertEqual(self.patient_request("status", "a" * 43).status_code, 403)
            FileAttachment.objects.filter(pk=self.artifact.attachment_id).update(size=98_305)
            self.assertTrue(self.state().data["egov"]["too_large"])
            self.assertEqual(self.invite().status_code, 400)
            start.assert_not_called()

    @override_settings(MEDICAL_SMSC_API_KEY="fake-test-key")
    def test_sms_sends_exact_link_at_most_once_on_replay(self):
        self.patient.client.phone = "+77010000001"
        self.patient.client.normalized_phone = "77010000001"
        self.patient.client.save(update_fields=["phone", "normalized_phone"])
        invite = self.invite()
        self.link(invite)
        with patch("apps.medical.egov_signing.smsc.send_document_link") as send:
            for _ in range(2):
                reply = self.api.post(self.root + "egov-send/", self.scope | {
                    "session_id": invite.data["id"], "personally_verified": True,
                }, format="json")
                self.assertEqual(reply.status_code, 200, reply.data)
            send.assert_called_once_with("77010000001", invite.data["link"])
