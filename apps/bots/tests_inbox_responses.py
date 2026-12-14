import json
from unittest.mock import patch

from django.test import TestCase, override_settings

from apps.ai_core.ai_client import AIClientError, AIClientResult
from apps.ai_core.models import AIModelCall
from apps.bots import tests_runtime_configuration as fixtures
from apps.bots.models import BotMessage
from apps.bots.preview import preview_agent_dialogue
from apps.conversations.ai_qualification import qualify_conversation
from apps.conversations.auto_pipeline import maybe_run_auto_pipeline


def result(text):
    return AIClientResult(text, "model", provider="openrouter", provider_state="live")


def classified(kind="social", intent="other"):
    return result(json.dumps(dict(request_kind=kind, intent=intent, summary="Request", confidence=.97,
                                  requires_human_review=False)))


class InboxResponses(TestCase):
    def setUp(self):
        fixtures.RuntimeConfigurationTests.setUp(self)
        self.message.delete()
        self.bot.settings_json["auto_crm_pipeline"].update(mode="customer_actions", create_appointment=False)
        self.bot.save()

    def incoming(self, text):
        message = BotMessage.objects.create(conversation=self.conversation, text=text, direction="inbound")
        return maybe_run_auto_pipeline(conversation=self.conversation, message=message, channel=self.channel)

    def preview(self, *texts):
        messages = [dict(direction="inbound" if i % 2 == 0 else "outbound", text=text)
                    for i, text in enumerate(texts)]
        return preview_agent_dialogue(bot=self.bot, user=self.business.owner, messages=messages)


class AvailabilityTests(InboxResponses):
    question = "На какое время есть свободные записи?"

    def enable(self):
        from apps.bots.automation_policy import authorize_configuration
        settings = {**self.bot.settings_json, "view_availability": True}
        self.bot.settings_json = authorize_configuration(self.bot, settings, [], self.business.owner)
        self.bot.save()

    def test_missing_permission_and_unrecognized_model_use_staff_only(self):
        with patch("apps.ai_core.services.generate_text", side_effect=AIClientError(code="invalid_response")):
            for text in (self.question, "Есть свободные записи?", "Какие есть свободные окна?",
                         "Бос уақыт бар ма?", "What times are available?"):
                self.assertEqual(self.preview(text)["reason"], "booking_staff_offer")
        self.enable()
        with patch("apps.ai_core.services.generate_text", return_value=classified("uncertain")):
            preview = self.preview(self.question)
            live = self.incoming(self.question)
        self.assertEqual(preview["reason"], "availability_info")
        self.assertEqual(live.reason, preview["reason"])
        self.assertEqual(live.reply_message.text, preview["reply"])
        self.assertIn("услугу", preview["reply"])
        self.assertFalse(preview["booking_offer"])
        self.assertFalse(live.booking)
        self.assertFalse(live.result)

    def test_view_only_never_issues_an_actionable_offer(self):
        from datetime import time, timedelta
        from django.utils import timezone
        from apps.scheduling.availability import business_zone
        from apps.scheduling.models import Appointment, Resource, WorkingHours
        from apps.services.models import Service
        from apps.clients.models import Client
        self.enable()
        Service.objects.create(business=self.business, name="Консультация", price_from=5000, duration_minutes=30)
        doctor = Resource.objects.create(business=self.business, name="Доктор", resource_type="staff")
        day = timezone.localdate(timezone=business_zone(self.business)) + timedelta(days=2)
        WorkingHours.objects.create(business=self.business, resource=doctor, weekday=day.weekday(),
                                    start_time=time(17), end_time=time(20))
        query = f"Хочу записаться на консультацию {day.isoformat()} 18:00."
        with patch("apps.ai_core.services.generate_text", side_effect=AIClientError(code="invalid_response")):
            preview = self.preview(query)
            inbound = self.incoming(query)
            self.assertEqual(inbound.reply_message.text, preview["reply"])
            self.assertIn(f"{day:%d.%m.%Y} 18:00", preview["reply"])
            self.assertNotIn("номер варианта", preview["reply"])
            self.assertIsNone(preview["booking_offer"])
            self.conversation.refresh_from_db()
            self.assertFalse(self.conversation.metadata_json["auto_booking"]["offered_slots"])
            self.incoming("1")
        self.assertFalse(Appointment.objects.exists())
        self.assertFalse(Client.objects.exists())

    def test_revocation_wrong_business_and_management_disabled(self):
        from apps.accounts.models import User
        from apps.bots.readiness import availability_enabled
        from apps.businesses.models import Business
        self.enable()
        self.assertTrue(availability_enabled(self.bot))
        other = User.objects.create_user(username="unrelated", email="other@example.test")
        Business.objects.create(owner=other, name="Other", slug="unrelated")
        self.assertFalse(availability_enabled(self.bot, other))
        self.bot.settings_json["use_management_data"] = False
        self.assertFalse(availability_enabled(self.bot))
        self.bot.settings_json.update(_availability_actor_id=other.pk, use_management_data=True)
        self.assertFalse(availability_enabled(self.bot))
        self.business.owner.is_active = False
        self.business.owner.save()
        self.bot.settings_json["_availability_actor_id"] = self.business.owner_id
        self.assertFalse(availability_enabled(self.bot))

    def test_branch_restrictions_and_missing_view_block_grant(self):
        from rest_framework.exceptions import PermissionDenied
        from apps.accounts.models import User
        from apps.branches.models import Branch, BranchAccess
        from apps.businesses.models import BusinessMember
        from apps.businesses.tests_crm_scopes import grant_fixture_access
        from apps.bots.automation_policy import authorize_configuration
        from apps.bots.readiness import availability_enabled
        person = User.objects.create_user(username="reader", email="reader@example.test")
        member = BusinessMember.objects.create(business=self.business, user=person, role="staff")
        grant_fixture_access(member, ai_automation={"view": "business", "manage": "business"})
        access = BranchAccess.objects.create(member=member)
        branch = Branch.objects.create(business=self.business, name="North")
        access.branches.add(branch)
        settings = dict(view_availability=True, branch_ids=[branch.pk])
        with self.assertRaises(PermissionDenied):
            authorize_configuration(self.bot, settings, [], person)
        grant_fixture_access(member, ai_automation={"view": "business", "manage": "business"},
                             appointments={"view": "business"})
        person.refresh_from_db()
        self.bot.settings_json = authorize_configuration(self.bot, settings, [], person)
        self.assertTrue(availability_enabled(self.bot))
        access.branches.clear()
        self.assertFalse(availability_enabled(self.bot))

    def test_direct_patch_cannot_grant_calendar_view(self):
        from rest_framework.test import APIClient
        from apps.businesses.models import BusinessMember
        BusinessMember.objects.get_or_create(business=self.business, user=self.business.owner, defaults={"role": "owner"})
        api = APIClient()
        api.force_authenticate(self.business.owner)
        path = f"/api/bots/{self.bot.pk}/"
        data = {**self.bot.settings_json, "view_availability": True, "_availability_actor_id": self.business.owner_id}
        self.assertEqual(api.patch(path, {"settings_json": data}, format="json").status_code, 400)
        data["_availability_actor_id"] = -1
        response = api.put(path+"configuration/", {"bot": {"settings_json": data},
                           "profile": {"id": self.profile.pk}}, format="json")
        self.assertEqual(response.status_code, 200, response.data)
        self.bot.refresh_from_db()
        self.assertEqual(self.bot.settings_json["_availability_actor_id"], self.business.owner_id)
        self.assertFalse(self.bot.settings_json["auto_crm_pipeline"]["create_appointment"])


class SocialTests(InboxResponses):
    def test_inbox_preview_keep_memory_without_reintroduction_or_writes(self):
        check_in = "Спасибо, всё отлично. А как Ваш день?"
        with patch("apps.ai_core.services.generate_text", side_effect=[classified(), result(check_in)] * 2) as ai, \
             patch("apps.conversations.auto_pipeline.run_conversation_pipeline") as mutate:
            hello = self.incoming("Привет").reply_message
            BotMessage.objects.filter(pk=hello.pk).update(status="sent")
            preview = self.preview("Привет", hello.text, "Как дела")
            reply = self.incoming("Как дела")
            self.assertEqual(preview["reply"], check_in)
            self.assertEqual(reply.reply_message.text, check_in)
            self.assertEqual(reply.reason, preview["reason"])
            self.assertEqual(ai.call_count, 4)
            for i in [1, 3]:
                self.assertIn(hello.text, str(ai.call_args_list[i].args[0]))
            mutate.assert_not_called()

    def test_ignore_repeated_introduction_or_claim_of_action(self):
        for bad in ("Здравствуйте! Я виртуальный помощник.", "Я записал Вас на завтра."):
            with patch("apps.ai_core.services.generate_text", side_effect=[classified(), result(bad)]):
                answer = self.preview("Как дела?")
                self.assertNotIn(bad, answer["reply"])
                self.assertFalse(answer["handoff_required"])
                self.assertIn("Спасибо", answer["reply"])

    def test_urgent_and_staff_rules_still_intercept(self):
        with patch("apps.ai_core.services.generate_text") as ai:
            for text in ("Мне трудно дышать", "Позовите администратора"):
                self.assertTrue(self.preview(text)["handoff_required"])
            ai.assert_not_called()


@override_settings(AI_PROVIDER="openrouter", OPENROUTER_API_KEY="fixture", OPENROUTER_BASE_URL="https://provider.invalid",
                   AI_ENABLED=True, AI_DEFAULT_MODEL_TIER="fast",
                   AI_FAST_MODEL="openrouter/auto", AI_INBOX_RECOVERY_MODEL="openai/gpt-4.1-mini")
class RecoveryTests(InboxResponses):
    def test_one_recovery_per_stage_is_logged_and_rechecks_limits(self):
        for invalid in (AIClientError(code="invalid_response"), result("bad")):
            with self.subTest(error=type(invalid)):
                AIModelCall.objects.all().delete()
                with patch("apps.ai_core.services.generate_text", side_effect=[invalid, classified("uncertain")]) as ai:
                    reply = self.preview("У меня ещё вопрос")
                self.assertEqual(reply["reason"], "clarify_request")
                self.assertEqual([c.kwargs["model"] for c in ai.call_args_list],
                                 ["openrouter/auto", "openai/gpt-4.1-mini"])
                self.assertEqual(list(AIModelCall.objects.order_by("id").values_list("outcome", flat=True)),
                                 ["failed", "success"])
                self.assertEqual(ai.call_args.args[0].response_format, {"type": "json_object"})
        with patch("apps.ai_core.services.generate_text", side_effect=AIClientError(code="invalid_response")) as ai:
            self.assertEqual(self.preview("Прошу уточнить")["reason"], "model_unavailable")
            self.assertEqual(ai.call_count, 2)

    def test_reply_retry_does_not_replay_inbound_or_effects(self):
        with patch("apps.ai_core.services.generate_text", side_effect=[
                classified(), AIClientError(code="invalid_response"), result("Всё хорошо! Спасибо.")]) as ai:
            decision = self.incoming("Как дела?")
            inbound = self.conversation.messages.get(direction="inbound")
            replay = maybe_run_auto_pipeline(conversation=self.conversation, message=inbound, channel=self.channel)
            self.assertIsNotNone(decision.reply_message, (decision.status, decision.reason, decision.reply_error, ai.call_count))
            self.assertEqual(decision.reply_message.pk, replay.reply_message.pk)
            self.assertEqual(self.conversation.messages.filter(direction="outbound").count(), 1)
            self.assertEqual(ai.call_count, 3)
            self.assertEqual(ai.call_args.kwargs["model"], "openai/gpt-4.1-mini")

    def test_quota_prevents_recovery(self):
        with patch("apps.ai_core.services.generate_text", side_effect=AIClientError(code="invalid_response")) as ai, \
             patch("apps.bots.safety_state.reserve_call", side_effect=[True, False]), \
             patch("apps.bots.customer_safety.safety_handoff") as stop:
            with self.assertRaises(AIClientError) as exc:
                qualify_conversation(conversation=self.conversation)
            self.assertEqual(exc.exception.error_code, "customer_call_limit")
            ai.assert_called_once()
            stop.assert_called_once()

    def test_never_retry_guard_budget_or_refusal(self):
        for code in ("content_filtered", "budget_limited", "rate_limited", "provider_rejected",
                     "customer_call_limit", "unsafe_customer_output"):
            with self.subTest(code=code), patch("apps.ai_core.services.generate_text",
                                               side_effect=AIClientError(code=code)) as ai:
                self.preview("Нужна информация")
                ai.assert_called_once()
