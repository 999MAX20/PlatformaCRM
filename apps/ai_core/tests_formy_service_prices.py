from decimal import Decimal
from unittest.mock import patch

from django.test import TestCase, override_settings

from apps.ai_core import tests as fixtures
from apps.ai_core.agent_runtime import bind_thread
from apps.ai_core.conversation_access import create_voice_conversation
from apps.ai_core.conversation_preparation import prepare_answer
from apps.ai_core.models import AgentTurn
from apps.services.models import Service


@override_settings(AI_ENABLED=True, VOICE_INPUT_ENABLED=True)
class FormyServicePriceTests(TestCase):
    def setUp(self):
        fixtures.AICoreFoundationTests.setUp(self)
        self.thread = create_voice_conversation(business=self.business, user=self.owner)
        self.extraction = Service.objects.create(business=self.business, name="Удаление зуба", price_from=Decimal("30000.00"))
        self.consultation = Service.objects.create(business=self.business, name="Первичная консультация", price_from=Decimal("10000.00"))
        Service.objects.create(business=self.other_business, name="Удаление зуба", price_from=Decimal("1.00"))
        Service.objects.create(business=self.business, name="Удаление зуба", price_from=Decimal("2.00"), is_archived=True)

    def answer(self, question, memory=None, language="ru"):
        with bind_thread(self.thread):
            turn = AgentTurn(conversation=self.thread, message=question)
            return prepare_answer(turn, {"intent": "answer"}, memory or {}, language)

    def test_prices_for_the_reported_questions_use_the_active_business_catalog(self):
        with patch("apps.ai_core.conversation_preparation.run_ai_request") as model:
            result = self.answer("Formy, а сколько стоит удаление зуба у нас в клинике")
            self.assertEqual(result["response"], "Удаление зуба — от 30 000 тенге.")
            self.assertEqual(result["sources"][0]["id"], f"SERVICE-{self.extraction.pk}")
            self.assertEqual(result["sources"][0]["label"], "Удаление зуба")
            result = self.answer("а сколько стоит первичная консультация")
            self.assertEqual(result["response"], "Первичная консультация — от 10 000 тенге.")
            model.assert_not_called()

    def test_price_followup_and_fractional_amount_use_the_saved_service(self):
        self.extraction.price_from = Decimal("30000.50")
        self.extraction.save(update_fields=["price_from"])
        result = self.answer("А сколько она стоит?", {"messages": [{"text": "Расскажи про удаление зуба"}]})
        self.assertEqual(result["response"], "Удаление зуба — от 30 000,5 тенге.")

    def test_other_service_questions_supply_formatted_prices_to_the_model(self):
        from types import SimpleNamespace

        with patch("apps.ai_core.conversation_preparation.run_ai_request", return_value=(
                SimpleNamespace(sources=[], output_text="Ответ", provider_state="live"), SimpleNamespace(pk=1))) as model:
            self.answer("Назови цены на все услуги")
        data = model.call_args.kwargs["input_json"]["crm_context"]
        self.assertEqual(data["business"]["currency"], "KZT")
        self.assertEqual({item["price_display"] for item in data["services"]}, {"от 10 000 тенге", "от 30 000 тенге"})
        self.assertIn("reproduce the supplied price_display exactly", model.call_args.kwargs["response_contract"])
