"""The same WhatsApp booking dialogue in preview and Inbox, with no network."""
import json
from datetime import date, time, timedelta
from unittest.mock import patch

from django.test import SimpleTestCase, TestCase, override_settings
from rest_framework.test import APIClient

from apps.ai_core.ai_client import AIClientResult
from apps.ai_core.models import AICommunicationPolicy
from apps.bots import tests_booking_contact as fixtures
from apps.bots.models import BotMessage
from apps.bots.runtime_configuration import agent_runtime_fingerprint
from apps.bots.scheduling_context import booking_search_window
from apps.clients.models import Client
from apps.conversations.auto_pipeline import maybe_run_auto_pipeline
from apps.conversations.booking import _select_offered_slot, store_offered_slots
from apps.scheduling.models import Appointment, Resource, WorkingHours


def classified(intent, **extra):
    return AIClientResult(json.dumps(dict(request_kind="business", intent=intent, confidence=.97, summary="Booking",
        requires_human_review=False, should_create_task=False, should_create_client=False, **extra)),
        "synthetic", provider="openrouter", provider_state="live")


class TimePreferences(SimpleTestCase):
    def test_dotted_time_is_not_a_date_or_price(self):
        today = date(2026, 12, 14)
        for text in ("запиши меня на 13.00 завтра на удаление зуба", "А давайте лучше на 13:00 завтра"):
            self.assertEqual(booking_search_window([text], today=today, days=2),
                             ([today + timedelta(days=1)], None, time(13)))
        for text in ("15.12.2026", "2026.12.14", "30.000 тенге", "к 25.00", "на 12.90"):
            self.assertIsNone(booking_search_window([text], today=today, days=2)[2], text)


@override_settings(**fixtures.BookingContactTests._overridden_settings)
class DialogueTests(TestCase):
    handle = fixtures.BookingContactTests.handle

    def setUp(self):
        fixtures.BookingContactTests.setUp(self)
        self.bot.settings_json["booking_contact_fields"] = ["full_name"]
        self.bot.save()
        self.conversation.refresh_from_db()
        self.api = APIClient()
        self.api.force_authenticate(self.business.owner)
        self.url = f"/api/bots/{self.bot.pk}/preview/"
        self.slots = [{**self.slot, "start_at": self.start.replace(hour=h, minute=m).isoformat(),
                       "end_at": (self.start.replace(hour=h, minute=m) + timedelta(minutes=30)).isoformat()}
                      for h, m in ((15, 30), (16, 0), (16, 30))]
        store_offered_slots(conversation=self.conversation, scheduling_context={"next_available_slots": self.slots},
                            runtime_fingerprint=agent_runtime_fingerprint(self.conversation), offer_message_id=self.offer.pk)
        self.initial_clients = Client.objects.count()

    def no_writes(self):
        self.assertFalse(Appointment.objects.exists())
        self.assertEqual(self.initial_clients, Client.objects.count())

    def preview(self, text, token="", *, history=(), session=""):
        data = {"messages": [*history, {"direction": "inbound", "text": text}]}
        if token:
            data["booking_offer_token"] = token
        if session:
            data["session_token"] = session
        result = self.api.post(self.url, data, format="json")
        self.assertEqual(result.status_code, 200, result.data)
        return result.data

    def offer_token(self):
        from apps.bots.preview_booking import create_preview_offer
        from apps.conversations.auto_pipeline import resolve_auto_pipeline_config
        config = resolve_auto_pipeline_config(conversation=self.conversation)
        return create_preview_offer(self.conversation, self.business.owner, config, self.slots, "")["token"]

    def test_only_clear_choice_can_commit(self):
        for text in ("3", "вариант 3", "Отлично, нужен 3 вариант", "Давайте тогда третий",
                     "Мне подходит третий вариант!", "третий, пожалуйста", "Запишите меня на 3 вариант",
                     "I choose option 3", "3 нұсқа"):
            self.assertEqual(_select_offered_slot(conversation=self.conversation, text=text), self.slots[2], text)
        for text in ("не нужен 3 вариант", "Нужен 3 вариант?", "Мне 3 или 2", "3 октября", "в 3 часа",
                     "3.00", "почему третий", "А можно третий?", "третий не подходит", "№4", "да", "нет, 3",
                     "хочу 3 услуги", "а сколько стоит вариант 3?", "не записывайте 3", "3, но позже",
                     "Запишите меня на 3", "запишите на 3."):
            self.assertIsNone(_select_offered_slot(conversation=self.conversation, text=text), text)
        self.no_writes()

    def test_natural_selection_uses_real_slot_and_waits_for_name(self):
        with patch("apps.ai_core.services.generate_text") as model:
            preview = self.preview("Отлично, нужен 3 вариант", self.offer_token())
            inbox = self.handle("Давайте тогда третий")
        model.assert_not_called()
        self.assertEqual(preview["outcome"], "booking_intake", preview)
        self.assertEqual(inbox.status, "needs_intake")
        self.assertEqual(self.conversation.metadata_json["auto_booking"]["selected_slot"], self.slots[2])
        self.assertIn("16:30", preview["reply"])
        self.assertIn(self.resource.name, preview["reply"])
        self.assertNotIn("16:00", preview["reply"])
        self.assertIn("Фамилия", preview["reply"])
        self.no_writes()

    def start_intake(self):
        first = self.preview("1", self.offer_token())
        self.assertEqual(self.handle("1").status, "needs_intake")
        self.assertIn("15:30", self.sent_text)
        self.no_writes()
        return first["booking_intake_token"]

    def check_reselection(self, text, index, clock):
        with patch("apps.ai_core.services.generate_text") as model:
            token = self.start_intake()
            preview = self.preview(text, token)
            inbox = self.handle(text)
            self.no_writes()
            self.assertEqual(preview["outcome"], "booking_intake")
            self.assertEqual(inbox.status, "needs_intake")
            self.assertEqual(self.conversation.metadata_json["auto_booking"]["selected_slot"], self.slots[index])
            self.assertEqual(self.sent_text, preview["reply"])
            self.assertIn(clock, self.sent_text)
            self.assertNotIn("15:30", self.sent_text)
            self.assertIn("Фамилия", self.sent_text)
            self.assertIn(clock, self.preview("Омарова Алия", preview["booking_intake_token"])["reply"])
            self.no_writes()
            self.assertEqual(self.handle("Омарова Алия").status, "booked")
        model.assert_not_called()
        self.assertIn(clock, self.sent_text)
        visit = Appointment.objects.get()
        self.assertEqual(visit.start_at, self.start.replace(hour=16, minute=30 if index == 2 else 0))
        self.assertEqual(visit.resource, self.resource)
        self.assertEqual(visit.client.full_name, "Омарова Алия")
        self.assertEqual(Client.objects.count(), self.initial_clients + 1)

    def test_switch_to_third_instead_of_name(self):
        self.check_reselection("Третий Вариант", 2, "16:30")

    def test_lowercase_switch_instead_of_name(self):
        self.check_reselection("третий вариант", 2, "16:30")

    def test_switch_to_second_instead_of_name(self):
        self.check_reselection("Второй Вариант", 1, "16:00")

    def test_intake_replay_returns_same_visit_and_redacts_contact(self):
        token = self.start_intake()
        name = "Омарова Алия"
        self.assertEqual(self.preview(name, token)["outcome"], "booking_confirmed")
        self.no_writes()
        result = self.handle(name)
        self.assertEqual(result.status, "booked")
        self.assertIn("15:30", self.sent_text)
        self.assertNotIn(name, self.sent_text)
        self.assertTrue(self.inbound.payload_json["booking_contact_input"])
        with patch("apps.bots.inbox_service.send_outbound_message") as send:
            replay = maybe_run_auto_pipeline(conversation=self.conversation, message=self.inbound, channel=self.channel)
        send.assert_not_called()
        self.assertEqual(replay.booking.appointment, result.booking.appointment)
        visit = Appointment.objects.get()
        self.assertEqual(visit.resource, self.resource)
        self.assertEqual(visit.start_at, self.start.replace(hour=15, minute=30))
        self.assertEqual(visit.client.full_name, name)
        self.assertEqual(Client.objects.count(), self.initial_clients + 1)

    def test_busy_replacement_does_not_reuse_original_slot(self):
        token = self.start_intake()
        start = self.start.replace(hour=16, minute=30)
        Appointment.objects.create(business=self.business, client=self.client, service=self.service,
            resource=self.resource, branch=self.branch, start_at=start, end_at=start + timedelta(minutes=30))
        self.assertTrue(self.preview("Третий Вариант", token)["handoff_required"])
        self.assertEqual(self.handle("Третий Вариант").status, "needs_review")
        self.assertNotIn("selected_slot", self.conversation.metadata_json["auto_booking"])
        self.assertEqual(Appointment.objects.count(), 1)
        self.assertEqual(Client.objects.count(), self.initial_clients)

    def test_ambiguous_replacement_stops_before_booking(self):
        token = self.start_intake()
        text = "Второй Или Третий"
        preview = self.preview(text, token)
        self.assertEqual(self.handle(text).status, "intake_cancelled")
        self.assertEqual(preview["reply"].count("?"), 1)
        self.assertNotIn("booking_intake_token", preview)
        self.assertNotIn("selected_slot", self.conversation.metadata_json["auto_booking"])
        self.no_writes()

    def test_staff_and_branch_names_do_not_create_clients(self):
        self.resource.name = "Сериков Марат"
        self.resource.save()
        self.branch.name = "Северный Центр"
        self.branch.save()
        token = self.start_intake()
        for text in (self.resource.name, self.branch.name):
            self.assertEqual(self.preview(text, token)["outcome"], "booking_intake")
            self.assertEqual(self.handle(text).status, "needs_intake")
            self.no_writes()

    def test_intake_handoff_before_contact(self):
        token = self.start_intake()
        text = "Можете позвать администратора?"
        self.assertEqual(self.preview(text, token)["reason"], "human_request")
        self.assertEqual(self.handle(text).reason, "human_request")
        self.assertTrue(self.conversation.handoff_required)
        self.assertNotIn("selected_slot", self.conversation.metadata_json["auto_booking"])
        self.no_writes()

    def test_intake_refusal_clears_choice_in_both_channels(self):
        token = self.start_intake()
        text = "Не хочу записываться"
        preview = self.preview(text, token)
        inbox = self.handle(text)
        self.assertEqual(preview["reason"], "booking_declined")
        self.assertNotIn("booking_intake_token", preview)
        self.assertEqual(inbox.reason, "booking_declined")
        self.assertIn("Запись не создана", preview["reply"])
        self.assertFalse(self.conversation.metadata_json["auto_booking"]["offered_slots"])
        self.no_writes()

    def test_urgent_during_intake_stops_both_channels(self):
        token = self.start_intake()
        text = "Мне трудно дышать"
        preview = self.preview(text, token)
        self.assertTrue(preview["handoff_required"])
        self.assertEqual(preview["reason"], "medical_urgent")
        self.assertEqual(self.handle(text).reason, "medical_urgent")
        self.assertTrue(self.conversation.handoff_required)
        self.assertNotIn("selected_slot", self.conversation.metadata_json["auto_booking"])
        self.no_writes()

    def test_intake_stale_price_is_not_quoted(self):
        token = self.start_intake()
        self.service.price_from = 8000
        self.service.save()
        text = "Сколько стоит?"
        preview = self.preview(text, token)
        self.assertTrue(preview["handoff_required"])
        self.assertEqual(self.handle(text).status, "needs_review")
        self.assertNotIn("5 000", preview["reply"] + self.sent_text)
        self.no_writes()

    def test_new_time_from_first_slot_uses_same_calendar(self):
        token = self.start_intake()
        text = "А давайте лучше на 13.00"
        preview = self.preview(text, token)
        inbox = self.handle(text)
        self.assertEqual(inbox.reply_message.text, preview["reply"])
        self.assertIn("13:00", preview["reply"])
        offer = self.conversation.metadata_json["auto_booking"]
        self.assertNotIn("selected_slot", offer)
        slot, = offer["offered_slots"]
        for field in ("resource_id", "service_id", "branch_id"):
            self.assertEqual(slot[field], self.slot[field])
        self.no_writes()

    def test_intake_price_question_keeps_selection_and_does_not_call_model(self):
        with patch("apps.ai_core.services.generate_text") as model:
            token = self.start_intake()
            text = "А сколько будет стоить?"
            preview = self.preview(text, token)
            self.assertEqual(self.handle(text).status, "needs_intake")
            self.no_writes()
            self.assertIn("от 5 000 тенге", self.sent_text)
            self.assertEqual(self.sent_text, preview["reply"])
            self.assertEqual(preview["booking_intake_token"], token)
            self.assertEqual(self.handle("Омарова Алия").status, "booked")
            self.assertEqual(Appointment.objects.get().start_at, self.start.replace(hour=15, minute=30))
        model.assert_not_called()

    def test_change_while_waiting_for_name_reuses_offer_without_disclosing_input(self):
        with patch("apps.ai_core.services.generate_text") as model:
            first = self.preview("Отлично, нужен 3 вариант", self.offer_token())
            self.assertEqual(self.handle("Отлично, нужен 3 вариант").status, "needs_intake")
            change = "А давайте лучше на 13.00."
            updated = self.preview(change, first["booking_intake_token"])
            inbox = self.handle(change)
            self.assertEqual(updated["outcome"], "booking_offer", updated)
            self.assertEqual(inbox.reason, "booking_time_changed")
            self.assertEqual(inbox.reply_message.text, updated["reply"])
            self.assertIn(f"{self.start:%d.%m.%Y} 13:00", updated["reply"])
            self.assertNotIn("16:30", updated["reply"])
            self.assertIn(self.resource.name, updated["reply"])
            self.assertIn(self.service.name, updated["reply"])
            offer = self.conversation.metadata_json["auto_booking"]
            self.assertNotIn("selected_slot", offer)
            self.assertEqual(len(offer["offered_slots"]), 1)
            self.assertEqual(offer["offered_slots"][0]["branch_id"], self.branch.pk)
            self.assertEqual(offer["offered_slots"][0]["service_id"], self.service.pk)
            self.assertNotIn(change, str(offer))
            fresh = self.preview("1", updated["booking_offer"]["token"])
            self.assertIn("13:00", fresh["reply"])
            confirmed = self.preview("Омарова Алия", fresh["booking_intake_token"])
            self.assertEqual(confirmed["outcome"], "booking_confirmed")
            self.assertIn("13:00", confirmed["reply"])
        model.assert_not_called()
        self.no_writes()

    def test_precise_time_replaces_offer_even_when_date_repeated(self):
        text = "запиши меня на 13.00 завтра на удаление зуба"
        self.service.name = self.slot["service_name"] = "Удаление зуба"
        self.service.save()
        for item in self.slots:
            item["service_name"] = self.service.name
        store_offered_slots(conversation=self.conversation, scheduling_context={"next_available_slots": self.slots},
                            runtime_fingerprint=agent_runtime_fingerprint(self.conversation), offer_message_id=self.offer.pk)
        preview = self.preview(text, self.offer_token())
        inbox = self.handle(text)
        self.assertEqual(preview["outcome"], "booking_offer", preview)
        self.assertIn("13:00", preview["reply"])
        self.assertEqual(inbox.reply_message.text, preview["reply"])
        self.no_writes()

    def test_unavailable_time_explains_alternatives_without_booking(self):
        result = self.preview("А в 18:30?", self.offer_token())
        self.assertIn("18:30", result["reply"])
        self.assertIn("свобод", result["reply"])
        self.assertTrue(result["booking_offer"]["options"])
        self.assertNotIn("18:30", str(result["booking_offer"]["options"]))
        self.no_writes()

    def test_free_form_preference_only_suggests_a_new_offer(self):
        text = "Пораньше не успеваю из-за работы, что останется после всех этих окошек?"
        answer = classified("appointment_request", booking_preference="later")
        with patch("apps.ai_core.services.generate_text", return_value=answer) as model, \
             patch("apps.conversations.auto_pipeline.run_conversation_pipeline") as mutate:
            preview = self.preview(text, self.offer_token())
            message = BotMessage.objects.create(conversation=self.conversation, direction="inbound", text=text)
            inbox = maybe_run_auto_pipeline(conversation=self.conversation, message=message)
        self.assertEqual(model.call_count, 2)
        for call in model.call_args_list:
            self.assertIn("booking_options", str(call.args[0].messages))
        self.assertEqual(inbox.reply_message.text, preview["reply"])
        self.assertIn("17:00", preview["reply"])
        self.assertNotIn("16:30", preview["reply"])
        self.assertEqual(preview["outcome"], "booking_offer")
        mutate.assert_not_called()
        self.no_writes()

    def test_model_cannot_confirm_an_option_or_trigger_intake(self):
        answer = classified("appointment_request", booking_preference="option:3")
        with patch("apps.ai_core.services.generate_text", return_value=answer) as model:
            preview = self.preview("А тот, что самый последний, ещё есть?", self.offer_token())
        self.assertEqual(preview["outcome"], "booking_offer")
        self.assertEqual(len(preview["booking_offer"]["options"]), 1)
        self.assertIn("16:30", preview["reply"])
        self.assertNotIn("booking_intake_token", preview)
        model.assert_called_once()
        self.no_writes()

    def test_stale_or_revoked_offer_never_reveals_a_new_calendar(self):
        token = self.offer_token()
        self.bot.settings_json["branch_ids"] = []
        self.bot.save()
        with patch("apps.ai_core.services.generate_text") as model:
            result = self.preview("А давайте лучше на 13.00", token)
        self.assertEqual(result["outcome"], "clarification")
        self.assertNotIn("13:00", result["reply"])
        self.assertNotIn("booking_offer", result)
        model.assert_not_called()
        self.no_writes()

    def test_end_to_end_same_agent_question_price_two_doctors_and_changed_mind(self):
        self.business.name = "PlatformaDental"
        self.business.save()
        self.profile.system_prompt = "Представляйся администратором PlatformaDental при первом контакте."
        self.profile.save()
        self.service.name = "Удаление зуба"
        self.service.price_from = 30000
        self.service.save()
        self.knowledge.content = "Врач определяет окончательную стоимость после осмотра."
        self.knowledge.save()
        self.resource.name = "Доктор Примеров"
        self.resource.save()
        second = Resource.objects.create(business=self.business, name="Доктор Тестов", resource_type="staff")
        WorkingHours.objects.filter(business=self.business).update(start_time=time(16))
        WorkingHours.objects.create(business=self.business, resource=second, weekday=self.start.weekday(),
                                    start_time=time(16), end_time=time(18))
        AICommunicationPolicy.objects.update_or_create(pk=1, defaults={"inbox_price_next_step": True})
        self.conversation.messages.all().delete()
        self.conversation.metadata_json = {}
        self.conversation.save()
        history = []
        token = session = ""
        invite = "Хотите, я подберу для вас удобное время?"
        choice = "Какой из этих вариантов вам было бы удобно выбрать?"
        answers = [classified("price_question", invitation=invite), classified("appointment_request", options=choice)]
        replies = []
        with patch("apps.ai_core.services.generate_text", side_effect=answers[:1]*2 + answers[1:]*2) as model, \
             patch("apps.bots.outbound_delivery.send_message") as send, \
             patch("apps.conversations.booking.create_appointment_from_conversation") as book:
            for text in ("Привет", "Сколько стоит удаление зуба?", "Можно записаться на завтра?",
                         "Отлично, нужен 3 вариант", "А давайте лучше на 13.00."):
                preview = self.preview(text, token, history=history, session=session)
                session = preview["session_token"]
                token = preview.get("booking_intake_token") or (preview.get("booking_offer") or {}).get("token", "")
                history.extend([{"direction": "inbound", "text": text}, {"direction": "outbound", "text": preview["reply"]}])
                message = BotMessage.objects.create(conversation=self.conversation, direction="inbound", text=text)
                inbox = maybe_run_auto_pipeline(conversation=self.conversation, message=message)
                self.assertIsNotNone(inbox.reply_message, (text, inbox))
                BotMessage.objects.filter(pk=inbox.reply_message.pk).update(status="sent")
                self.assertEqual(inbox.reply_message.text, preview["reply"], text)
                replies.append(preview["reply"])
                self.no_writes()
        self.assertIn("администратор PlatformaDental", replies[0])
        self.assertIn("от 30 000 тенге", replies[1])
        self.assertIn("после осмотра", replies[1])
        self.assertIn("подберу для Вас", replies[1])
        self.assertIn("этих вариантов Вам", replies[2])
        self.assertIn("Доктор Примеров", replies[3])
        self.assertIn("16:30", replies[3])
        self.assertIn("13:00", replies[4])
        self.assertNotIn(second.name, replies[4])
        self.assertEqual(model.call_count, 4)
        self.assertTrue(all(call.kwargs["prompt_type"] == "conversation_qualification" for call in model.call_args_list))
        self.assertIn("администратором PlatformaDental", str(model.call_args.args[0].messages))
        send.assert_not_called()
        book.assert_not_called()

    def test_invalid_combined_question_uses_regular_generation(self):
        unsafe = classified("appointment_request", options="Записать Вас на 22:00?")
        safe = AIClientResult(json.dumps({"options": "Какой вариант Вам нравится больше?"}), "synthetic")
        with patch("apps.ai_core.services.generate_text", side_effect=[unsafe, safe]) as model:
            result = self.preview("Можно записаться на Cleaning завтра?")
        self.assertEqual(model.call_count, 2)
        self.assertIn("Вам нравится больше", result["reply"])
        self.assertNotIn("22:00", result["reply"])
        self.no_writes()

    def test_price_draft_uses_only_the_question_and_does_not_retry_optional_copy(self):
        AICommunicationPolicy.objects.update_or_create(pk=1, defaults={"inbox_price_next_step": True})
        for invitation in ("Стоимость 999 рублей. Какое время Вы предпочтёте?", "В 22:00?", ""):
            with self.subTest(invitation=invitation), patch("apps.ai_core.services.generate_text",
                    return_value=classified("price_question", invitation=invitation)) as model:
                result = self.preview("Сколько стоит Cleaning?")
                model.assert_called_once()
                self.assertIn("5 000 тенге", result["reply"])
                self.assertNotIn("999", result["reply"])
                self.assertNotIn("22:00", result["reply"])
                if "предпочтёте" in invitation:
                    self.assertIn("предпочтёте", result["reply"])
                if not invitation:
                    self.assertNotIn("?", result["reply"])
        self.no_writes()

    def test_exam_price_note_requires_a_direct_public_pricing_statement(self):
        from apps.bots.customer_facts import price_explanation

        answer = "Осмотр — от 5 000 тенге."
        for text in ("Врач определяет объём лечения после осмотра.",
                     "Только для имплантации врач определяет стоимость после осмотра.",
                     "Врач определяет окончательную стоимость после осмотра только в выходные."):
            self.knowledge.content = text
            self.knowledge.save()
            self.assertEqual(price_explanation(answer, self.conversation, "ru", 500), (answer, None), text)

    def test_without_generated_wording_offer_asks_once(self):
        from apps.ai_core.ai_client import AIClientError

        with patch("apps.ai_core.services.generate_text", side_effect=AIClientError("offline")):
            result = self.preview("Можно записаться на Cleaning завтра?")
        self.assertEqual(result["outcome"], "booking_offer", result)
        self.assertIn("Вам", result["reply"])
        self.assertEqual(result["reply"].count("?"), 1)
        self.assertNotIn("выберите номер", result["reply"])
        self.no_writes()

    def test_untrusted_model_wording_cannot_change_calendar_or_claim_a_booking(self):
        from apps.bots.customer_wording import natural_question
        for draft in ("Записала Вас на приём?", "Стоимость 100 тенге?", "Слот в 11:00?",
                      "Уточните номер карты?", "А Ваша почта?", "Выбираете? Уже записаны?"):
            self.assertEqual(natural_question(json.dumps({"options": draft}), "options", "ru"), "")
