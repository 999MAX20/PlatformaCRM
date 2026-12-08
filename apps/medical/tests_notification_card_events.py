from django.test import TestCase, override_settings

from apps.notifications.models import Notification
from .tests_patient_services import key
from .tests_reception_contacts import ReceptionContactTests
from .tests_participation_notifications import ParticipationNotificationTests
from .tests_assistant_notifications import AssistantNotificationTests


@override_settings(MEDICAL_DATA_KEYS={"test": key(7)}, MEDICAL_DATA_ACTIVE_KEY_ID="test", MEDICAL_IDENTITY_INDEX_KEY=key(8))
class ReceptionCardHistoryTests(TestCase):
    setUpTestData = classmethod(ReceptionContactTests.setUpTestData.__func__)
    request = ReceptionContactTests.request
    claim = ReceptionContactTests.claim
    contact = ReceptionContactTests.contact
    setUp = ReceptionContactTests.setUp

    def test_event_identity_is_immutable_across_contacts_and_reopen(self):
        self.assertTrue(Notification.objects.filter(event_code="reception-claimed").exists())
        self.item, _ = self.contact(action="no_answer")
        old_ids = list(Notification.objects.filter(event_code="reception-no-answer").values_list("pk", flat=True))
        self.assertTrue(old_ids)
        self.item, _ = self.contact(action="contacted")
        self.assertTrue(Notification.objects.filter(event_code="reception-contact").exists())
        self.item, _ = self.contact(action="declined")
        self.assertTrue(Notification.objects.filter(event_code="reception-declined").exists())
        self.item, _ = self.contact(action="reopen")
        self.assertTrue(Notification.objects.filter(event_code="reception-reopened").exists())
        self.assertEqual(set(Notification.objects.filter(pk__in=old_ids).values_list("event_code", flat=True)), {"reception-no-answer"})


@override_settings(MEDICAL_DATA_KEYS={"test": key(7)}, MEDICAL_DATA_ACTIVE_KEY_ID="test", MEDICAL_IDENTITY_INDEX_KEY=key(8))
class ParticipationCardIdentityTests(TestCase):
    setUpTestData = classmethod(ParticipationNotificationTests.setUpTestData.__func__)
    propose = ParticipationNotificationTests.propose
    respond = ParticipationNotificationTests.respond

    def test_proposal_and_response_keep_distinct_identity_and_recipients(self):
        item, _ = self.propose()
        notice = Notification.objects.get()
        self.assertEqual((notice.event_code, notice.recipient_id), ("participation-invited", self.recipient.pk))
        self.respond(item)
        self.assertEqual(Notification.objects.get(event_code="participation-accepted").recipient_id, self.doctor.pk)
        notice.refresh_from_db()
        self.assertEqual(notice.event_code, "participation-invited")


@override_settings(MEDICAL_DATA_KEYS={"test": key(7)}, MEDICAL_DATA_ACTIVE_KEY_ID="test", MEDICAL_IDENTITY_INDEX_KEY=key(8))
class AssistantCardIdentityTests(TestCase):
    setUpTestData = classmethod(AssistantNotificationTests.setUpTestData.__func__)
    invite = AssistantNotificationTests.invite

    def test_assistant_invitation_is_typed_and_retry_does_not_duplicate(self):
        self.invite()
        self.invite()
        notice = Notification.objects.get()
        self.assertEqual((notice.event_code, notice.recipient_id), ("assistant-invited", self.assistant.pk))
