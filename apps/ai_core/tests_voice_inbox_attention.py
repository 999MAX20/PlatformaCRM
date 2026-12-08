from datetime import timedelta
from unittest.mock import patch

from django.test import TestCase, override_settings
from django.utils import timezone
from rest_framework.test import APIClient

from apps.accounts.models import User, UserPreference
from apps.activities.models import ActivityEvent
from apps.activities.taxonomy import ActivityEvents
from apps.ai_core.conversation_access import create_voice_conversation
from apps.bots.models import Bot, BotConversation, BotMessage
from apps.branches.models import Branch, BranchAccess
from apps.businesses.models import BusinessMember, BusinessRole
from apps.businesses.profiles import create_profiled_business
from apps.clients.models import Client
from apps.medical.models import MedicalRoleAssignment
from apps.scheduling.models import Appointment
from apps.services.models import Service


QUESTION = "Что требует моего внимания?"
METRICS = ("unread", "handoff_required", "unread_sla_overdue", "handoff_sla_overdue")


def set_fixture_scope(member, resource, scope):
    member.crm_access[resource] = {"view": scope}
    member.save(update_fields=["crm_access"])


def seed_attention_clinic(suffix, password=None):
    owner = User.objects.create_user(username=f"owner-{suffix}", email=f"owner-{suffix}@example.test", password=password)
    reception = User.objects.create_user(username=f"reception-{suffix}", email=f"reception-{suffix}@example.test",
                                         password=password, role=User.Roles.BUSINESS_OPERATOR)
    business = create_profiled_business(owner=owner, business_type="dentistry", timezone="Asia/Qyzylorda",
                                        name=f"Учебная стоматология {suffix}", slug=f"inbox-{suffix}")
    north = Branch.objects.create(business=business, name="Северный филиал")
    south = Branch.objects.create(business=business, name="Южный филиал")
    role = BusinessRole.objects.create(business=business, name="Ресепшен северного филиала")
    member = BusinessMember.objects.create(business=business, user=reception, role="operator", business_role=role,
        crm_access={"ai_assistant": {"view": "business", "suggest": "business"},
                    "conversations": {"view": "business"}})
    grant = BranchAccess.objects.create(member=member)
    grant.branches.add(north)
    MedicalRoleAssignment.objects.create(member=member, business_role=role, kind="reception", granted_by=owner).branches.add(north)

    north_bot = Bot.objects.create(business=business, name="Агент Севера", settings_json={"branch_ids": [north.pk]})
    south_bot = Bot.objects.create(business=business, name="Агент Юга", settings_json={"branch_ids": [south.pk]})
    shared_bot = Bot.objects.create(business=business, name="Общий агент", settings_json={"branch_ids": [north.pk, south.pk]})
    unscoped_bot = Bot.objects.create(business=business, name="Агент без филиала")
    now = timezone.now()

    def conversation(agent, name, *, unread=0, handoff=False, minutes=5, status="open", archived=False):
        dialogue = BotConversation.objects.create(
            business=business, bot=agent, channel="website", external_user_id=f"Учебный диалог {name}",
            assigned_to=reception, status=status, unread_count=unread, handoff_required=handoff, is_archived=archived,
            last_inbound_at=now - timedelta(minutes=minutes), last_message_at=now - timedelta(minutes=minutes),
        )
        BotMessage.objects.create(conversation=dialogue, direction="inbound", text=f"Проверка перехода: {name}")
        return dialogue

    north_handoff = conversation(north_bot, "Север · передача", unread=2, handoff=True, minutes=45)
    north_unread = conversation(north_bot, "Север · новое", unread=1)
    south_handoff = conversation(south_bot, "Юг · передача", handoff=True, minutes=20)
    shared = conversation(shared_bot, "Общий · передача", handoff=True)
    unknown = conversation(unscoped_bot, "Без филиала · новое", unread=1)
    closed = conversation(north_bot, "Север · закрыт", unread=5, handoff=True, minutes=90, status="closed")
    archived = conversation(north_bot, "Север · архив", unread=4, handoff=True, minutes=70, archived=True)
    conversation(north_bot, "Север · прочитан")
    return business, owner, reception, grant, {
        "north_handoff": north_handoff.pk, "north_unread": north_unread.pk, "south_handoff": south_handoff.pk,
        "shared": shared.pk, "unknown": unknown.pk, "closed": closed.pk, "archived": archived.pk,
    }


@override_settings(AI_PROVIDER="mock", AI_ENABLED=True, VOICE_INPUT_ENABLED=True, AI_QUEUE_LIVE_REQUESTS=False,
                   DENTAL_MEDICAL_RELEASE_ENABLED=True)
class VoiceInboxAttentionTests(TestCase):
    def setUp(self):
        self.business, self.owner, self.reception, self.grant, self.dialogues = seed_attention_clinic("main")
        self.foreign, _, _, _, self.foreign_dialogues = seed_attention_clinic("foreign")
        self.api = APIClient()

    def ask(self, thread, key, message=QUESTION):
        response = self.api.post(f"/api/ai/conversations/{thread.pk}/turns/",
                                 {"message": message, "idempotency_key": key}, format="json")
        self.assertEqual(response.status_code, 200, response.data)
        self.assertEqual(response.data["status"], "completed", response.data)
        return response.data

    def test_morning_brief_uses_yesterdays_real_events_and_current_inbox_scope(self):
        from datetime import datetime, time
        from apps.scheduling.availability import business_zone

        zone = business_zone(self.business)
        day = timezone.localdate(timezone.now(), zone) - timedelta(days=1)
        at = datetime.combine(day, time(12), tzinfo=zone)
        for business, pk in ((self.business, self.dialogues["north_handoff"]),
                             (self.business, self.dialogues["south_handoff"]),
                             (self.foreign, self.foreign_dialogues["north_handoff"])):
            BotMessage.objects.filter(conversation_id=pk).update(created_at=at)
            BotMessage.objects.create(conversation_id=pk, direction="outbound", status="sent", sender_type="ai", sent_at=at)
            event = ActivityEvent.objects.create(business=business, entity_type="BotConversation", entity_id=str(pk),
                event_type=ActivityEvents.CONVERSATION_HANDOFF_REQUESTED)
            ActivityEvent.objects.filter(pk=event.pk).update(created_at=at)
            dialogue = BotConversation.objects.select_related("bot").get(pk=pk)
            appointment = Appointment.objects.create(business=business,
                branch_id=dialogue.bot.settings_json["branch_ids"][0], source_conversation=dialogue,
                client=Client.objects.create(business=business, full_name="Учебный пациент"),
                service=Service.objects.create(business=business, name="Учебная услуга"),
                start_at=at, end_at=at + timedelta(minutes=30))
            Appointment.objects.filter(pk=appointment.pk).update(created_at=at)
            for event in (ActivityEvents.APPOINTMENT_RESCHEDULED, ActivityEvents.APPOINTMENT_RESCHEDULED,
                          ActivityEvents.APPOINTMENT_CANCELLED):
                change = ActivityEvent.objects.create(business=business, entity_type="Appointment",
                    entity_id=str(appointment.pk), event_type=event)
                ActivityEvent.objects.filter(pk=change.pk).update(created_at=at)
        for actor, total in ((self.owner, 2), (self.reception, 1)):
            self.api.force_authenticate(actor)
            thread = create_voice_conversation(business=self.business, user=actor)
            with patch("apps.ai_core.conversation_preparation.route_turn") as route:
                result = self.ask(thread, "morning", "Утренняя сводка сообщений")
                route.assert_not_called()
            self.assertIn(f"Сводка сообщений за {day:%d.%m.%Y}", result["response"])
            self.assertIn(f"Диалогов с входящими: {total} · С ответами ботов: {total} · С передачей оператору: {total}", result["response"])
            if actor == self.owner:
                self.assertIn("Записи из диалогов: создано 2, перенесено 2, отменено 2", result["response"])
            else:
                self.assertNotIn("Записи из диалогов", result["response"])
            self.assertEqual(len([source for source in result["sources"] if source.get("inbox_conversation_id")]), total)
        set_fixture_scope(self.grant.member, "appointments", "business")
        allowed = self.ask(thread, "morning-with-appointments", "Утренняя сводка Inbox")
        self.assertIn("Записи из диалогов: создано 1, перенесено 1, отменено 1", allowed["response"])
        self.grant.branches.clear()
        history = self.api.get(f"/api/ai/conversations/{thread.pk}/").data["turns"][-1]
        self.assertTrue(history["redacted"])
        self.assertEqual(history["sources"], [])

    def test_localized_aliases_and_saved_system_copy(self):
        self.api.force_authenticate(self.owner)
        thread = create_voice_conversation(business=self.business, user=self.owner)
        for language, message, label in (
            ("ru", "Покажи сводку сообщений", "Открыть сообщения"),
            ("ru", "Покажи сводку Inbox", "Открыть сообщения"),
            ("kk", "Хабарламалар қорытындысын көрсетіңіз", "Хабарламаларды ашу"),
            ("kk", "Хабарламалардың таңғы қорытындысы", "Хабарламаларды ашу"),
            ("en", "Show Inbox summary", "Open the Inbox queue"),
        ):
            with self.subTest(language=language, message=message):
                UserPreference.objects.update_or_create(user=self.owner, defaults={"language": language})
                with patch("apps.ai_core.conversation_preparation.route_turn") as route:
                    result = self.ask(thread, message, message)
                    route.assert_not_called()
                self.assertEqual(result["sources"][-1]["label"], label)
        UserPreference.objects.update_or_create(user=self.owner, defaults={"language": "ru"})
        result = self.ask(thread, "legacy-copy", "Утренняя сводка Inbox")
        turn = thread.turns.get(pk=result["id"])
        old_response = turn.response.replace("Сводка сообщений за", "Inbox за", 1)
        sources = [*turn.sources_json[:-1], {**turn.sources_json[-1], "label": "Открыть очередь Inbox"}]
        thread.turns.filter(pk=turn.pk).update(response=old_response, sources_json=sources)
        history = self.api.get(f"/api/ai/conversations/{thread.pk}/").data["turns"][-1]
        self.assertEqual(history["message"], "Утренняя сводка Inbox")
        self.assertEqual(history["response"], result["response"])
        self.assertEqual(history["sources"][-1]["label"], "Открыть сообщения")

    def test_two_branch_counts_match_inbox_and_links_open_permitted_dialogues(self):
        expected = {
            self.owner: ((3, 3, 1, 2), {"north_handoff", "north_unread", "south_handoff", "shared", "unknown"}),
            self.reception: ((2, 1, 1, 1), {"north_handoff", "north_unread"}),
        }
        for actor, (metrics, names) in expected.items():
            with self.subTest(actor=actor.email):
                self.api.force_authenticate(actor)
                thread = create_voice_conversation(business=self.business, user=actor)
                before = list(BotConversation.objects.order_by("pk").values())
                with patch("apps.ai_core.conversation_preparation.route_turn") as route:
                    result = self.ask(thread, "snapshot")
                    route.assert_not_called()
                self.assertEqual(list(BotConversation.objects.order_by("pk").values()), before)
                inbox = self.api.get("/api/inbox/conversations/summary/", {"business": self.business.pk})
                self.assertEqual(inbox.status_code, 200, inbox.data)
                self.assertEqual(tuple(inbox.data[key] for key in METRICS), metrics)
                unread, handoff, unread_overdue, handoff_overdue = metrics
                self.assertEqual(result["response"], f"Непрочитанные диалоги: {unread} (просрочено: {unread_overdue}).\n"
                                 f"Нужен оператор: {handoff} (просрочено: {handoff_overdue}).")
                links = [s["inbox_conversation_id"] for s in result["sources"] if "inbox_conversation_id" in s]
                self.assertEqual(set(links), {self.dialogues[name] for name in names})
                self.assertEqual(links[0], self.dialogues["north_handoff"])
                for pk in links:
                    self.assertEqual(self.api.get(f"/api/inbox/conversations/{pk}/").data["id"], pk)
                self.assertEqual(self.api.get(f"/api/inbox/conversations/{self.foreign_dialogues['north_handoff']}/").status_code, 404)
        for inaccessible in ("south_handoff", "shared", "unknown"):
            self.assertEqual(self.api.get(f"/api/inbox/conversations/{self.dialogues[inaccessible]}/").status_code, 404)

    def test_close_refreshes_counts_and_revocation_hides_previous_links(self):
        thread = create_voice_conversation(business=self.business, user=self.reception)
        self.api.force_authenticate(self.reception)
        self.ask(thread, "before-close")
        self.api.force_authenticate(self.owner)
        pk = self.dialogues["north_handoff"]
        response = self.api.post(f"/api/inbox/conversations/{pk}/close/", {"reason": "Учебная проверка"}, format="json")
        self.assertEqual(response.status_code, 200, response.data)
        self.api.force_authenticate(self.reception)
        history = f"/api/ai/conversations/{thread.pk}/"
        self.assertTrue(self.api.get(history).data["turns"][-1]["redacted"])
        updated = self.ask(thread, "after-close")
        self.assertIn("Непрочитанные диалоги: 1", updated["response"])
        self.assertIn("Нужен оператор: 0", updated["response"])
        self.assertFalse(any(s.get("inbox_conversation_id") == pk for s in updated["sources"]))

        self.grant.branches.clear()
        old = self.api.get(history).data["turns"][-1]
        self.assertTrue(old["redacted"])
        self.assertEqual((old["response"], old["sources"]), ("", []))
        empty = self.ask(thread, "empty")
        self.assertIn("нет непрочитанных", empty["response"])
        self.assertEqual([s["id"] for s in empty["sources"]], ["inbox:attention"])

        set_fixture_scope(self.grant.member, "conversations", "none")
        denied = self.ask(thread, "denied")
        self.assertIn("недоступна", denied["response"])
        self.assertEqual(denied["sources"], [])
