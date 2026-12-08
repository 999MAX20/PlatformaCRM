import asyncio
from datetime import timedelta
from unittest.mock import patch

from django.test import TestCase, SimpleTestCase, override_settings
from django.db import transaction
from django.utils import timezone
from rest_framework.test import APIClient
from rest_framework.exceptions import PermissionDenied
from rest_framework_simplejwt.tokens import AccessToken

from .categories import category_expression
from .event_stream import AnnouncementEvents, authorize_personal_connection, next_personal_delivery
from .models import Notification, NotificationPreference, NotificationRecipient
from .routing import filter_notification_recipients
from .tests_personal_services import PersonalNotificationFixtures
from .tests_event_stream import FakeRedis


class PersonalArrivalTests(PersonalNotificationFixtures, TestCase):
    def test_next_delivery_is_own_future_unread_and_not_cancelled(self):
        due = timezone.now() + timedelta(minutes=10)
        own = Notification.objects.create(business=self.business, recipient=self.staff, send_at=due)
        earlier = due - timedelta(minutes=1)
        Notification.objects.create(business=self.business, recipient=self.peer, send_at=earlier)
        Notification.objects.create(business=self.business, recipient=self.staff, send_at=earlier, status="cancelled")
        read = Notification.objects.create(business=self.business, recipient=self.staff, send_at=earlier)
        NotificationRecipient.objects.filter(notification=read, user=self.staff).update(read_at=timezone.now())
        self.assertEqual(next_personal_delivery(self.staff.pk, self.business.pk), due)
        self.assertIsNone(next_personal_delivery(self.staff.pk, self.foreign.pk))
        own.revoked_at = timezone.now(); own.save(update_fields=["revoked_at"])
        self.assertIsNone(next_personal_delivery(self.staff.pk, self.business.pk))

    def test_categories_project_history_without_rewriting_it(self):
        appointment = self.work(actor=self.owner, action_url="/app/appointments/7", category="sales")
        message = self.work(actor=self.owner, action_url="/conversations?conversation=8", category="sales")
        announcement = self.publish()
        topics = dict(Notification.objects.annotate(topic=category_expression()).values_list("pk", "topic"))
        self.assertEqual([topics[row.pk] for row in (appointment, message, announcement)],
                         ["appointments", "messages", "announcements"])
        appointment.refresh_from_db()
        self.assertEqual(appointment.category, "sales")

    def test_new_category_inherits_then_can_override_legacy_preference(self):
        NotificationPreference.objects.create(business=self.business, user=self.staff, category="system", in_app_enabled=False)
        args = dict(business=self.business, users=[self.staff], category="participation", priority="normal")
        self.assertEqual(filter_notification_recipients(**args), [])
        NotificationPreference.objects.create(business=self.business, user=self.staff, category="participation", in_app_enabled=True)
        self.assertEqual(filter_notification_recipients(**args), [self.staff])
        self.assertEqual(filter_notification_recipients(**{**args, "category": "reception"}), [])
        self.assertEqual(filter_notification_recipients(**{**args, "priority": "high"}), [self.staff])

    def test_personal_preferences_are_own_only_without_manage_permission(self):
        api = APIClient(); api.force_authenticate(self.staff)
        url = f"/api/notifications/personal-preferences/?business={self.business.pk}"
        self.assertEqual(api.get(url).status_code, 200)
        self.assertEqual(api.patch(url, {"category": "system", "in_app_enabled": False}, format="json").status_code, 200)
        self.assertFalse(NotificationPreference.objects.get(user=self.staff, business=self.business, category="system").in_app_enabled)
        self.assertEqual(api.patch(url, {"category": "system", "in_app_enabled": True, "user": self.peer.pk}, format="json").status_code, 400)
        self.assertEqual(api.get(f"/api/notifications/personal-preferences/?business={self.foreign.pk}").status_code, 403)
        self.assertFalse(NotificationPreference.objects.filter(user=self.peer).exists())

    def test_personal_preferences_reject_non_object_payloads(self):
        api = APIClient(); api.force_authenticate(self.staff)
        url = f"/api/notifications/personal-preferences/?business={self.business.pk}"
        for payload in ([{"category": "system", "in_app_enabled": False}], "invalid"):
            with self.subTest(payload=payload):
                self.assertEqual(api.patch(url, payload, format="json").status_code, 400)
        self.assertFalse(NotificationPreference.objects.filter(user=self.staff).exists())

    def test_personal_stream_does_not_require_announcement_management(self):
        token = AccessToken.for_user(self.staff); token["auth_epoch"] = self.staff.auth_epoch
        self.assertEqual(authorize_personal_connection(str(token).encode(), self.business.pk), (self.staff.pk, True))
        with self.assertRaises(PermissionDenied):
            authorize_personal_connection(str(token).encode(), self.foreign.pk)
        self.business.members.filter(user=self.staff).update(is_active=False)
        with self.assertRaises(PermissionDenied):
            authorize_personal_connection(str(token).encode(), self.business.pk)

    @override_settings(NOTIFICATION_EVENTS_ENABLED=True)
    def test_receipt_signal_is_targeted_after_commit_and_rollback_is_silent(self):
        with patch("apps.notifications.realtime._publish_event") as publish:
            with self.captureOnCommitCallbacks(execute=True):
                self.work()
                publish.assert_not_called()
            self.assertEqual(publish.call_count, 1)
            self.assertTrue(publish.call_args.args[0].endswith(f":{self.business.pk}:{self.staff.pk}"))
            publish.reset_mock()
            with self.captureOnCommitCallbacks(execute=True):
                try:
                    with transaction.atomic():
                        self.work()
                        raise ValueError("rollback")
                except ValueError:
                    pass
            publish.assert_not_called()


@override_settings(NOTIFICATION_EVENTS_ENABLED=True, NOTIFICATION_EVENTS_NAMESPACE="personal-test")
class PersonalTransportTests(SimpleTestCase):
    async def test_personal_channel_and_revocation_do_not_expose_payload(self):
        broker = FakeRedis(); incoming = asyncio.Queue(); outgoing = asyncio.Queue()
        scope = {"type": "http", "method": "GET", "path": "/api/notifications/events/",
                 "query_string": b"business=4&stream=personal", "headers": [(b"authorization", b"Bearer synthetic")]}
        with patch("apps.notifications.event_stream.authorize_personal_connection", side_effect=[(2, True), (2, True), PermissionDenied()]), \
             patch("apps.notifications.event_stream.next_personal_delivery", return_value=None), \
             patch("apps.notifications.event_stream.Redis.from_url", return_value=broker):
            task = asyncio.create_task(AnnouncementEvents()(scope, incoming.get, outgoing.put))
            self.assertEqual((await asyncio.wait_for(outgoing.get(), 2))["status"], 200)
            await asyncio.wait_for(outgoing.get(), 2)
            self.assertEqual(broker.subscription.channel, "personal-test:personal:4:2")
            await broker.subscription.queue.put({"type": "message", "data": b"private"})
            self.assertEqual((await asyncio.wait_for(outgoing.get(), 2))["body"], b"event: changed\ndata: {}\n\n")
            await broker.subscription.queue.put({"type": "message", "data": b"private"})
            self.assertEqual((await asyncio.wait_for(outgoing.get(), 2))["body"], b"event: forbidden\ndata: {}\n\n")
            await asyncio.wait_for(task, 2)
        self.assertTrue(broker.closed)

    async def test_scheduled_receipt_wakes_without_a_new_publish_or_poll(self):
        broker = FakeRedis(); incoming = asyncio.Queue(); outgoing = asyncio.Queue()
        scope = {"type": "http", "method": "GET", "path": "/api/notifications/events/",
                 "query_string": b"business=4&stream=personal", "headers": [(b"authorization", b"Bearer synthetic")]}
        with patch("apps.notifications.event_stream.authorize_personal_connection", return_value=(2, True)), \
             patch("apps.notifications.event_stream.next_personal_delivery", side_effect=[timezone.now() + timedelta(milliseconds=100), None]), \
             patch("apps.notifications.event_stream.Redis.from_url", return_value=broker):
            task = asyncio.create_task(AnnouncementEvents()(scope, incoming.get, outgoing.put))
            try:
                self.assertEqual((await asyncio.wait_for(outgoing.get(), 2))["status"], 200)
                self.assertIn(b"event: ready", (await asyncio.wait_for(outgoing.get(), 2))["body"])
                self.assertEqual((await asyncio.wait_for(outgoing.get(), 2))["body"], b"event: changed\ndata: {}\n\n")
            finally:
                await incoming.put({"type": "http.disconnect"})
                await asyncio.wait_for(task, 2)


class MedicalTopicVisibilityTests(TestCase):
    @classmethod
    def setUpTestData(cls):
        from apps.medical.tests_role_access import MedicalRoleAccessTests
        MedicalRoleAccessTests.setUpTestData.__func__(cls)

    def test_topics_follow_source_permissions_without_requiring_demographics(self):
        from apps.businesses.models import RolePermission
        from apps.medical.notification_sources import MedicalNotificationSource
        topics = lambda: MedicalNotificationSource.available_categories(self.doctor, self.business)
        self.assertEqual(topics(), ["reception"])
        RolePermission.objects.create(business_role=self.role, resource="medical_participation", action="view", scope="own", is_allowed=True)
        self.assertEqual(topics(), ["reception", "participation"])

    def test_reception_and_assistant_do_not_inherit_doctor_topics(self):
        from apps.businesses.models import RolePermission
        from apps.medical.notification_sources import MedicalNotificationSource
        topics = lambda: MedicalNotificationSource.available_categories(self.doctor, self.business)
        self.assignment.kind = "assistant"; self.assignment.save(update_fields=["kind"])
        self.assertEqual(topics(), ["participation"])
        self.assignment.kind = "reception"; self.assignment.save(update_fields=["kind"])
        self.assertEqual(topics(), [])
        RolePermission.objects.create(business_role=self.role, resource="medical_patients", action="view", scope="business", is_allowed=True)
        self.assertEqual(topics(), ["reception"])
        self.member.is_active = False; self.member.save(update_fields=["is_active"])
        self.assertEqual(topics(), [])
