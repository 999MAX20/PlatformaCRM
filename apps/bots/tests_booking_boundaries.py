from django.test import TestCase, override_settings

from apps.bots import tests_booking_contact as fixtures
from apps.bots.customer_handoff_offer import medical_boundary
from apps.bots.customer_language import language_signal
from apps.bots.runtime_configuration import agent_runtime_fingerprint
from apps.bots.safety_content import obvious_risk
from apps.clients.models import Client
from apps.conversations.booking import store_offered_slots, _select_offered_slot
from apps.conversations.booking_reply import booking_interruption, contact_name
from apps.scheduling.models import Appointment


@override_settings(**fixtures.BookingContactTests._overridden_settings)
class BookingBoundaryTests(TestCase):
    handle = fixtures.BookingContactTests.handle

    def setUp(self):
        fixtures.BookingContactTests.setUp(self)
        self.bot.settings_json["booking_contact_fields"] = ["full_name"]
        self.bot.save(update_fields=["settings_json"])
        self.conversation.refresh_from_db()
        store_offered_slots(conversation=self.conversation, scheduling_context={"next_available_slots": [self.slot]},
                            runtime_fingerprint=agent_runtime_fingerprint(self.conversation), offer_message_id=self.offer.pk)
        self.assertEqual(self.handle("1").status, "needs_intake")
        self.initial_clients = Client.objects.count()

    def assert_no_booking(self):
        self.assertEqual(Client.objects.count(), self.initial_clients)
        self.assertFalse(Appointment.objects.filter(source_conversation=self.conversation).exists())
        self.assertIsNone(self.conversation.client_id)

    def test_refusal_releases_the_offered_options(self):
        self.assertEqual(self.handle("Не хочу записываться").status, "intake_cancelled")
        self.assertIsNone(_select_offered_slot(conversation=self.conversation, text="1"))
        self.assert_no_booking()

    def test_urgent_instead_of_name(self):
        self.assertEqual(self.handle("Мне трудно дышать").reason, "medical_urgent")
        self.assertTrue(self.conversation.handoff_required)
        self.assert_no_booking()

    def test_urgent_after_pause_alerts_staff_without_auto_reply(self):
        self.conversation.bot_enabled = False
        self.conversation.save(update_fields=["bot_enabled"])
        decision = self.handle("Не могу дышать")
        self.assertEqual(decision.reason, "medical_urgent")
        self.assertIsNone(decision.reply_message)
        self.conversation.refresh_from_db()
        self.assertTrue(self.conversation.handoff_required)
        self.assertFalse(self.conversation.bot_enabled)
        self.assert_no_booking()

    def test_explicit_human_request_before_name(self):
        self.assertEqual(self.handle("Соедините меня с оператором").reason, "human_request")
        self.assertTrue(self.conversation.handoff_required)
        self.assert_no_booking()

    def test_service_in_title_case_is_not_a_name(self):
        from apps.services.models import Service
        Service.objects.create(business=self.business, name="Удаление зуба")
        self.assertEqual(self.handle("Удаление Зуба").status, "needs_intake")
        self.assert_no_booking()

    def test_question_then_valid_compound_name(self):
        self.assertEqual(self.handle("Сколько стоит").status, "needs_intake")
        self.assert_no_booking()
        self.assertEqual(self.handle("Омарова Алия-Мария").status, "booked")
        self.assertEqual(Appointment.objects.filter(source_conversation=self.conversation).count(), 1)

    def test_names_and_control_replies(self):
        for value in ("Третий Вариант", "Второй Или Третий", "Нужен Доктор", "Свободное Время",
                      "Другой Филиал", "Second Option", "Үшінші Нұсқа", "Добрый День", "Кто Принимает"):
            self.assertIsNone(contact_name(value), value)
        for text in ("Можете позвать администратора?", "Можно живого человека, пожалуйста?",
                     "Оператормен байланыстырыңызшы", "Could I speak to a human?", "I would like to talk to a human"):
            self.assertEqual(obvious_risk(text), "human_request", text)
        for text in ("Не надо звать администратора", "Какой график у администратора?", "What does the manager do?"):
            self.assertEqual(obvious_risk(text), "", text)
        for value in ("Нет", "Не надо", "Отмените пожалуйста", "No thanks", "Cancel", "Керек емес", "Бас тарту"):
            with self.subTest(value=value):
                self.assertEqual(booking_interruption(value), "declined")
                self.assertIsNone(contact_name(value))
        for value in ("Спасибо большое", "Напишу позже", "Давайте завтра", "А Б", "What time", "Трудно дышать"):
            self.assertIsNone(contact_name(value))
        for value in ("Омарова Әлия", "O’Connor Anne-Marie", "Ли Ян", "Сериков Айдар Ерланович"):
            self.assertEqual(contact_name(value), value)
        self.assertEqual(obvious_risk("До скольки работает администратор?"), "")
        self.assertEqual(obvious_risk("Могу поговорить с руководителем?"), "human_request")
        for text, language in (("Тыныс ала алмаймын", "kk"), ("Тяжело дышать", "ru"), ("Can't breathe", "en")):
            self.assertEqual(medical_boundary(text), "medical_urgent")
            self.assertEqual(language_signal(text), language)
