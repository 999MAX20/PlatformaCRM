"""The SMS and eGov pilots must serialize on the same clinic, patient and review."""

from unittest import skipUnless
from unittest.mock import patch

from django.db import connection
from django.test import TransactionTestCase, override_settings
from rest_framework.exceptions import PermissionDenied, Throttled

from . import tests_egov_signing as egov
from . import tests_order_concurrency as races
from .egov_signing import invite_egov_signing
from .egov_signing_models import MedicalEgovSigningAttempt
from .models import MedicalPatientSigningInvite, MedicalSigningSession
from .patient_sms_signing import confirm_patient_code, invite_patient, read_patient_invite, request_patient_sms
from .signing_services import start_synthetic_signing
from .tests_patient_services import key


@skipUnless(connection.vendor == "postgresql", "Signing races require PostgreSQL row locks")
@override_settings(
    ENVIRONMENT="test", FRONTEND_URL="http://127.0.0.1:5173", MEDICAL_DATA_KEYS={"test": key(7)},
    MEDICAL_DATA_ACTIVE_KEY_ID="test", MEDICAL_IDENTITY_INDEX_KEY=key(8), USE_S3=False,
    MEDICAL_SYNTHETIC_SIGNING_ENABLED=True, MEDICAL_SYNTHETIC_SIGNING_BUSINESS_ID=0,
    MEDICAL_PATIENT_SMS_PILOT_ENABLED=True, MEDICAL_SMSC_API_KEY="",
    MEDICAL_EGOV_PILOT_GATEWAY_URL="http://127.0.0.1:39842",
    MEDICAL_EGOV_PILOT_GATEWAY_TOKEN="local-integration-test-token",
    NCA_IDENTITY_JAVA_PATH="test-java", NCA_IDENTITY_CLASSPATH="test-classes",
    NCA_IDENTITY_POLICY_PATH="test-policy", NCA_IDENTITY_POLICY_SHA256="1" * 64,
)
class PatientSigningConcurrencyTests(TransactionTestCase):
    rules = egov.EgovSigningTests.rules
    save = egov.EgovSigningTests.save
    change = egov.EgovSigningTests.change
    confirm = egov.EgovSigningTests.confirm
    render = egov.EgovSigningTests.render
    complete_reviews = egov.EgovSigningTests.complete_reviews
    prepare = egov.EgovSigningTests.prepare
    iin = egov.EgovSigningTests.iin
    parallel = races.OrderConcurrencyTests.parallel

    def setUp(self):
        egov.EgovSigningTests.setUpTestData.__func__(self)
        egov.EgovSigningTests.setUp(self)
        self.patient.client.phone = "+77015550101"
        self.patient.client.save(update_fields=["phone"])
        self.command = dict(**self.scope, actor=self.doctor, version_id=self.version.pk)

    def start_sms(self):
        return start_synthetic_signing(**self.command, artifact_id=self.artifact.pk, idempotency_key="sms")[0]

    def test_first_channel_reserves_review_across_methods(self):
        result = self.parallel([
            lambda: self.start_sms().state,
            lambda: invite_egov_signing(**self.command, artifact_id=self.artifact.pk, idempotency_key="egov")["id"],
        ])
        self.assertEqual(result.count("conflict"), 1)
        self.assertEqual(MedicalEgovSigningAttempt.objects.count() + MedicalSigningSession.objects.count(), 1)

    @patch("apps.integrations.providers.smsc.send_consent_code")
    def test_duplicate_code_delivery_and_confirmation_have_one_winner(self, deliver):
        session = self.start_sms()
        payload = invite_patient(**self.command, session_id=session.pk, expected_revision=1, personally_verified=True)
        token = payload["token"]
        read_patient_invite(token, self.iin, action="preview")

        def send():
            try:
                return request_patient_sms(token, self.iin)
            except Throttled:
                return "wait"

        self.assertCountEqual(self.parallel([send, send]), [True, "wait"])
        deliver.assert_called_once()
        self.assertEqual(MedicalPatientSigningInvite.objects.get().sends, 1)

        def confirm():
            try:
                return bool(confirm_patient_code(token, self.iin, deliver.call_args.args[1])["signed_at"])
            except PermissionDenied:
                return "denied"

        self.assertCountEqual(self.parallel([confirm, confirm]), [True, "denied"])
        self.assertEqual(session.events.filter(action="signed").count(), 1)
        self.assertEqual(MedicalPatientSigningInvite.objects.get().code_hash, "")
