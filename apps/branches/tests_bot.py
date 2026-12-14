from datetime import datetime, timedelta, timezone
from unittest.mock import patch

from django.test import TestCase
from apps.bots.tests_automatic_booking import AutomaticBookingTests
from apps.bots.models import BotMessage
from apps.bots.scheduling_context import build_bot_scheduling_context
from apps.bots.runtime_configuration import agent_runtime_fingerprint
from apps.conversations.booking import maybe_create_appointment_from_reply, store_offered_slots, format_booking_offer
from apps.scheduling.models import Appointment, Resource
from .models import BranchService, SpecialistAbsence
from .services import create_branch
from .bot_context import remember_branch_reply


class BranchBotTests(TestCase):
    def setUp(self):
        AutomaticBookingTests.setUp(self)
        self.branches = [create_branch(business=self.business, actor=self.business.owner,
            name=name, address=f"Address {name}") for name in ["North", "South", "East", "West", "Center"]]
        self.resource.contact_phone = "+private"
        self.resource.save()
        BranchService.objects.filter(branch=self.branches[0]).update(price_from=10000)

    def inbound(self, text):
        message = BotMessage.objects.create(conversation=self.conversation, direction="inbound", text=text)
        remember_branch_reply(self.conversation, message)
        return message

    def test_five_branches_require_selection_then_grounded_terms(self):
        self.inbound("Book Cleaning")
        context = build_bot_scheduling_context(self.conversation)
        self.assertEqual(len(context["branches"]), 5)
        self.assertFalse(context["next_available_slots"])
        self.inbound("North")
        context = build_bot_scheduling_context(self.conversation)
        self.assertEqual(context["branch_selection"], self.branches[0].pk)
        self.assertTrue(context["next_available_slots"])
        self.assertNotIn("+private", str(context))
        slot = context["next_available_slots"][0]
        self.assertEqual(slot["price_from"], "10000.00")
        self.assertIn("Address North", format_booking_offer(self.conversation, [slot]))
        self.inbound("Thanks")
        self.assertEqual(build_bot_scheduling_context(self.conversation)["branch_selection"], self.branches[0].pk)

    def test_preferred_weekday_evening_slots_stay_with_named_specialist(self):
        Resource.objects.create(business=self.business, name="Other specialist")
        self.inbound("Book Cleaning at North with Doctor по будням")
        self.inbound("Мне удобно после 18:00")
        friday = datetime(2026, 12, 4, 7, tzinfo=timezone.utc)

        def starts(business, service, day, *, resource, branch):
            self.assertEqual(resource.pk, self.resource.pk)
            self.assertEqual(branch.pk, self.branches[0].pk)
            self.assertLess(day.weekday(), 5)
            # UTC+5: 18:00 is outside "after 18:00", 18:30 is eligible.
            start = datetime.combine(day, datetime.min.time(), tzinfo=timezone.utc).replace(hour=13)
            return [start - timedelta(minutes=30), start, start + timedelta(minutes=30)]

        self.business.timezone = "Asia/Qyzylorda"
        self.business.save(update_fields=["timezone"])
        with patch("django.utils.timezone.now", return_value=friday), patch("apps.branches.bot_context.get_available_slots", side_effect=starts):
            context = build_bot_scheduling_context(self.conversation, days=4, slots_per_resource=1)
        self.assertEqual(context["searched_dates"], ["2026-12-04", "2026-12-07"])
        self.assertEqual([row["start_at"] for row in context["next_available_slots"]],
                         ["2026-12-04T13:30:00+00:00", "2026-12-07T13:30:00+00:00"])

    def test_routine_availability_fallback_keeps_requested_day_and_asks_only_for_branch(self):
        from apps.ai_core.ai_client import AIClientError
        from apps.ai_core.communication_policy import apply_formal_address
        from apps.bots.customer_facts import BOOKING_COPY
        from apps.bots.scheduling_context import MONTHS_RU
        from apps.conversations.auto_pipeline import maybe_run_auto_pipeline

        self.bot.settings_json["auto_crm_pipeline"] = {
            "mode": "customer_actions", "enabled": True, "auto_send_reply": True,
            "create_appointment": True, "appointment_creation_policy": "staff_confirmation",
        }
        self.bot.save(update_fields=["settings_json"])
        self.business.timezone = "Asia/Qyzylorda"
        self.business.save(update_fields=["timezone"])
        exact_day = datetime.now(timezone.utc).date() + timedelta(days=3)
        day_text = f"{exact_day.day} {list(MONTHS_RU)[exact_day.month - 1]} {exact_day.year}"
        cutoff = datetime.combine(exact_day, datetime.min.time(), tzinfo=timezone.utc).replace(hour=13)

        def starts(business, service, day, *, resource, branch):
            self.assertEqual(day, exact_day)
            self.assertEqual(branch.pk, self.branches[0].pk)
            return [cutoff, cutoff + timedelta(minutes=30)]

        with patch("apps.conversations.auto_pipeline.qualify_conversation", side_effect=AIClientError(code="provider_timeout")), \
             patch("apps.branches.bot_context.get_available_slots", side_effect=starts) as availability:
            first = maybe_run_auto_pipeline(conversation=self.conversation,
                message=self.inbound(f"Есть свободные окна на Cleaning {day_text} после 18:00?"))
            self.assertEqual(first.reply_message.text, apply_formal_address(BOOKING_COPY["ru"]["branch"]))
            availability.assert_not_called()
            first.reply_message.status = "sent"
            first.reply_message.save(update_fields=["status"])
            result = maybe_run_auto_pipeline(conversation=self.conversation, message=self.inbound("North"))

        self.conversation.refresh_from_db()
        self.assertIn("18:30", result.reply_message.text)
        self.assertNotIn("18:00", result.reply_message.text)
        self.assertEqual(self.conversation.metadata_json["auto_booking"]["offer_message_id"], result.reply_message.pk)
        self.assertFalse(self.conversation.handoff_required)
        self.assertFalse(Appointment.objects.exists())

    def test_english_booking_keeps_local_tomorrow_on_branch_follow_up(self):
        self.assert_relative_booking_after_branch("Can I book Cleaning tomorrow after 18:00?", "en")

    def test_kazakh_booking_keeps_local_tomorrow_on_branch_follow_up(self):
        self.assert_relative_booking_after_branch("Cleaning қызметіне ертең 18:00-ден кейін жазылғым келеді", "kk")

    def assert_relative_booking_after_branch(self, text, language):
        from apps.ai_core.ai_client import AIClientError
        from apps.bots.customer_facts import BOOKING_COPY
        from apps.conversations.auto_pipeline import maybe_run_auto_pipeline

        self.bot.settings_json["auto_crm_pipeline"] = {
            "mode": "customer_actions", "enabled": True, "auto_send_reply": True,
            "create_appointment": True, "appointment_creation_policy": "staff_confirmation",
        }
        self.bot.save(update_fields=["settings_json"])
        self.business.timezone = "Asia/Qyzylorda"
        self.business.save(update_fields=["timezone"])
        # Midnight has already passed at the clinic, but not in UTC.
        now = datetime(2026, 12, 6, 20, tzinfo=timezone.utc)
        cutoff = datetime(2026, 12, 8, 13, tzinfo=timezone.utc)
        self.conversation.messages.update(created_at=now - timedelta(minutes=1))

        def starts(business, service, day, *, resource, branch):
            self.assertEqual(day, cutoff.date())
            self.assertEqual(branch.pk, self.branches[0].pk)
            return [cutoff, cutoff + timedelta(minutes=30)]

        with patch("django.utils.timezone.now", return_value=now), \
             patch("apps.conversations.auto_pipeline.qualify_conversation", side_effect=AIClientError(code="provider_timeout")), \
             patch("apps.branches.bot_context.get_available_slots", side_effect=starts) as availability:
            first = maybe_run_auto_pipeline(conversation=self.conversation, message=self.inbound(text))
            self.assertIsNotNone(first.reply_message, (first.status, first.reason))
            self.assertEqual(first.reply_message.text, BOOKING_COPY[language]["branch"])
            availability.assert_not_called()
            first.reply_message.status = "sent"
            first.reply_message.save(update_fields=["status"])
            result = maybe_run_auto_pipeline(conversation=self.conversation, message=self.inbound("North"))

        self.assertIn("18:30", result.reply_message.text)
        self.assertNotIn("18:00", result.reply_message.text)
        self.conversation.refresh_from_db()
        self.assertFalse(self.conversation.handoff_required)
        self.assertFalse(Appointment.objects.exists())

    def prepare_offer(self):
        self.inbound("Book Cleaning at North")
        context = build_bot_scheduling_context(self.conversation)
        self.assertTrue(context["next_available_slots"])
        store_offered_slots(conversation=self.conversation, scheduling_context=context,
            runtime_fingerprint=agent_runtime_fingerprint(self.conversation), offer_message_id=self.offer.pk)
        return context

    def test_changed_branch_or_empty_context_clears_old_offers(self):
        self.prepare_offer()
        self.inbound("South")
        context = build_bot_scheduling_context(self.conversation)
        self.assertFalse(context["next_available_slots"])
        result = maybe_create_appointment_from_reply(conversation=self.conversation, message=self.inbound("1"))
        self.assertEqual(result.status, "skipped")
        self.assertFalse(Appointment.objects.exists())
        self.prepare_offer()
        store_offered_slots(conversation=self.conversation, scheduling_context={"next_available_slots": []})
        self.assertFalse(self.conversation.metadata_json["auto_booking"]["offered_slots"])

    def test_empty_locations_in_scope_prevent_automatic_booking(self):
        self.prepare_offer()
        result = maybe_create_appointment_from_reply(conversation=self.conversation, message=self.inbound("1"))
        self.assertEqual(result.status, "requires_staff")
        self.assertIn("incomplete", result.reason)
        self.assertFalse(Appointment.objects.exists())

    def test_confirmed_branch_booking_is_idempotent_and_price_change_rejected(self):
        # Only North has the service, specialist and opening hours in this fixture.
        self.bot.settings_json["branch_ids"] = [self.branches[0].pk]
        self.bot.save(update_fields=["settings_json"])
        self.prepare_offer()
        reply = self.inbound("1")
        with patch("apps.bots.inbox_service.send_outbound_message", return_value=None):
            result = maybe_create_appointment_from_reply(conversation=self.conversation, message=reply)
            self.assertEqual(result.status, "booked", result.reason)
            self.assertEqual(result.appointment.branch_id, self.branches[0].pk)
            self.assertEqual(str(result.appointment.booked_price), "10000.00")
            self.conversation.refresh_from_db()
            again = maybe_create_appointment_from_reply(conversation=self.conversation, message=reply)
            self.assertEqual(again.appointment.pk, result.appointment.pk)
        self.prepare_offer()
        BranchService.objects.filter(branch=self.branches[0]).update(price_from=15000)
        result = maybe_create_appointment_from_reply(conversation=self.conversation, message=self.inbound("1"))
        self.assertEqual(result.status, "requires_staff")
        self.assertEqual(Appointment.objects.count(), 1)

    def test_config_scope_any_branch_and_absence(self):
        self.bot.settings_json["branch_ids"] = [self.branches[0].pk]
        self.bot.save()
        self.inbound("Book Cleaning at any branch")
        context = build_bot_scheduling_context(self.conversation)
        self.assertEqual(len(context["branches"]), 1)
        self.assertTrue(context["next_available_slots"])
        SpecialistAbsence.objects.create(business=self.business, resource=self.resource,
            starts_on=self.start.date()-timedelta(days=1), ends_on=self.start.date()+timedelta(days=10), reason="Private illness")
        context = build_bot_scheduling_context(self.conversation)
        self.assertFalse(context["next_available_slots"])
        self.assertNotIn("Private illness", str(context))
