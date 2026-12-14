from datetime import datetime, time, timedelta
from unittest.mock import patch

from django.test import TestCase, override_settings
from django.utils import timezone
from rest_framework.test import APIClient

from apps.accounts.models import UserPreference
from apps.ai_core.models import ApprovalRequest
from apps.ai_core.tests_voice_inbox_attention import seed_attention_clinic
from apps.bots.models import BotConversation, BotMessage
from apps.clients.models import Client
from apps.scheduling.availability import business_zone
from apps.scheduling.models import Appointment
from apps.services.models import Service
from apps.tasks.models import Task


REQUEST = "Покажи неподтверждённые приёмы на завтра, открой первый диалог и подготовь задачу перезвонить до 11:00"
SPOKEN_RU = "Покажи неподтверждённые приёмы на завтра, открой первый диалог и подготовь задачу перезвонить до одиннадцати утра"
SPOKEN_KK = "Ертеңгі расталмаған қабылдауларды көрсет. Бірінші диалогты аш. Сағат он бірге дейін қайта қоңырау шалу тапсырмасын дайында."
MISRECOGNIZED_KK = "ертегі расталмаған қабылдауларды көрсет бірінші диалогты аш сағат өмірге дейін қайта қоңырау шалу тапсырмасын дайында"


def seed_callback_clinic(suffix, password=None):
    business, _, actor, grant, dialogues = seed_attention_clinic(suffix, password)
    member = grant.member
    member.crm_access = {
        "dashboard": {"view": "business"}, "appointments": {"view": "business"},
        "conversations": {"view": "business", "update": "business"}, "clients": {"view": "business"},
        "ai_assistant": {"view": "business", "suggest": "business"},
        "ai_pipeline": {"approve": "business", "execute": "business"},
        "tasks": {"view": "own", "create": "own", "update": "own", "assign": "business"},
    }
    member.save(update_fields=["crm_access"])
    north = business.branches.get(name="Северный филиал")
    south = business.branches.get(name="Южный филиал")
    zone = business_zone(business)
    today = timezone.localdate(timezone=zone)
    tomorrow = today + timedelta(days=1)
    service = Service.objects.create(business=business, name="Учебный осмотр", duration_minutes=30)

    def visit(label, branch, day, hour, status, dialogue=None):
        client = Client.objects.create(business=business, full_name=f"Учебный пациент {label}")
        if dialogue:
            BotConversation.objects.filter(pk=dialogue).update(client=client)
            BotMessage.objects.create(conversation_id=dialogue, direction="inbound", text=f"Учебный диалог {label}")
        start = datetime.combine(day, time(hour), tzinfo=zone)
        return Appointment.objects.create(business=business, branch=branch, client=client, service=service,
            start_at=start, end_at=start + timedelta(minutes=30), status=status, source_conversation_id=dialogue)

    first = visit("первый", north, tomorrow, 9, "created", dialogues["north_handoff"])
    later = visit("второй", north, tomorrow, 10, "rescheduled", dialogues["north_unread"])
    hidden = visit("другой филиал", south, tomorrow, 8, "created", dialogues["south_handoff"])
    visit("подтверждённый", north, tomorrow, 8, "confirmed")
    visit("сегодня", north, today, 12, "created")
    visit("отменённый", north, tomorrow, 7, "cancelled")
    return business, actor, member, first, later, hidden, datetime.combine(tomorrow, time(11), tzinfo=zone)


@override_settings(AI_PROVIDER="mock", AI_ENABLED=True, VOICE_INPUT_ENABLED=True, AI_QUEUE_LIVE_REQUESTS=False,
                   DENTAL_MEDICAL_RELEASE_ENABLED=True)
class FormyCallbackTests(TestCase):
    @classmethod
    def setUpTestData(cls):
        cls.business, cls.actor, cls.member, cls.first, cls.later, cls.hidden, cls.deadline = seed_callback_clinic("callback")

    def setUp(self):
        self.api = APIClient()
        self.api.force_authenticate(self.actor)
        created = self.api.post("/api/ai/conversations/", {"business": self.business.id, "kind": "voice"}, format="json")
        self.assertEqual(created.status_code, 201, created.data)
        self.root = f"/api/ai/conversations/{created.data['id']}/turns/"

    def ask(self, message=REQUEST, key="callback"):
        with patch("apps.ai_core.services.generate_text") as provider:
            response = self.api.post(self.root, {"message": message, "origin": "voice", "execution": "direct",
                "idempotency_key": key}, format="json")
        self.assertEqual(response.status_code, 200, response.data)
        provider.assert_not_called()
        return response.data

    def confirm(self, turn, *, fingerprint=None):
        action, = turn["actions"]
        return self.api.post(f"{self.root}{turn['id']}/confirm/", {
            "expected_revision": turn["sequence"], "actions": [{"id": action["id"],
                "fingerprint": fingerprint or action["fingerprint"]}]}, format="json")

    def test_first_scoped_visit_previews_exactly_one_task_and_replay_writes_once(self):
        turn = self.ask()
        self.assertEqual(turn["status"], "awaiting_confirmation", turn)
        report = turn["callback_workflow"]
        self.assertEqual(report["total"], 2)
        self.assertEqual([visit["id"] for visit in report["visits"]], [self.first.pk, self.later.pk])
        self.assertEqual(report["conversation_id"], self.first.source_conversation_id)
        self.assertFalse(Task.objects.exists())
        self.assertFalse(ApprovalRequest.objects.exists())
        mismatch = self.confirm(turn, fingerprint="0" * 64)
        self.assertEqual(mismatch.status_code, 409, mismatch.data)
        self.assertFalse(Task.objects.exists())
        confirmed = self.confirm(turn)
        self.assertEqual(confirmed.status_code, 200, confirmed.data)
        self.assertEqual(confirmed.data["status"], "completed", confirmed.data)
        saved = Task.objects.get()
        self.assertEqual((saved.appointment_id, saved.conversation_id, saved.assignee_id, saved.due_at),
            (self.first.pk, self.first.source_conversation_id, self.actor.pk, self.deadline))
        repeated = self.confirm(turn)
        self.assertEqual(repeated.status_code, 200, repeated.data)
        self.assertEqual(repeated.data["actions"][0]["output_json"]["entity_id"], saved.pk)
        self.assertEqual(Task.objects.count(), 1)
        self.assertEqual(ApprovalRequest.objects.count(), 1)
        self.first.refresh_from_db()
        self.assertEqual(self.first.status, "created")

    def move_second_before_first(self):
        Appointment.objects.filter(pk=self.later.pk).update(
            start_at=self.first.start_at - timedelta(hours=1),
            end_at=self.first.start_at - timedelta(minutes=30))

    def test_reordered_selection_fails_before_any_write(self):
        proposal = self.ask()
        self.move_second_before_first()
        self.assertEqual(self.confirm(proposal).status_code, 409)
        self.assertFalse(Task.objects.exists())
        self.assertFalse(ApprovalRequest.objects.exists())

    def test_reordered_after_commit_keeps_authorized_receipt_and_replay(self):
        proposal = self.ask()
        self.assertEqual(self.confirm(proposal).status_code, 200)
        self.move_second_before_first()
        history = self.api.get(self.root.removesuffix("turns/")).data["turns"][0]
        for receipt in (history, self.confirm(proposal).data):
            self.assertFalse(receipt["redacted"])
            self.assertIsNone(receipt["callback_workflow"])
            self.assertEqual(receipt["status"], "completed")
            self.assertEqual(len(receipt["actions"]), 1)
        self.assertEqual(Task.objects.get().appointment, self.first)
        self.assertEqual(ApprovalRequest.objects.count(), 1)
        BotConversation.objects.filter(pk=self.first.source_conversation_id).update(is_archived=True)
        self.assertTrue(self.api.get(self.root.removesuffix("turns/")).data["turns"][0]["redacted"])

    def test_inaccessible_dialog_never_uses_second_appointment(self):
        dialogue = BotConversation.objects.get(pk=self.first.source_conversation_id)
        dialogue.bot.settings_json = {"branch_ids": [self.hidden.branch_id]}
        dialogue.bot.save(update_fields=["settings_json"])
        turn = self.ask()
        self.assertEqual(turn["status"], "completed", turn)
        self.assertIsNone(turn["callback_workflow"]["conversation_id"])
        self.assertEqual(turn["actions"], [])
        self.assertFalse(Task.objects.exists())

    def test_changed_link_blocks_a_previously_reviewed_task(self):
        turn = self.ask()
        Appointment.objects.filter(pk=self.first.pk).update(source_conversation=None)
        rejected = self.confirm(turn)
        self.assertEqual(rejected.status_code, 403, rejected.data)
        self.assertFalse(Task.objects.exists())
        self.assertFalse(ApprovalRequest.objects.exists())

    def test_discard_creates_no_task(self):
        turn = self.ask()
        cancelled = self.api.post(f"{self.root}{turn['id']}/cancel/")
        self.assertEqual(cancelled.status_code, 200, cancelled.data)
        self.assertEqual(cancelled.data["status"], "cancelled")
        self.assertFalse(Task.objects.exists())

    def test_conversational_time_and_correction_are_still_only_proposals(self):
        for index, (text, clock) in enumerate([
            ("На завтра покажи, кто ещё не подтвердил запись. Открой чат с первым и напомни перезвонить до одиннадцати.", 11),
            (REQUEST.replace("диалог", "диалг"), 11),
            (SPOKEN_KK + " Жоқ, сағат 12:30-ға дейін.", 12),
            (REQUEST + ", нет, до 12:30", 12),
            (REQUEST.replace("до 11:00", "до утра"), None),
            (REQUEST.replace("на завтра", "на завтра 01.01.2025"), None),
        ]):
            item = self.ask(text, f"spoken-{index}")
            self.assertFalse(Task.objects.exists())
            if clock is None:
                self.assertEqual(item["status"], "clarifying")
                self.assertFalse(item["actions"])
            else:
                self.assertEqual(item["status"], "awaiting_confirmation")
                self.assertEqual(datetime.fromisoformat(item["actions"][0]["input_json"]["values"]["due_at"]),
                                 self.deadline + timedelta(minutes=90 if clock == 12 else 0))

    def test_spoken_russian_and_kazakh_deadlines_use_the_same_review_contract(self):
        for locale, phrase in (("ru", SPOKEN_RU), ("kk", SPOKEN_KK)):
            with self.subTest(locale=locale):
                UserPreference.objects.update_or_create(user=self.actor, defaults={"language": locale})
                self.actor.refresh_from_db()
                proposal = self.ask(phrase.translate(str.maketrans(".,", "  ")), locale)
                self.assertEqual(proposal["status"], "awaiting_confirmation", proposal)
                self.assertEqual(proposal["callback_workflow"]["conversation_id"], self.first.source_conversation_id)
                self.assertEqual(datetime.fromisoformat(proposal["actions"][0]["input_json"]["values"]["due_at"]), self.deadline)
                self.assertEqual(Task.objects.count(), 0)
        self.assertEqual(self.confirm(proposal).status_code, 200)
        self.assertEqual(Task.objects.get().title, "Қабылдау бойынша қайта қоңырау шалу")

    def test_live_kazakh_transcript_asks_for_explicit_deadline_before_opening_or_proposing(self):
        UserPreference.objects.update_or_create(user=self.actor, defaults={"language": "kk"})
        self.actor.refresh_from_db()
        unclear = self.ask(MISRECOGNIZED_KK, "kazakh-unclear")
        self.assertEqual(unclear["status"], "clarifying", unclear)
        self.assertIn("нақтылаңыз", unclear["response"])
        self.assertIsNone(unclear["callback_workflow"])
        self.assertEqual(unclear["actions"], [])
        self.assertFalse(Task.objects.exists())
        clarified = self.ask("Ертең 11:00", "kazakh-correction")
        self.assertEqual(clarified["status"], "awaiting_confirmation", clarified)
        self.assertEqual(clarified["callback_workflow"]["conversation_id"], self.first.source_conversation_id)
        self.assertFalse(Task.objects.exists())
        self.assertEqual(self.confirm(clarified).status_code, 200)
        task = Task.objects.get()
        self.assertEqual((task.appointment_id, task.conversation_id, task.due_at),
            (self.first.pk, self.first.source_conversation_id, self.deadline))
