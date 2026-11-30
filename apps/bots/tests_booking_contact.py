import json
from datetime import time
from unittest.mock import patch

from django.test import TestCase, override_settings
from django.utils import timezone

from apps.accounts.models import User
from apps.ai_core.conversation_memory import inbox_memory
from apps.bots.models import BotMessage
from apps.bots.runtime_configuration import agent_runtime_fingerprint
from apps.bots import tests_automatic_booking as booking_fixtures
from apps.branches.tests_legacy_fixtures import ensure_legacy_initial_location
from apps.businesses.models import BusinessCapability, BusinessMember, BusinessRole, RolePermission
from apps.clients.models import Client
from apps.conversations.auto_pipeline import maybe_run_auto_pipeline
from apps.conversations.booking import store_offered_slots
from apps.integrations.whatsapp import _save_parsed_inbound_message
from apps.medical.identity_crypto import decrypt_medical_value
from apps.medical.models import MedicalRoleAssignment, PatientProfile
from apps.medical.tests_patient_services import key
from apps.scheduling.models import Appointment, WorkingHours


@override_settings(MEDICAL_DATA_KEYS={"test": key(7)}, MEDICAL_DATA_ACTIVE_KEY_ID="test",
                   MEDICAL_IDENTITY_INDEX_KEY=key(8))
class BookingContactTests(TestCase):
    def setUp(self):
        booking_fixtures.AutomaticBookingTests.setUp(self)
        self.conversation.client = self.conversation.lead = None
        self.conversation.channel = self.channel.channel = "whatsapp"
        self.conversation.external_user_id = "77000000009"
        self.conversation.save()
        self.channel.config_json = {"provider_mode": "ycloud", "connection_verified": True}
        self.channel.save()
        self.bot.settings_json = {"_automatic_actor_id": self.business.owner_id,
            "booking_contact_fields": ["full_name", "phone", "date_of_birth", "sex"],
            "auto_crm_pipeline": {"mode": "customer_actions", "enabled": True, "auto_send_reply": True,
                "creation_policy": "automatic", "appointment_creation_policy": "automatic", "create_appointment": True}}
        self.bot.save()
        self.branch = ensure_legacy_initial_location(self.business)
        WorkingHours.objects.create(business=self.business, weekday=self.start.weekday(), start_time=time(9), end_time=time(18))
        self.slot.update(branch_id=self.branch.pk, branch_name=self.branch.name, branch_address=self.branch.address)
        store_offered_slots(conversation=self.conversation, scheduling_context={"next_available_slots": [self.slot]},
                            runtime_fingerprint=agent_runtime_fingerprint(self.conversation), offer_message_id=self.offer.pk)

    def give_patient_permission(self):
        self.business.business_type = "dentistry"
        self.business.profile_key = "dentistry"
        self.business.profile_version = 2
        self.business.profile_assigned_at = timezone.now()
        self.business.save(update_fields=["business_type", "profile_key", "profile_version", "profile_assigned_at"])
        for module in ("medical_records", "appointments", "clients", "inbox", "ai"):
            BusinessCapability.objects.update_or_create(business=self.business, module_key=module, defaults={"is_enabled": True})
        member, _ = BusinessMember.objects.get_or_create(business=self.business, user=self.business.owner, defaults={"role": "owner"})
        role = BusinessRole.objects.create(business=self.business, name="Test medical reception")
        RolePermission.objects.create(business_role=role, resource="medical_patients", action="create", scope="business")
        MedicalRoleAssignment.objects.create(member=member, business_role=role, kind="reception", all_branches=True,
            granted_by=User.objects.create_user(username="test-medical-grant"))
        self.conversation.refresh_from_db()
        store_offered_slots(conversation=self.conversation, scheduling_context={"next_available_slots": [self.slot]},
                            runtime_fingerprint=agent_runtime_fingerprint(self.conversation), offer_message_id=self.offer.pk)

    def handle(self, text):
        decisions = []

        def run(**kwargs):
            decisions.append(maybe_run_auto_pipeline(**kwargs))
            return decisions[-1]

        with patch("apps.conversations.auto_pipeline.qualify_conversation") as qualify, \
             patch("apps.bots.inbox_service.send_outbound_message", return_value=None), \
             patch("apps.integrations.whatsapp.maybe_run_auto_pipeline", side_effect=run):
            _, message = _save_parsed_inbound_message(self.channel, {"text": text}, {
                "sender_id": self.conversation.external_user_id, "text": text,
                "message_id": f"test-inbound-{self.conversation.messages.count()}",
            })
        qualify.assert_not_called()
        self.conversation.refresh_from_db()
        if message.payload_json.get("booking_contact_input"):
            self.assertNotIn(text, message.text)
            self.assertNotIn(text, str(message.payload_json))
        return decisions[-1]

    def test_new_client_requires_valid_data_then_creates_one_encrypted_profile_and_booking(self):
        self.give_patient_permission()
        self.assertEqual(self.handle("1 вариант подходит").status, "needs_intake")
        self.assertEqual(self.handle("Петров Иван\n31.02.2000\nмужской").status, "needs_intake")
        self.assertFalse(Appointment.objects.exists())
        self.assertFalse(Client.objects.filter(normalized_phone="77000000009").exists())
        result = self.handle("Петров Иван\n15.02.2000\nмужской")
        self.assertEqual(result.status, "booked", self.conversation.metadata_json.get("auto_booking"))
        client = Client.objects.get(normalized_phone="77000000009")
        self.assertEqual(client.full_name, "Петров Иван")
        profile = PatientProfile.objects.get(client=client)
        self.assertEqual(profile.identity_status, "unverified")
        details = json.loads(decrypt_medical_value(profile.demographics_encrypted, business_id=self.business.pk,
            subject_id=client.pk, purpose="demographics"))
        self.assertEqual(details, {"first_name": "Иван", "last_name": "Петров", "date_of_birth": "2000-02-15", "sex": "male"})
        self.assertEqual(Appointment.objects.get(source_conversation=self.conversation).client, client)
        self.assertNotIn("15.02.2000", str(inbox_memory(conversation=self.conversation)))

    def test_missing_medical_authority_stops_before_requesting_data(self):
        self.assertEqual(self.handle("1 вариант подходит").status, "needs_review")
        self.assertFalse(Appointment.objects.exists())
        self.assertFalse(PatientProfile.objects.exists())

    def test_name_only_setting_requires_first_and_last_name_before_releasing_booking(self):
        self.bot.settings_json["booking_contact_fields"] = ["full_name"]
        self.bot.save(update_fields=["settings_json", "updated_at"])
        self.conversation.refresh_from_db()
        store_offered_slots(conversation=self.conversation, scheduling_context={"next_available_slots": [self.slot]},
                            runtime_fingerprint=agent_runtime_fingerprint(self.conversation), offer_message_id=self.offer.pk)
        self.assertEqual(self.handle("1 вариант подходит").status, "needs_intake")
        self.assertEqual(self.handle("Иван").status, "needs_intake")
        self.assertFalse(Appointment.objects.exists())
        self.assertEqual(self.handle("Петров Иван").status, "booked")
        visit = Appointment.objects.get(source_conversation=self.conversation)
        self.assertEqual(visit.client.full_name, "Петров Иван")
        self.assertEqual(visit.client.whatsapp_id, self.conversation.external_user_id)
        self.assertFalse(PatientProfile.objects.exists())

    @override_settings(YCLOUD_ENABLED=True, YCLOUD_API_KEY="fake", YCLOUD_WEBHOOK_SECRET="fake",
        YCLOUD_VISIT_CONFIRMATION_TEMPLATES={"test-waba": {"name": "confirm_visit", "language": "ru"}})
    def test_ycloud_confirmation_default_requires_name_without_explicit_contact_settings(self):
        from apps.conversations.booking_contact import intake_fields
        from apps.integrations.ycloud.models import YCloudConnection

        self.bot.settings_json.pop("booking_contact_fields")
        self.bot.save(update_fields=["settings_json", "updated_at"])
        self.channel.config_json["setup_revision"] = "test"
        self.channel.save(update_fields=["config_json", "updated_at"])
        YCloudConnection.objects.create(channel=self.channel, initiated_by=self.business.owner,
            setup_revision="test", status="connected", expires_at=timezone.now(), waba_id="test-waba",
            phone_id="test-phone", phone_number="+77010000000")
        self.conversation.refresh_from_db()
        self.assertEqual(intake_fields(self.conversation), ("full_name",))

    def test_returning_contact_books_without_asking_or_overwriting_details(self):
        self.client.phone = "+7 (700) 000-00-09"
        self.client.save(update_fields=["phone"])
        result = self.handle("1 вариант подходит")
        self.assertEqual(result.status, "booked", self.conversation.metadata_json.get("auto_booking"))
        self.assertEqual(Appointment.objects.get(source_conversation=self.conversation).client, self.client)
        self.assertFalse(PatientProfile.objects.exists())

    def test_busy_slot_rolls_back_new_client_and_patient(self):
        self.give_patient_permission()
        self.assertEqual(self.handle("1 вариант подходит").status, "needs_intake")
        Appointment.objects.create(business=self.business, client=self.client, service=self.service,
            resource=self.resource, branch=self.branch, start_at=self.start, end_at=self.start + timezone.timedelta(minutes=30))
        self.assertEqual(self.handle("Петров Иван\n15.02.2000\nмужской").status, "needs_review")
        self.assertEqual(Appointment.objects.count(), 1)
        self.assertFalse(Client.objects.filter(normalized_phone="77000000009").exists())
        self.assertFalse(PatientProfile.objects.exists())
