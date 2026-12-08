from io import BytesIO
from shutil import which
import subprocess
from unittest import skipUnless
from unittest.mock import patch
from zipfile import ZipFile

from django.test import SimpleTestCase, override_settings
from PIL import Image

from apps.ai_core.speech import validate_audio
from apps.integrations.ycloud.media_extract import ExtractionError, extract
from apps.integrations.ycloud.media_payload import describe


class MediaExtractionTests(SimpleTestCase):
    def test_media_type_without_attachment_identity_does_not_create_a_descriptor(self):
        self.assertIsNone(describe({"type": "image"}))
        self.assertIsNone(describe({"type": "document", "document": {"caption": "Missing attachment"}}))

    @skipUnless(which("ffmpeg"), "FFmpeg must be installed to decode WhatsApp Opus")
    def test_real_whatsapp_opus_normalizes_to_speech_input(self):
        opus = subprocess.run(["ffmpeg", "-hide_banner", "-loglevel", "error", "-f", "lavfi", "-i", "sine=frequency=440:duration=1",
                               "-c:a", "libopus", "-f", "ogg", "pipe:1"], capture_output=True, check=True, timeout=12).stdout

        def transcribe(content):
            self.assertAlmostEqual(validate_audio(content), 1, places=1)
            return {"text": "Сәлеметсіз бе, 19:00-де қабылдауға жазылыңыз."}

        with patch("apps.integrations.ycloud.media_extract.transcribe_audio", side_effect=transcribe):
            self.assertIn("19:00", extract("audio", "audio/ogg", "voice.ogg", opus))

    def test_word_reads_document_text_with_budget_and_never_executes_content(self):
        source = BytesIO()
        with ZipFile(source, "w") as archive:
            archive.writestr("word/document.xml", """<w:document xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main">
                <w:body><w:p><w:r><w:t>Test invoice 19500 ₸</w:t></w:r></w:p></w:body></w:document>""")
        self.assertEqual(extract("document", "application/octet-stream", "bill.docx", source.getvalue()), "Test invoice 19500 ₸")
        with self.assertRaisesRegex(ExtractionError, "unsupported"):
            extract("document", "application/octet-stream", "payload.exe", b"Unknown contents")

    @override_settings(YCLOUD_MEDIA_VISION_MODEL="")
    def test_image_uses_local_ocr_when_cloud_model_is_not_approved(self):
        original = BytesIO()
        Image.new("RGB", (100, 60), "white").save(original, format="JPEG")
        with patch("apps.integrations.ycloud.media_extract._run", return_value="Сома 800 ₸".encode()) as run, patch(
            "apps.integrations.ycloud.media_extract.describe_image"
        ) as vision:
            self.assertEqual(extract("image", "image/jpeg", "receipt.jpg", original.getvalue()), "Сома 800 ₸")
        vision.assert_not_called()
        args, normalized = run.call_args.args
        self.assertEqual(args, ["tesseract", "stdin", "stdout", "-l", "rus+kaz+eng"])
        self.assertTrue(normalized.startswith(b"\x89PNG"))

    @override_settings(YCLOUD_MEDIA_VISION_MODEL="approved/test")
    def test_opt_in_vision_uses_normalized_private_image_without_links_or_tools(self):
        original = BytesIO()
        Image.new("RGB", (100, 60), "white").save(original, format="WEBP")
        from apps.ai_core.providers.base import AIProviderResponse
        with patch("apps.ai_core.providers.openrouter.OpenRouterProvider.generate_text", return_value=AIProviderResponse(
            output_text="Photo of a check. Printed total 800 KZT.", provider="openrouter", model="approved/test", tokens_used=23,
        )) as provider:
            self.assertIn("800 KZT", extract("image", "image/webp", "receipt.webp", original.getvalue()))
        prompt = provider.call_args.args[0]
        self.assertEqual(prompt.provider_options, {"zdr": True, "data_collection": "deny"})
        self.assertTrue(prompt.messages[1]["content"][0]["image_url"]["url"].startswith("data:image/png;base64,"))
        self.assertIn("Do not infer payment success", prompt.messages[0]["content"])
