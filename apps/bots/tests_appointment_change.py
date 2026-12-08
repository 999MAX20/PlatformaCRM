from datetime import timedelta
from unittest.mock import patch
from uuid import uuid4

from django.test import TestCase
from django.utils import timezone

from apps.bots.models import BotMessage
from apps.bots import tests_automatic_booking as fixtures
from apps.conversations.appointment_change import STATE_KEY
from apps.conversations.auto_pipeline import maybe_run_auto_pipeline
from apps.integrations.whatsapp import _save_parsed_inbound_message
from apps.payments.models import Payment
from apps.scheduling.models import Appointment, VisitPlan, VisitPlanStep
from apps.scheduling.services import appointment_activity_time


class AppointmentChangeTests(TestCase):
    def setUp(self):
        fixtures.AutomaticBookingTests.setUp(self)
        self.phone = "77000000009"
        self.client.phone = "+" + self.phone
        self.client.save()
        self.conversation.channel = self.channel.channel = "whatsapp"
        self.conversation.external_user_id = self.phone
        self.conversation.save()
        self.channel.config_json = {"provider_mode": "ycloud", "connection_verified": True}
        self.channel.save()
        self.bot.settings_json = {
            "_appointment_change_actor_id": self.business.owner_id,
            "auto_cancel": True, "auto_reschedule": True,
            "auto_crm_pipeline": {"mode": "customer_actions", "enabled": True, "auto_send_reply": True},
        }
        self.bot.save()
        self.visit = Appointment.objects.create(
            business=self.business, client=self.client, service=self.service, resource=self.resource,
            start_at=self.start, end_at=self.start + timedelta(minutes=30),
        )

    def inbound(self, text):
        decisions = []

        def process(**kwargs):
            decisions.append(maybe_run_auto_pipeline(**kwargs))
            return decisions[-1]

        with patch("apps.integrations.whatsapp.maybe_run_auto_pipeline", side_effect=process), \
             patch("apps.bots.outbound_delivery.schedule_outbound_delivery"), \
             patch("apps.conversations.auto_pipeline.qualify_conversation") as qualify:
            _, message = _save_parsed_inbound_message(self.channel, {}, {
                "sender_id": self.phone, "text": text,
                "message_id": f"fixture-{self.conversation.messages.count()}",
            })
        qualify.assert_not_called()
        self.conversation.refresh_from_db()
        self.visit.refresh_from_db()
        return decisions[-1], message

    def make_offer(self, text, *, delivered=True):
        decision, _ = self.inbound(text)
        self.assertEqual(decision.status, "appointment_change_confirmation")
        self.assertEqual(self.visit.start_at, self.start)
        self.assertNotEqual(self.visit.status, Appointment.Statuses.CANCELLED)
        if delivered:
            self.conversation.messages.filter(pk=decision.reply_message.pk).update(
                status=BotMessage.Statuses.SENT, delivered_at=timezone.now(),
            )
        return self.conversation.metadata_json[STATE_KEY]["confirmation"]

    def test_exact_confirmation_moves_original_and_replay_does_not_repeat(self):
        new_time = self.start + timedelta(hours=2)
        wanted = appointment_activity_time(self.visit, new_time).split()[1]
        day = self.start.date().isoformat()
        code = self.make_offer(f"Перенесите запись на {day} в {wanted}")
        decision, message = self.inbound(code)
        self.assertEqual(decision.status, "appointment_change_applied")
        self.assertEqual(self.visit.start_at, new_time)
        self.assertEqual(self.visit.pk, Appointment.objects.get().pk)
        replay = maybe_run_auto_pipeline(conversation=self.conversation, message=message, channel=self.channel)
        self.assertEqual(replay.reply_message.pk, decision.reply_message.pk)
        self.assertNotIn(STATE_KEY, self.conversation.metadata_json)

    def test_cancellation_requires_delivered_prompt_and_exact_code(self):
        code = self.make_offer("Отмените запись")
        decision, _ = self.inbound(code)
        self.assertEqual(decision.status, "appointment_change_applied")
        self.assertEqual(self.visit.status, Appointment.Statuses.CANCELLED)
        self.assertEqual(1, Appointment.objects.count())

    def test_undelivered_code_transfers_to_staff(self):
        code = self.make_offer("Отмените запись", delivered=False)
        self.assertEqual(self.inbound(code)[0].status, "needs_review")
        self.assertTrue(self.conversation.handoff_required)
        self.assertNotEqual(self.visit.status, Appointment.Statuses.CANCELLED)

    def test_disabled_cancellation_has_no_legacy_shortcut(self):
        self.bot.settings_json["auto_cancel"] = False
        self.bot.save(update_fields=["settings_json"])
        self.assertEqual(self.inbound("отмена")[0].status, "needs_review")
        self.assertNotEqual(self.visit.status, Appointment.Statuses.CANCELLED)
        self.assertFalse(self.conversation.bot_enabled)

    def test_changed_appointment_cannot_use_old_code(self):
        code = self.make_offer("Отмените запись")
        self.visit.save(update_fields=["updated_at"])
        self.assertEqual(self.inbound(code)[0].status, "needs_review")
        self.assertNotEqual(self.visit.status, Appointment.Statuses.CANCELLED)

    def test_slot_taken_after_offer_cannot_be_committed(self):
        new_time = self.start + timedelta(hours=2)
        wanted = appointment_activity_time(self.visit, new_time).split()[1]
        code = self.make_offer(f"Перенесите запись на {self.start.date().isoformat()} в {wanted}")
        Appointment.objects.create(
            business=self.business, client=self.client, service=self.service, resource=self.resource,
            start_at=new_time, end_at=new_time + timedelta(minutes=30),
        )
        self.assertEqual(self.inbound(code)[0].status, "needs_review")
        self.assertEqual(self.visit.start_at, self.start)

    def test_visit_plan_prevents_offer(self):
        plan = VisitPlan.objects.create(business=self.business, client=self.client,
                                        responsible_user=self.business.owner, created_by=self.business.owner)
        VisitPlanStep.objects.create(plan=plan, appointment=self.visit, service=self.service, position=1)
        self.assertEqual(self.inbound("Отмените запись")[0].status, "needs_review")
        self.assertNotEqual(self.visit.status, Appointment.Statuses.CANCELLED)

    def test_payment_added_after_prompt_prevents_cancellation(self):
        code = self.make_offer("Отмените запись")
        Payment.objects.create(
            business=self.business, client=self.client, appointment=self.visit, kind="receipt",
            amount=1000, currency="KZT", occurred_at=timezone.now(), method="cash", submission_id=uuid4(),
        )
        self.assertEqual(self.inbound(code)[0].status, "needs_review")
        self.assertNotEqual(self.visit.status, Appointment.Statuses.CANCELLED)

    def test_disabled_authorizing_actor_cannot_use_pending_code(self):
        code = self.make_offer("Отмените запись")
        actor = self.business.owner
        actor.is_active = False
        actor.save(update_fields=["is_active"])
        self.assertEqual(self.inbound(code)[0].status, "needs_review")
        self.assertNotEqual(self.visit.status, Appointment.Statuses.CANCELLED)

    def test_two_visits_require_clarification(self):
        later = self.start + timedelta(hours=1)
        Appointment.objects.create(
            business=self.business, client=self.client, service=self.service, resource=self.resource,
            start_at=later, end_at=later + timedelta(minutes=30),
        )
        self.assertEqual(self.inbound("Отмените запись")[0].status, "appointment_change_clarification")
        self.assertNotIn(STATE_KEY, self.conversation.metadata_json)
