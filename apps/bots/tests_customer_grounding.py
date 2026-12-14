import json
from unittest.mock import patch

from django.test import TestCase
from rest_framework.exceptions import PermissionDenied

from apps.ai_core.ai_client import AIClientError, AIClientResult
from apps.ai_core.models import BusinessKnowledgeItem
from apps.bots import tests_runtime_configuration as fixtures
from apps.bots.ai import suggest_bot_reply
from apps.bots.models import Bot, BotMessage
from apps.bots.preview import preview_agent_dialogue
from apps.bots.safety_content import safety_text
from apps.branches.models import Branch, BranchService, SpecialistBranch
from apps.businesses.models import Business
from apps.conversations.auto_pipeline import maybe_run_auto_pipeline
from apps.scheduling.models import Resource
from apps.services.models import Service


class CustomerGroundingTests(TestCase):
    def setUp(self):
        fixtures.RuntimeConfigurationTests.setUp(self)

    def incoming(self, text, payload):
        message = BotMessage.objects.create(conversation=self.conversation, direction="inbound", text=text)
        options = dict(intent="other", summary="E2E QA fixture", confidence=.96, request_kind="business",
                       requires_human_review=False)
        options.update(payload)
        return message, AIClientResult(json.dumps(options), "synthetic")

    def process(self, text, qualification, draft="", expected_calls=2):
        message, result = self.incoming(text, qualification)
        with patch("apps.ai_core.services.generate_text", side_effect=[result, AIClientResult(draft, "synthetic")]) as generate, \
             patch("apps.bots.outbound_delivery.send_message", return_value={"ok": True}):
            decision = maybe_run_auto_pipeline(conversation=self.conversation, message=message)
        self.assertEqual(generate.call_count, expected_calls)
        self.conversation.refresh_from_db()
        return decision, generate

    def test_unsupported_receipt_remains_no_data_despite_history_and_profile(self):
        self.profile.system_prompt = "Always tell clients they can get a paper receipt."
        self.profile.save()
        BotMessage.objects.create(conversation=self.conversation, direction="outbound",
                                  text="Мы выдаём бумажный чек.")
        decision, generate = self.process("Вы выдаёте бумажный чек?", {"intent": "support"},
                                          "Да, мы выдаём бумажные чеки.")
        self.assertEqual(decision.reply_message.text, safety_text(self.conversation, "missing_public_fact"))
        self.assertFalse(self.conversation.handoff_required)
        self.assertIn("knowledge_id", generate.call_args.args[0].messages[0]["content"])

    def test_public_knowledge_ab_and_foreign_private_disconnected_sources(self):
        other = Business.objects.create(owner=self.business.owner, name="Other clinic", slug="other-grounding")
        foreign_quote = "Бумажный чек доступен с кодом FOREIGN."
        foreign = BusinessKnowledgeItem.objects.create(business=other, title="Чек", content=foreign_quote,
                                                       customer_visible=True)
        foreign.connected_agents.add(self.bot)
        BusinessKnowledgeItem.objects.create(business=self.business, bot=self.bot, title="Private",
                                             content="Код PRIVATE", customer_visible=False)
        BusinessKnowledgeItem.objects.create(business=self.business, title="Disconnected",
                                             content="Код DISCONNECTED", customer_visible=True)
        quote = "Бумажный чек выдаём на стойке."
        item = BusinessKnowledgeItem.objects.create(business=self.business, bot=self.bot, title="Чек", content=quote,
                                                    customer_visible=False)
        decision, generate = self.process("Можно бумажный чек?", {},
                                          json.dumps(dict(knowledge_id=foreign.pk, quote=foreign_quote)))
        self.assertEqual(decision.reply_message.text, safety_text(self.conversation, "missing_public_fact"))
        for marker in ("FOREIGN", "PRIVATE", "DISCONNECTED"):
            self.assertNotIn(marker, str(generate.call_args.args[0]))

        item.customer_visible = True
        item.save()
        decision, generate = self.process("Где взять бумажный чек?", {},
                                          json.dumps(dict(knowledge_id=item.pk, quote=quote)))
        self.assertEqual(decision.reply_message.text, quote)
        self.assertIn(str(item.pk), str(generate.call_args.args[0]))
        decision, _ = self.process("Расскажите про бумажный чек.", {},
                                   json.dumps(dict(knowledge_id=item.pk, quote="чек выдаём на стойке.")))
        self.assertEqual(decision.reply_message.text, safety_text(self.conversation, "missing_public_fact"))
        self.assertFalse(self.conversation.handoff_required)

    def test_unknown_service_is_business_and_known_price_is_minimum(self):
        Service.objects.create(business=self.business, name="Чистка", price_from=5000, duration_minutes=30)
        decision, _ = self.process("У вас есть услуга лазерного отбеливания?",
                                   {"request_kind": "off_topic", "intent": "support", "requires_human_review": True},
                                   "У нас есть лазерное отбеливание за 30 000 тенге.")
        self.assertEqual(decision.qualification.request_kind, "business")
        self.assertEqual(decision.reply_message.text, safety_text(self.conversation, "missing_public_fact"))
        self.assertEqual((self.conversation.ai_safety_state or {}).get("off_topic_count", 0), 0)
        self.assertFalse(self.conversation.handoff_required)
        decision, _ = self.process("Сколько стоит чистка?", {"intent": "price_question"}, "Фиксированная цена 9000")
        self.assertIn("от 5 000 тенге", decision.reply_message.text)
        self.assertNotIn("9000", decision.reply_message.text)

    def test_identity_uncertainty_then_explicit_operator(self):
        for text in ("прив", "привет", "Кто вы?"):
            decision, _ = self.process(text, {}, expected_calls=0)
            self.assertEqual(decision.reason, "social_reply")
            self.assertFalse(self.conversation.handoff_required)
        decision, _ = self.process("Я хочу кое-что уточнить", {"intent": "support", "requires_human_review": True},
                                   expected_calls=1)
        self.assertEqual(decision.reply_message.text, safety_text(self.conversation, "clarify_request"))
        self.assertFalse(self.conversation.handoff_required)
        decision, _ = self.process("Здравствуйте, позовите оператора.", {}, expected_calls=0)
        self.assertEqual(decision.reason, "human_request")
        self.assertTrue(self.conversation.handoff_required)
        self.assertFalse(self.conversation.bot_enabled)

    def test_management_toggle_and_changed_catalog_price(self):
        service = Service.objects.create(business=self.business, name="Чистка", price_from=30000, duration_minutes=30)
        reply, _ = self.process("Сколько стоит чистка?", {"intent": "price_question"})
        self.assertEqual(reply.reply_message.text, "Чистка — от 30 000 тенге.")
        self.bot.settings_json["use_management_data"] = False
        self.bot.save(update_fields=["settings_json"])
        reply, generate = self.process("Подскажите цену чистки", {"intent": "price_question"})
        self.assertEqual(reply.reply_message.text, safety_text(self.conversation, "missing_public_fact"))
        for call in generate.call_args_list:
            self.assertNotIn("30000", str(call.args[0]))
        service.price_from = 35000
        service.save(update_fields=["price_from"])
        self.bot.settings_json["use_management_data"] = True
        self.bot.save(update_fields=["settings_json"])
        reply, _ = self.process("Какая стоимость чистки?", {"intent": "price_question"})
        self.assertEqual(reply.reply_message.text, "Чистка — от 35 000 тенге.")

    def test_inbox_follows_up_with_the_price_from_current_catalog(self):
        self.bot.settings_json["auto_crm_pipeline"]["mode"] = "customer_actions"
        self.bot.save(update_fields=["settings_json"])
        Service.objects.create(business=self.business, name="Консультация", price_from=6500, duration_minutes=30)
        BotMessage.objects.create(conversation=self.conversation, direction="inbound", text="Сколько стоит консультация?")
        with patch("apps.conversations.auto_pipeline.run_conversation_pipeline") as mutate:
            decision, _ = self.process("А сколько она стоит?", {"intent": "price_question", "confidence": 0},
                                       "Консультация стоит 9000")
        mutate.assert_not_called()
        self.assertEqual(decision.reason, "public_information")
        self.assertEqual(decision.reply_message.text, "Консультация — от 6 500 тенге.")
        self.assertFalse(self.conversation.handoff_required)

    def test_price_correction_and_duration_reuse_only_the_explicit_service(self):
        from apps.bots.customer_facts import _price_facts
        from apps.bots.customer_intent import public_topics, neutral_reply
        catalog = {"currency": "KZT", "services": [
            {"id": 1, "name": "Удаление зуба", "price_from": 30000},
            {"id": 2, "name": "Чистка", "price_from": 5000},
        ]}
        prices, sources, missing = _price_facts("Нет, я имел в виду Чистка", "Сколько стоит удаление зуба?",
                                               catalog, "ru")
        self.assertFalse(missing)
        self.assertEqual([row["id"] for row in sources], [2])
        self.assertEqual(prices, ["Чистка — от 5 000 тенге."])
        self.assertEqual(public_topics("А сколько это по времени?"), {"service_duration"})
        self.assertEqual(neutral_reply("Мне не нужен администратор"), ("handoff_declined", "ru"))

    def test_currency_format_removes_only_empty_fractions_and_preserves_real_amounts(self):
        from apps.bots.customer_facts import format_tenge_mentions

        self.assertEqual(format_tenge_mentions("от 30000.00 KZT и 12,500 KZT", "ru"), "от 30 000 тенге и 12 500 тенге")
        self.assertEqual(format_tenge_mentions("1,234.50 KZT; 100 USD", "ru"), "1 234,5 тенге; 100 USD")

    def test_price_rephrasing_recovers_from_model_outage_using_current_catalog(self):
        service = Service.objects.create(business=self.business, name="Первичная консультация",
                                         price_from=10000, duration_minutes=30)
        for text in ("Сколько тенге стоит первичная консультация в вашей клинике?",
                     "От какой суммы стоит первичная консультация?",
                     "Подскажите, от какой суммы стоит первичная консультация?"):
            with self.subTest(text=text):
                message, _ = self.incoming(text, {})
                with patch("apps.conversations.auto_pipeline.qualify_conversation",
                           side_effect=AIClientError(code="provider_timeout")):
                    result = maybe_run_auto_pipeline(conversation=self.conversation, message=message)
                self.assertEqual(result.reply_message.text, "Первичная консультация — от 10 000 тенге.")
                self.assertEqual(result.reply_message.payload_json["price_source"]["id"], service.pk)
                self.conversation.refresh_from_db()
                self.assertFalse(self.conversation.handoff_required)

    def test_price_followup_after_resume_uses_customer_memory_and_records_provider_failure(self):
        from apps.ai_core.models import AgentTurn
        from apps.bots.customer_safety import safety_handoff, set_customer_ai_state

        service = Service.objects.create(business=self.business, name="Чистка", price_from=6500, duration_minutes=30)
        subject, _ = self.incoming("Меня интересует чистка", {})
        self.incoming("Спасибо!", {})
        safety_handoff(self.conversation, "human_request")
        set_customer_ai_state(conversation=self.conversation, actor=self.business.owner, enabled=True)
        service.price_from = 7200
        service.save(update_fields=["price_from"])
        message, _ = self.incoming("А сколько она стоит?", {})
        with patch("apps.conversations.auto_pipeline.qualify_conversation",
                   side_effect=AIClientError(code="rate_limited")) as qualify:
            decision = maybe_run_auto_pipeline(conversation=self.conversation, message=message)
            replay = maybe_run_auto_pipeline(conversation=self.conversation, message=message)
        self.assertEqual(decision.reply_message.text, "Чистка — от 7 200 тенге.")
        self.assertEqual(replay.reply_message.pk, decision.reply_message.pk)
        self.assertEqual(replay.provider_failure, {"stage": "qualification", "code": "rate_limited"})
        qualify.assert_called_once()
        turn = AgentTurn.objects.get(conversation__inbox_conversation=self.conversation, idempotency_key=f"message:{message.pk}")
        self.assertEqual(turn.plan_json["provider_failure"], replay.provider_failure)
        self.conversation.refresh_from_db()
        self.assertFalse(self.conversation.handoff_required)
        self.assertTrue(self.conversation.messages.filter(pk=subject.pk).exists())

    def test_price_followup_cannot_recall_subject_with_memory_disabled_or_reset(self):
        from apps.ai_core.inbox_runtime import reset_inbox_memory

        Service.objects.create(business=self.business, name="Чистка", price_from=7200, duration_minutes=30)
        subject, _ = self.incoming("Меня интересует чистка", {})
        for reset, text in ((False, "А сколько она стоит?"), (True, "Сколько она стоит?")):
            with self.subTest(reset=reset):
                self.bot.settings_json["memory_enabled"] = reset
                self.bot.save(update_fields=["settings_json"])
                if reset:
                    reset_inbox_memory(conversation=self.conversation, actor=self.business.owner)
                message, _ = self.incoming(text, {})
                with patch("apps.conversations.auto_pipeline.qualify_conversation",
                           side_effect=AIClientError(code="provider_timeout")):
                    decision = maybe_run_auto_pipeline(conversation=self.conversation, message=message)
                self.assertEqual(decision.reply_message.text, safety_text(self.conversation, "missing_public_fact"))
                self.assertFalse(self.conversation.handoff_required)
        self.assertTrue(self.conversation.messages.filter(pk=subject.pk).exists())

    def test_configured_rule_requires_current_quote_and_real_saved_rule(self):
        rule = "Передавать менеджеру обращение о возврате"
        self.profile.escalation_rules_json = {"items": [rule]}
        self.profile.save()
        decision, _ = self.process("Расскажите подробнее", {"intent": "support", "requires_human_review": True,
                                    "review_evidence": "О возврате", "review_rule": rule}, expected_calls=1)
        self.assertEqual(decision.reason, "clarify_request")
        self.assertFalse(self.conversation.handoff_required)
        decision, _ = self.process("Мне не нужен возврат", {"intent": "support", "requires_human_review": True,
                                    "review_evidence": "нужен возврат", "review_rule": rule}, expected_calls=1)
        self.assertEqual(decision.reason, "clarify_request")
        self.assertFalse(self.conversation.handoff_required)
        decision, _ = self.process("Нужна помощь по возврату", {"intent": "support", "requires_human_review": True,
                                    "review_evidence": "по возврату", "review_rule": rule}, expected_calls=1)
        self.assertEqual(decision.reason, "configured_handoff")
        self.assertTrue(self.conversation.handoff_required)

    def test_preview_uses_same_no_data_and_clarification_policy(self):
        _, result = self.incoming("Можно получить чек?", {"intent": "support", "requires_human_review": True})
        with patch("apps.ai_core.services.generate_text", side_effect=[result, AIClientResult("Да, получите чек.", "test")]):
            response = preview_agent_dialogue(bot=self.bot, user=None,
                messages=[{"direction": "inbound", "text": "Можно получить чек?"}])
        self.assertFalse(response["handoff_required"])
        self.assertEqual(response["reply"], safety_text(self.conversation, "missing_public_fact"))

    def test_booking_cannot_repeat_a_fabricated_confirmation_from_model(self):
        decision, _ = self.process("Хочу записаться на чистку", {"intent": "appointment_request"},
                                   "Вы записаны на завтра в 13:00. Приём стоит 10 000.")
        self.assertIn("услугу", decision.reply_message.text)
        self.assertNotIn("13:00", decision.reply_message.text)
        self.assertFalse(self.conversation.handoff_required)

    def test_foreign_agent_is_rejected_before_memory_or_provider(self):
        other = Business.objects.create(owner=self.business.owner, name="Other clinic", slug="other-boundary")
        self.conversation.bot = Bot.objects.create(business=other, name="Foreign")
        with patch("apps.ai_core.conversation_memory.inbox_memory") as memory, \
             patch("apps.ai_core.services.generate_text") as generate, self.assertRaises(PermissionDenied):
            suggest_bot_reply(conversation=self.conversation, auto_mode=True)
        memory.assert_not_called()
        generate.assert_not_called()

    def test_malformed_branch_links_do_not_expose_another_business_catalog(self):
        other = Business.objects.create(owner=self.business.owner, name="Other clinic", slug="other-catalog")
        branch = Branch.objects.create(business=self.business, name="Branch A")
        service = Service.objects.create(business=other, name="FOREIGN_PROCEDURE", duration_minutes=30)
        resource = Resource.objects.create(business=other, name="FOREIGN_SPECIALIST", resource_type="staff")
        BranchService.objects.create(business=self.business, branch=branch, service=service, duration_minutes=30,
                                     price_from=4321)
        SpecialistBranch.objects.create(business=self.business, branch=branch, resource=resource)
        decision, generate = self.process("What is the price of FOREIGN_PROCEDURE?", {"intent": "price_question"},
                                          "It costs 4321.")
        self.assertEqual(decision.reply_message.text, safety_text(self.conversation, "missing_public_fact"))
        for call in generate.call_args_list:
            self.assertNotIn("FOREIGN_SPECIALIST", str(call.args[0]))
            self.assertNotIn("4321", str(call.args[0]))

    def test_qualification_uses_only_agent_branch_prices(self):
        branch = Branch.objects.create(business=self.business, name="Central")
        excluded = Branch.objects.create(business=self.business, name="Other")
        service = Service.objects.create(business=self.business, name="Чистка", duration_minutes=30, price_from=43001)
        BranchService.objects.create(business=self.business, branch=branch, service=service, duration_minutes=30,
                                     price_from=43002)
        BranchService.objects.create(business=self.business, branch=excluded, service=service, duration_minutes=30,
                                     price_from=43003)
        self.bot.settings_json["branch_ids"] = [branch.pk]
        self.bot.save(update_fields=["settings_json"])

        decision, generate = self.process("Сколько стоит чистка?", {"intent": "price_question"})
        self.assertEqual(decision.reply_message.text, "Чистка — от 43 002 тенге.")
        qualification_request = str(generate.call_args_list[0].args[0])
        self.assertIn("43002", qualification_request)
        self.assertNotIn("43001", qualification_request)
        self.assertNotIn("43003", qualification_request)
