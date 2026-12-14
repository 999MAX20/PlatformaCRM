import io,json
from unittest.mock import patch
from django.test import TestCase,override_settings
from django.core.files.uploadedfile import SimpleUploadedFile
from django.utils import timezone
from rest_framework.test import APIClient
from rest_framework.exceptions import PermissionDenied,ValidationError
from apps.medical.employee_test_data import import_employee_fixtures
from apps.ai_core.tests_speech import audio_bytes
from apps.ai_core.providers import elevenlabs_speech
from apps.ai_core.providers.base import AIProviderError
from .tests_assistance import MedicalAssistanceTests
from .tests_patient_services import key
from .speech_assistance import suggest_dictation,transcribe_medical_audio
from .assistance import accept_format,MedicalAssistanceUnavailable
from .models import DentalToothHistory


@override_settings(MEDICAL_DATA_KEYS={"test":key(7)},MEDICAL_DATA_ACTIVE_KEY_ID="test",MEDICAL_IDENTITY_INDEX_KEY=key(8))
class MedicalDictationTests(TestCase):
    setUpTestData=classmethod(MedicalAssistanceTests.setUpTestData.__func__)
    def setUp(self):
        MedicalAssistanceTests.setUp(self)
        self.speech_policy=self.policy|{"provider":"elevenlabs","model":elevenlabs_speech.DIAGNOSTIC_MODEL_ID,"endpoint":elevenlabs_speech.TRANSCRIPTION_URL}
        settings=override_settings(MEDICAL_SPEECH_POLICY=self.speech_policy);settings.enable();self.addCleanup(settings.disable)
        self.args.pop("text");self.args.update(text="",audio=audio_bytes(),language="kk")

    def test_audio_preview_accept_is_not_a_crm_command_or_saved_document(self):
        transcript="16 тіс ауырмайды. Бір бүтін бес миллиграмм."
        with patch("apps.medical.speech_assistance.transcribe_medical_audio",return_value=transcript) as provider:
            result=suggest_dictation(**self.args)
        self.assertEqual(provider.call_args.args,(self.args["audio"],"kk"))
        accepted=accept_format(**{k:v for k,v in self.args.items() if k not in ("audio","language")},suggestion=result["text"],receipt=result["receipt"])
        self.assertEqual(accepted["text"],transcript)
        self.encounter_record.refresh_from_db();self.assertEqual(self.encounter_record.revision,1)

    def test_policy_invalid_audio_and_late_revocation(self):
        with patch("apps.medical.speech_assistance.transcribe_medical_audio") as provider:
            with override_settings(MEDICAL_SPEECH_POLICY={}):
                with self.assertRaises(MedicalAssistanceUnavailable):suggest_dictation(**self.args)
            for audio in (b"",b"not-wave",b"x"*2_000_001):
                with self.assertRaises(ValidationError):suggest_dictation(**(self.args|{"audio":audio}))
            provider.assert_not_called()
        def revoke(*args):
            self.assignment.revoked_at=timezone.now();self.assignment.save(update_fields=["revoked_at"])
            import_employee_fixtures()
            return "Synthetic transcript"
        with patch("apps.medical.speech_assistance.transcribe_medical_audio",side_effect=revoke):
            with self.assertRaises(PermissionDenied):suggest_dictation(**self.args)

    def test_adapter_preserves_raw_number_words_and_sanitizes_failure(self):
        transcript="плюс семь семь ноль. Зуб шестнадцать не болит"
        with patch.object(elevenlabs_speech,"build_request",return_value="synthetic") as build,patch.object(elevenlabs_speech,"open_request",return_value=io.BytesIO(json.dumps({"text":transcript}).encode())):
            self.assertEqual(transcribe_medical_audio(audio_bytes(),"ru"),transcript)
            self.assertEqual(build.call_args.kwargs,{"keyterms":(),"numbers_format":"words"})
        with patch.object(elevenlabs_speech,"build_request",side_effect=AIProviderError("private provider body")):
            with self.assertRaises(MedicalAssistanceUnavailable) as error:transcribe_medical_audio(audio_bytes(),"ru")
            self.assertNotIn("private",str(error.exception))

    @override_settings(ELEVENLABS_SCRIBE_ENABLED=True, ELEVENLABS_API_KEY="local-test",
                       ELEVENLABS_SCRIBE_PRIVACY_CONFIRMED=True)
    def test_odontogram_uses_digit_format_on_the_zero_retention_endpoint(self):
        transcript = "Зуб 16, весь зуб. Наблюдение: боли нет."
        for field, number_format, extra in (("tooth_observation", "digits", {"tooth": 16}), ("complaints", "words", {})):
            with self.subTest(field=field), patch.object(
                elevenlabs_speech, "open_request", return_value=io.BytesIO(json.dumps({"text": transcript}).encode())
            ) as send:
                result = suggest_dictation(**(self.args | {"field": field, "language": "ru"} | extra))
                call = send.call_args.args[0]
                self.assertEqual(call.full_url, "https://api.elevenlabs.io/v1/speech-to-text?enable_logging=false")
                self.assertIn(f'name="numbers_format"\r\n\r\n{number_format}\r\n'.encode(), call.data)
                self.assertNotIn(b'name="keyterms"', call.data)
                self.assertEqual(result["text"], transcript)

    @override_settings(MEDICAL_SPEECH_POLICY={})
    def test_odontogram_http_without_medical_policy_does_not_call_provider(self):
        api = APIClient()
        api.force_authenticate(self.doctor)
        data = {key: value for key, value in self.args.items() if key not in ("actor", "audio")}
        with patch.object(elevenlabs_speech, "open_request") as send:
            response = api.post("/api/medical/assistance/dictation/", data | {
                "field": "tooth_observation", "tooth": 16,
                "audio": SimpleUploadedFile("synthetic.wav", self.args["audio"], content_type="audio/wav"),
            }, format="multipart")
        self.assertEqual(response.status_code, 503, response.data)
        self.assertEqual(response["Cache-Control"], "no-store, private")
        self.assertNotIn("receipt", response.data)
        send.assert_not_called()
        self.assertFalse(DentalToothHistory.objects.filter(encounter=self.encounter_record).exists())

    def test_http_memory_upload_and_private_response(self):
        api=APIClient();api.force_authenticate(self.doctor)
        data={k:v for k,v in self.args.items() if k not in ("actor","audio")}
        with patch("apps.medical.speech_assistance.transcribe_medical_audio",return_value="Synthetic transcript"),patch("django.core.files.uploadhandler.TemporaryFileUploadHandler.new_file",side_effect=AssertionError("No audio files on disk")):
            response=api.post("/api/medical/assistance/dictation/",data|{"audio":SimpleUploadedFile("synthetic.wav",audio_bytes(),content_type="audio/wav")},format="multipart")
        self.assertEqual(response.status_code,200,response.data)
        self.assertEqual(response["Cache-Control"],"no-store, private")
        self.assertEqual(api.post("/api/medical/assistance/dictation/",data|{"audio":SimpleUploadedFile("large.wav",b"x"*2_100_001)},format="multipart").status_code,400)

    def test_current_role_branch_and_foreign_patient_gate_audio_before_provider(self):
        from rest_framework.exceptions import NotFound
        from apps.businesses.models import Business
        from apps.clients.models import Client
        from .models import PatientProfile
        foreign=Business.objects.create(owner=self.owner,name="Foreign audio",slug="foreign-audio-test")
        patient=PatientProfile.objects.create(business=foreign,client=Client.objects.create(business=foreign,full_name="Synthetic foreign"),created_by=self.owner)
        with patch("apps.medical.speech_assistance.transcribe_medical_audio") as provider:
            for changes in ({"actor":self.owner},{"business_id":foreign.pk},{"patient_id":patient.pk}):
                with self.assertRaises((PermissionDenied,NotFound)):suggest_dictation(**(self.args|changes))
            self.assignment.branches.clear()
            import_employee_fixtures()
            with self.assertRaises(PermissionDenied):suggest_dictation(**self.args)
            provider.assert_not_called()

    def test_odontogram_receipt_is_bound_to_selected_tooth_and_never_saves(self):
        api=APIClient();api.force_authenticate(self.doctor)
        args=self.args|{"field":"tooth_observation","tooth":55}
        data={key:value for key,value in args.items() if key not in ("actor","audio")}
        transcript="Тіс 55, окклюзиялық бет. Бақылау: ауырсыну жоқ."
        with patch("apps.medical.speech_assistance.transcribe_medical_audio",return_value=transcript) as provider:
            for invalid in ({"tooth":59},{"tooth":None},{"field":"complaints"},{"text":"Existing note"}):
                with self.assertRaises(ValidationError):
                    suggest_dictation(**(args|invalid))
            with self.assertRaises(PermissionDenied):
                suggest_dictation(**(args|{"actor":self.owner}))
            provider.assert_not_called()
            response=api.post("/api/medical/assistance/dictation/",data|{"audio":SimpleUploadedFile(
                "synthetic.wav",audio_bytes(),content_type="audio/wav")},format="multipart")
        self.assertEqual(response.status_code,200,response.data)
        self.assertEqual(response["Cache-Control"],"no-store, private")
        self.assertEqual(response.data["text"],transcript)
        accept={key:value for key,value in data.items() if key!="language"}|{"receipt":response.data["receipt"],"suggestion":transcript}
        self.assertEqual(api.post("/api/medical/assistance/accept/",accept|{"tooth":15},format="json").status_code,409)
        self.assertEqual(api.post("/api/medical/assistance/accept/",accept|{"suggestion":"Changed"},format="json").status_code,409)
        self.assertEqual(api.post("/api/medical/assistance/accept/",accept,format="json").status_code,200)
        self.assignment.revoked_at=timezone.now();self.assignment.save(update_fields=["revoked_at"])
        import_employee_fixtures()
        self.assertEqual(api.post("/api/medical/assistance/accept/",accept,format="json").status_code,403)
        self.assertFalse(DentalToothHistory.objects.filter(encounter=self.encounter_record).exists())
        self.encounter_record.refresh_from_db()
        self.assertEqual(self.encounter_record.revision,1)

    @override_settings(MEDICAL_SPEECHKIT_API_KEY="synthetic-clinical",
                       SPEECHKIT_API_KEY="synthetic-crm", SPEECHKIT_PRIVACY_CONFIRMED=True,
                       CACHES={"default": {"BACKEND": "django.core.cache.backends.locmem.LocMemCache",
                                           "LOCATION": "clinical-speechkit-test"}})
    def test_clinical_speechkit_stream_uses_approved_region_credentials_and_final_fdi(self):
        from yandex.cloud.ai.stt.v3 import stt_pb2 as stt
        from apps.ai_core.providers import speechkit

        policy = self.speech_policy | {
            "provider": "speechkit", "model": speechkit.DIAGNOSTIC_MODEL_ID,
            "endpoint": speechkit.ENDPOINT, "processing_location": "KZ",
        }
        api = APIClient()
        data = {key: value for key, value in self.args.items() if key not in ("actor", "audio")}
        data.update(field="tooth_observation", tooth=55, language="kk")

        def upload():
            return api.post("/api/medical/assistance/dictation/", data | {
                "audio": SimpleUploadedFile("synthetic.wav", self.args["audio"], content_type="audio/wav"),
            }, format="multipart")

        def final(index, text):
            return stt.StreamingResponse(audio_cursors=stt.AudioCursors(final_index=index),
                final=stt.AlternativeUpdate(alternatives=[stt.Alternative(text=text)]))

        transcript = "55 тіс, окклюзиялық бет. Бақылау ауырсыну жоқ."
        refinement = stt.StreamingResponse(final_refinement=stt.FinalRefinement(
            final_index=4, normalized_text=stt.AlternativeUpdate(alternatives=[
                stt.Alternative(text="55 тіс, окклюзиялық бет."),
            ]),
        ))
        with patch.object(speechkit.grpc, "secure_channel") as channel, patch.object(
            speechkit.stt_service_pb2_grpc, "RecognizerStub"
        ) as stub, patch.object(elevenlabs_speech, "open_request") as eleven:
            api.force_authenticate(self.doctor)
            for unsafe_policy in (policy | {"business_ids": [999999]}, policy | {"processing_location": "RU"},
                                  policy | {"endpoint": "stt.api.cloud.yandex.net:443"}, policy | {"training": True},
                                  policy | {"retention_seconds": 1}):
                with override_settings(MEDICAL_SPEECH_POLICY=unsafe_policy):
                    self.assertEqual(upload().status_code, 503)
            with override_settings(MEDICAL_SPEECH_POLICY=policy, MEDICAL_SPEECHKIT_API_KEY=""):
                self.assertEqual(upload().status_code, 503)
            with override_settings(MEDICAL_SPEECH_POLICY=policy):
                api.force_authenticate(self.owner)
                self.assertEqual(upload().status_code, 403)
                channel.assert_not_called()
                api.force_authenticate(self.doctor)
                rpc = stub.return_value.RecognizeStreaming
                rpc.return_value = [
                    final(4, "Елу бес тіс, окклюзиялық бет."), final(5, "Бақылау ауырсыну жоқ."),
                    refinement,
                ]
                response = upload()
                self.assertEqual(response.status_code, 200, response.data)
                self.assertEqual(response.data["text"], transcript)
                self.assertEqual(response["Cache-Control"], "no-store, private")
                rpc.assert_called_once()
                self.assertEqual(channel.call_args.args[0], "stt.api.ml.yandexcloud.kz:443")
                self.assertEqual(channel.call_args.kwargs["options"], (("grpc.enable_retries", 0),))
                metadata = dict(rpc.call_args.kwargs["metadata"])
                self.assertEqual(metadata["x-data-logging-enabled"], "false")
                self.assertEqual(metadata["authorization"], "Api-Key synthetic-clinical")
                options = next(rpc.call_args.args[0]).session_options.recognition_model
                self.assertEqual(list(options.language_restriction.language_code), ["kk-KZ"])
                self.assertEqual(options.text_normalization.text_normalization,
                                 stt.TextNormalizationOptions.TEXT_NORMALIZATION_ENABLED)
                self.assertEqual(options.text_normalization.phone_formatting_mode,
                                 stt.TextNormalizationOptions.PHONE_FORMATTING_MODE_DISABLED)
                accept = {key: value for key, value in data.items() if key != "language"} | {
                    "receipt": response.data["receipt"], "suggestion": transcript,
                }
                self.assertEqual(api.post("/api/medical/assistance/accept/", accept, format="json").status_code, 200)
                with override_settings(MEDICAL_SPEECH_POLICY=self.speech_policy):
                    self.assertEqual(api.post("/api/medical/assistance/accept/", accept, format="json").status_code, 409)
                import grpc
                failure = grpc.RpcError()
                failure.code = lambda: grpc.StatusCode.PERMISSION_DENIED
                rpc.side_effect = failure
                self.assertEqual(upload().status_code, 503)
                self.assertEqual(rpc.call_count, 2)
                rpc.side_effect = None
                raw_note = "Учебная запись, боли нет."
                rpc.return_value = [final(6, raw_note)]
                data.pop("tooth")
                data.update(field="complaints", text="Заметка врача")
                note = upload()
                self.assertEqual(note.status_code, 200, note.data)
                self.assertEqual(note.data["text"], f"Заметка врача\n{raw_note}")
                options = next(rpc.call_args.args[0]).session_options.recognition_model
                self.assertEqual(options.text_normalization.text_normalization,
                                 stt.TextNormalizationOptions.TEXT_NORMALIZATION_DISABLED)
            eleven.assert_not_called()
        self.assertFalse(DentalToothHistory.objects.filter(encounter=self.encounter_record).exists())
        self.encounter_record.refresh_from_db()
        self.assertEqual(self.encounter_record.revision, 1)
