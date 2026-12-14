from datetime import timedelta
from unittest.mock import patch

from django.test import TestCase, TransactionTestCase, skipUnlessDBFeature
from django.utils import timezone
from rest_framework.exceptions import PermissionDenied

from apps.businesses.tests_crm_scopes import grant_fixture_access, sync_fixture_role
from apps.bots import tests_runtime_configuration as fixtures
from apps.bots.customer_safety import set_customer_ai_state, safety_handoff
from apps.bots.tasks import resume_answered_handoffs_task
from apps.bots.inbox_service import handoff_conversation, register_bot_message, send_outbound_message, close_conversation
from apps.bots.models import BotConversation, BotMessage
from apps.businesses.models import BusinessMember
from apps.notifications.models import Notification


class HandoffRecoveryTests(TestCase):
    def setUp(self):
        fixtures.RuntimeConfigurationTests.setUp(self)
        self.actor = self.business.owner
        BusinessMember.objects.create(business=self.business, user=self.actor, role=BusinessMember.Roles.OWNER)
        self.start = timezone.now()
        with patch("django.utils.timezone.now", return_value=self.start):
            handoff_conversation(self.conversation, actor=self.actor)

    def reply(self, minutes=5, ok=True):
        at = self.start + timedelta(minutes=minutes)
        with patch("django.utils.timezone.now", return_value=at), patch(
            "apps.bots.outbound_delivery.send_message", return_value={"ok": ok, "retryable": False}
        ):
            return send_outbound_message(self.conversation, "Staff answer", self.actor)

    def incoming(self, minutes=10):
        with patch("django.utils.timezone.now", return_value=self.start + timedelta(minutes=minutes)):
            msg = BotMessage.objects.create(conversation=self.conversation, direction="inbound", sender_type="client", text="More help")
            register_bot_message(msg)
        return msg

    def due(self, minutes=65):
        with patch("django.utils.timezone.now", return_value=self.start + timedelta(minutes=minutes)):
            return resume_answered_handoffs_task.run()["resumed"]

    def test_unanswered_and_failed_reply_stay_with_human(self):
        self.assertEqual(self.due(), 0)
        self.reply(ok=False)
        self.assertEqual(self.due(120), 0)
        self.conversation.refresh_from_db()
        self.assertIsNone(self.conversation.ai_resume_at)

    def test_safety_and_automatic_review_do_not_arm_timer(self):
        self.reply()
        safety_handoff(self.conversation, "uncertain")
        self.reply(minutes=20)
        self.assertEqual(self.due(120), 0)
        self.conversation.refresh_from_db()
        self.assertIsNone(self.conversation.ai_resume_at)

    def test_close_and_reopen_cannot_revive_timer(self):
        self.reply()
        close_conversation(self.conversation, actor=self.actor)
        self.assertEqual(self.due(), 0)

    def test_resume_revokes_old_queued_reply_and_preserves_usage(self):
        self.reply()
        self.conversation.refresh_from_db()
        calls = [{"at": self.start.timestamp(), "stage": "reply"}]
        self.conversation.ai_safety_state = {"calls": calls}
        self.conversation.save(update_fields=["ai_safety_state"])
        old = BotMessage.objects.create(conversation=self.conversation, direction="outbound", sender_type="bot", status="queued", text="Stale")
        set_customer_ai_state(conversation=self.conversation, actor=self.actor, enabled=True)
        old.refresh_from_db()
        self.assertEqual(old.status, "failed")
        self.conversation.refresh_from_db()
        self.assertEqual(self.conversation.ai_safety_state["calls"], calls)

    def test_audit_failure_rolls_back_resume(self):
        self.reply()
        with patch("apps.core.audit.write_actor_audit_log", side_effect=RuntimeError("test rollback")):
            with self.assertRaises(RuntimeError):
                set_customer_ai_state(conversation=self.conversation, actor=self.actor, enabled=True)
        self.conversation.refresh_from_db()
        self.assertFalse(self.conversation.bot_enabled)
        self.assertIsNone(self.conversation.ai_resume_at)
        set_customer_ai_state(conversation=self.conversation, actor=self.actor, enabled=True)

    def test_old_episode_reply_and_legacy_handoff_remain_stopped(self):
        self.conversation.refresh_from_db()
        self.conversation.handoff_resume_started_at = None
        self.conversation.save(update_fields=["handoff_resume_started_at"])
        self.reply()
        self.assertEqual(self.due(120), 0)
        # A manual handoff must not convert an existing protected stop to ordinary.
        handoff_conversation(self.conversation, reason="Operator handling", actor=self.actor)
        self.reply(minutes=30)
        self.assertEqual(self.due(120), 0)

    def member(self):
        from apps.accounts.models import User
        from apps.businesses.models import BusinessMember, BusinessRole, RolePermission
        user = User.objects.create_user(username="recovery-member", email="recovery-member@example.test")
        role = BusinessRole.objects.create(business=self.business, name="Recovery operator")
        for resource, action in (("conversations", "view"), ("conversations", "update"), ("ai_assistant", "suggest")):
            RolePermission.objects.create(business_role=role, resource=resource, action=action, scope="business", is_allowed=True)
        member = grant_fixture_access(BusinessMember.objects.create(business=self.business, user=user, role="operator", business_role=role))
        return user, member, role

    def test_revoked_membership_blocks_manual_resume(self):
        self.actor, member, _ = self.member()
        self.reply()
        member.is_active = False
        member.save()
        with self.assertRaises(PermissionDenied):
            set_customer_ai_state(conversation=self.conversation, actor=self.actor, enabled=True)
        self.conversation.refresh_from_db()
        self.assertFalse(self.conversation.bot_enabled)
        self.assertIsNone(self.conversation.handoff_resume_started_at)

    def test_revoked_ai_permission_blocks_manual_resume(self):
        self.actor, _, role = self.member()
        self.reply()
        role.permissions.filter(resource="ai_assistant").update(is_allowed=False)
        sync_fixture_role(role)
        with self.assertRaises(PermissionDenied):
            set_customer_ai_state(conversation=self.conversation, actor=self.actor, enabled=True)

    def test_api_projection_and_stop_are_scoped_and_readonly(self):
        from apps.accounts.models import User
        from rest_framework.test import APIClient
        api = APIClient()
        self.reply()
        url = f"/api/inbox/conversations/{self.conversation.pk}/"
        foreign = User.objects.create_user(username="recovery-foreign", email="recovery-foreign@example.test")
        api.force_authenticate(foreign)
        self.assertEqual(api.get(url).status_code, 404)
        self.assertEqual(api.post(url + "ai-state/", {"bot_enabled": False}).status_code, 404)
        api.force_authenticate(self.actor)
        data = api.get(url).data
        self.assertIsNone(data["ai_resume_at"])
        self.assertNotIn("ai_resume_actor", data)
        self.assertEqual(api.patch(url, {"ai_resume_at": self.start.isoformat()}).status_code, 405)
        stopped = api.post(url + "ai-state/", {"bot_enabled": False})
        self.assertEqual(stopped.status_code, 200, stopped.data)
        self.assertIsNone(stopped.data["ai_resume_at"])
        self.assertEqual(self.due(120), 0)

    def test_staff_without_ai_permission_cannot_arm_or_cancel_timer(self):
        from rest_framework.test import APIClient
        user, _, role = self.member()
        role.permissions.filter(resource="ai_assistant").update(is_allowed=False)
        sync_fixture_role(role)
        self.reply()
        api = APIClient()
        api.force_authenticate(user)
        self.assertEqual(api.post(f"/api/inbox/conversations/{self.conversation.pk}/ai-state/", {"bot_enabled": False}).status_code, 403)
        self.actor = user
        self.reply(minutes=20)
        self.assertEqual(self.due(120), 0)

    def test_hour_does_not_reset_call_budget_or_override_review(self):
        self.reply()
        self.conversation.refresh_from_db()
        self.conversation.ai_safety_state = {"calls": [{"at": timezone.now().timestamp(), "stage": "reply"}]}
        self.conversation.save(update_fields=["ai_safety_state"])
        self.bot.settings_json["customer_safety"] = {"calls_per_24h": 1}
        self.bot.save()
        self.assertEqual(self.due(), 0)
        self.conversation.refresh_from_db()
        self.assertEqual(len(self.conversation.ai_safety_state["calls"]), 1)

    def test_only_next_inbound_can_run_ai_and_old_inbound_is_not_replayed(self):
        from types import SimpleNamespace
        from apps.conversations.auto_pipeline import maybe_run_auto_pipeline
        from apps.conversations.ai_qualification import ConversationQualification
        # A received request handled while stopped retains its durable decision.
        with patch("apps.conversations.auto_pipeline.qualify_conversation") as qualify:
            maybe_run_auto_pipeline(conversation=self.conversation, message=self.message)
        qualify.assert_not_called()
        self.reply()
        set_customer_ai_state(conversation=self.conversation, actor=self.actor, enabled=True)
        with patch("apps.conversations.auto_pipeline.qualify_conversation") as qualify:
            maybe_run_auto_pipeline(conversation=self.conversation, message=self.message)
        qualify.assert_not_called()
        new = self.incoming(minutes=70)
        qualification = ConversationQualification(intent="price_question", confidence=.95, summary="New question")
        with patch("apps.conversations.auto_pipeline.qualify_conversation", return_value=(qualification, None)) as qualify, \
             patch("apps.conversations.auto_pipeline.suggest_bot_reply", return_value=(SimpleNamespace(output_text="New answer"), None, [], [])), \
             patch("apps.bots.outbound_delivery.send_message", return_value={"ok": True}):
            result = maybe_run_auto_pipeline(conversation=self.conversation, message=new)
        qualify.assert_called_once()
        self.assertIsNotNone(result.reply_message)
        self.assertEqual(result.reply_message.status, "sent")


    def test_staff_delivery_does_not_schedule_resume_and_old_task_cannot_resume(self):
        self.assertEqual(self.reply().status, "sent")
        self.conversation.refresh_from_db()
        self.assertIsNone(self.conversation.ai_resume_at)
        self.conversation.ai_resume_at = self.start
        self.conversation.ai_resume_actor = self.actor
        self.conversation.handoff_resume_started_at = self.start
        self.conversation.save(update_fields=["ai_resume_at", "ai_resume_actor", "handoff_resume_started_at"])
        self.assertEqual(self.due(120), 0)
        self.conversation.refresh_from_db()
        self.assertFalse(self.conversation.bot_enabled)
        self.assertTrue(self.conversation.handoff_required)

    def test_notifications_are_once_per_handoff_even_with_an_old_pending_notification(self):
        notices = Notification.objects.filter(
            business=self.business, recipient=self.actor, status=Notification.Statuses.PENDING,
            action_url=f"/app/conversations?conversation={self.conversation.pk}",
        )
        self.assertEqual(notices.count(), 1)
        handoff_conversation(self.conversation, "Updated reason", actor=self.actor)
        self.assertEqual(notices.count(), 1)
        set_customer_ai_state(conversation=self.conversation, actor=self.actor, enabled=True)
        handoff_conversation(self.conversation, "Customer asked for help")
        self.assertEqual(notices.count(), 2)
        handoff_conversation(self.conversation, "Customer asked for help")
        self.assertEqual(notices.count(), 2)


@skipUnlessDBFeature("has_select_for_update")
class ConcurrentHandoffTests(TransactionTestCase):
    def test_concurrent_handoffs_create_one_operator_notice(self):
        from concurrent.futures import ThreadPoolExecutor
        from threading import Barrier

        from django.db import close_old_connections, connections

        fixtures.RuntimeConfigurationTests.setUp(self)
        BusinessMember.objects.create(business=self.business, user=self.business.owner, role=BusinessMember.Roles.OWNER)
        barrier = Barrier(2)

        def handoff():
            close_old_connections()
            try:
                candidate = BotConversation.objects.get(pk=self.conversation.pk)
                barrier.wait(timeout=10)
                handoff_conversation(candidate, "Customer requested a person")
            finally:
                connections.close_all()

        with ThreadPoolExecutor(max_workers=2) as pool:
            futures = [pool.submit(handoff) for _ in range(2)]
            for future in futures:
                future.result(timeout=15)
        self.assertEqual(Notification.objects.filter(
            business=self.business, recipient=self.business.owner,
            action_url=f"/app/conversations?conversation={self.conversation.pk}",
        ).count(), 1)
