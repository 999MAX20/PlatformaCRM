from datetime import timedelta

from django.test import TestCase

from apps.scheduling.models import Appointment, Resource
from apps.scheduling.tests_record_commands import RecordCommandTests


class RecordWorkspaceTests(TestCase):
    @classmethod
    def setUpTestData(cls):
        RecordCommandTests.setUpTestData.__func__(cls)
        cls.staff_member.crm_access = {"appointments": {"view": "own", "update": "own"}, "clients": {"view": "own"}}
        cls.staff_member.save(update_fields=["crm_access"])

    def setUp(self):
        RecordCommandTests.setUp(self)

    def record(self, **overrides):
        return Appointment.objects.create(business=self.business, client=self.client_record,
            service=self.service, resource=self.resource, start_at=self.start,
            end_at=self.start + timedelta(minutes=30), **overrides)

    def workspace(self, **params):
        return self.api.get("/api/appointments/workspace/", {"business": self.business.pk, **params})

    def test_my_practice_uses_linked_clinician_before_sorting_and_pagination(self):
        previous = self.record(status="completed")
        latest = self.record(status="completed", responsible_user=self.staff)
        other = self.record(status="completed", responsible_user=self.owner)
        other_resource = Resource.objects.create(business=self.business, name="Other", linked_user=self.staff)
        Appointment.objects.filter(pk=other.pk).update(resource=other_resource)
        self.record(status="confirmed")
        result = self.workspace(my_practice="true", workflow="completed", ordering="-start_at", page_size=1)
        self.assertEqual(result.status_code, 200, result.data)
        self.assertEqual(result.data["count"], 2)
        self.assertEqual([row["id"] for row in result.data["results"]], [latest.pk])
        self.assertEqual(self.workspace(my_practice="true", workflow="completed", ordering="-start_at",
            page_size=1, page=2).data["results"][0]["id"], previous.pk)

    def test_card_does_not_invent_legacy_links_or_mix_other_client_tasks(self):
        from apps.tasks.models import Task
        from apps.activities.models import ActivityEvent

        record = self.record()
        unrelated = self.record()
        own = Task.objects.create(business=self.business, client=self.client_record,
            appointment=record, title="Record task", created_by=self.owner)
        Task.objects.create(business=self.business, client=self.client_record,
            appointment=unrelated, title="Other record task", created_by=self.owner)
        ActivityEvent.objects.create(business=self.business, client=self.client_record,
            entity_type="Appointment", entity_id=str(unrelated.pk), event_type="updated", text="Other record")
        response = self.api.get(f"/api/appointments/{record.pk}/crm-card/")
        self.assertEqual(response.status_code, 200, response.data)
        self.assertIsNone(response.data["lead"])
        self.assertIsNone(response.data["deal"])
        self.assertEqual([task["id"] for task in response.data["tasks"]], [own.pk])
        self.assertEqual(response.data["meta"]["related_counts"]["tasks"], 1)
        self.assertNotIn("Other record", [event["text"] for event in response.data["timeline"]])

    def test_dental_appointment_history_projects_only_local_appointment_actor_names(self):
        from apps.accounts.models import User
        from apps.activities.models import ActivityEvent
        from apps.tasks.models import Task

        self.business.business_type = "dentistry"
        self.business.save(update_fields=["business_type"])
        record = self.record()
        other = User.objects.create_user(username="outside-actor", full_name="Outside actor")
        task = Task.objects.create(business=self.business, client=self.client_record, appointment=record, title="Follow-up")
        recorded = ActivityEvent.objects.create(business=self.business, client=self.client_record, entity_type="Appointment",
            entity_id=str(record.pk), event_type="appointment_no_show", actor=self.owner, metadata={"reason": "Synthetic reason"})
        foreign_actor = ActivityEvent.objects.create(business=self.business, client=self.client_record, entity_type="Appointment",
            entity_id=str(record.pk), event_type="appointment_confirmed", actor=other)
        task_history = ActivityEvent.objects.create(business=self.business, client=self.client_record, entity_type="Task",
            entity_id=str(task.pk), event_type="task_created", actor=self.owner)
        url = f"/api/appointments/{record.pk}/crm-card/"

        response = self.api.get(url)
        self.assertEqual(response.status_code, 200, response.data)
        timeline = {event["id"]: event for event in response.data["timeline"]}
        self.assertEqual(timeline[recorded.pk]["actor_name"], self.owner.full_name)
        self.assertEqual(timeline[recorded.pk]["metadata"]["reason"], "Synthetic reason")
        self.assertEqual(timeline[foreign_actor.pk]["actor_name"], "")
        self.assertEqual(timeline[task_history.pk]["actor_name"], "")
        self.api.force_authenticate(other)
        self.assertEqual(self.api.get(url).status_code, 404)

    def test_dental_booking_creator_is_exact_scoped_and_independent_of_timeline_limit(self):
        from apps.accounts.models import User
        from apps.activities.models import ActivityEvent
        from apps.activities.taxonomy import ActivityEvents
        from apps.core.models import AuditLog

        self.business.business_type = "dentistry"
        self.business.save(update_fields=["business_type"])
        self.owner.full_name = "Booking creator"
        self.owner.save(update_fields=["full_name"])
        record = self.record()
        other = self.record()
        foreign_actor = User.objects.create_user(username="outside-booking-creator", full_name="Outside creator")

        def event(appointment, actor, event_type=ActivityEvents.APPOINTMENT_CREATED):
            return ActivityEvent(business=self.business, client=self.client_record, entity_type="Appointment",
                entity_id=str(appointment.pk), event_type=event_type, actor=actor)

        creation, *_ = ActivityEvent.objects.bulk_create([
            event(record, self.staff), event(other, self.owner),
            *[event(record, self.staff, ActivityEvents.APPOINTMENT_CONFIRMED) for _ in range(51)],
        ])
        AuditLog.objects.bulk_create([
            AuditLog(business=self.business, entity_type="Appointment", entity_id=str(appointment.pk),
                     action=AuditLog.Actions.CREATE, actor=actor)
            for appointment, actor in [(record, self.owner), (record, self.staff), (other, foreign_actor)]
        ])
        url = f"/api/appointments/{record.pk}/crm-card/"
        response = self.api.get(url)
        self.assertEqual(response.status_code, 200, response.data)
        self.assertEqual(response.data["appointment_creator_name"], "Booking creator")
        self.assertNotIn(creation.pk, [item["id"] for item in response.data["timeline"]])
        self.assertEqual(self.api.get(f"/api/appointments/{other.pk}/crm-card/").data["appointment_creator_name"], "")
        legacy = self.record()
        event(legacy, self.owner).save()
        self.assertEqual(self.api.get(f"/api/appointments/{legacy.pk}/crm-card/").data["appointment_creator_name"], "")
        self.api.force_authenticate(foreign_actor)
        self.assertEqual(self.api.get(url).status_code, 404)

    def test_pagination_and_pipeline_counts_are_not_page_totals(self):
        for _ in range(29):
            self.record()
        self.record(status="confirmed")
        self.record(status="rescheduled")
        self.record(status="completed")
        self.record(status="cancelled")
        self.record(status="no_show")
        self.record(is_archived=True)
        response = self.workspace(workflow="planned", page_size=10, page=2)
        self.assertEqual(response.status_code, 200, response.data)
        self.assertEqual(response.data["count"], 31)
        self.assertEqual(len(response.data["results"]), 10)
        self.assertEqual(response.data["summary"], {"planned": 31, "completed": 1, "cancelled": 1, "no_show": 1})
        ids = [row["id"] for row in response.data["results"]]
        self.assertEqual(ids, sorted(ids))

    def test_search_responsible_confirmation_and_reverse_order(self):
        first = self.record(responsible_user=self.owner, status="confirmed")
        last = self.record(responsible_user=self.owner, status="confirmed")
        self.record(responsible_user=self.staff)
        response = self.workspace(q="Client", responsible_user=self.owner.pk, confirmed="true", ordering="-start_at")
        self.assertEqual(response.status_code, 200, response.data)
        self.assertEqual([row["id"] for row in response.data["results"]], [last.pk, first.pk])
        self.assertEqual(response.data["summary"]["planned"], 2)
        self.assertEqual(self.workspace(q="not-found").data["count"], 0)

    def test_invalid_parameters_are_400_not_unfiltered_success(self):
        for params in ({"business": "bad"}, {"resource": "bad"}, {"responsible_user": -1},
                       {"workflow": "won"}, {"confirmed": "maybe"}, {"ordering": "client__phone"},
                       {"start_from": "bad"}, {"start_from": "2026-12-03", "start_to": "2026-12-02"},
                       {"page_size": 101}, {"page": 0}):
            with self.subTest(params=params):
                self.assertEqual(self.workspace(**params).status_code, 400)
        self.assertEqual(self.api.get("/api/appointments/workspace/").status_code, 400)

    def test_business_day_boundaries_and_current_object_scope(self):
        self.business.timezone = "Asia/Qyzylorda"
        self.business.save(update_fields=["timezone"])
        self.start = self.start.replace(hour=18)
        record = self.record()
        date = (self.start + timedelta(hours=5)).date()
        self.assertEqual(self.workspace(start_from=str(date), start_to=str(date + timedelta(days=1))).data["count"], 1)
        self.api.force_authenticate(self.staff)
        response = self.workspace()
        self.assertEqual(response.status_code, 200, response.data)
        self.assertEqual(response.data["count"], 0)
        self.assertEqual(sum(response.data["summary"].values()), 0)
        self.resource.linked_user = self.staff
        self.resource.save(update_fields=["linked_user"])
        self.assertEqual(self.workspace().data["results"][0]["id"], record.pk)

    def test_search_cannot_reveal_client_without_client_view(self):
        self.record()
        RecordCommandTests.set_staff_access(self, {"appointments": {"view": "business"}})
        self.api.force_authenticate(self.staff)
        self.assertEqual(self.workspace().data["count"], 1)
        response = self.workspace(q=self.client_record.full_name)
        self.assertEqual(response.data["count"], 0)
        self.assertEqual(sum(response.data["summary"].values()), 0)
        self.assertEqual(self.workspace(client=self.client_record.pk).data["count"], 0)

    def test_dental_personal_record_link_checks_branch_on_read_and_write(self):
        from apps.branches.models import Branch, BranchAccess

        self.business.business_type = "dentistry"
        self.business.save(update_fields=["business_type"])
        branch = Branch.objects.create(business=self.business, name="QA026 Astana")
        other = Branch.objects.create(business=self.business, name="QA026 Other")
        member = self.staff.business_memberships.get(business=self.business)
        grant, _ = BranchAccess.objects.get_or_create(member=member)
        grant.branches.set([branch])
        record = self.record(branch=branch, responsible_user=self.staff)
        other_record = self.record(branch=other, responsible_user=self.staff)
        self.api.force_authenticate(self.staff)
        self.assertEqual(self.workspace().data["count"], 0)
        self.assertEqual(self.api.get(f"/api/appointments/{record.pk}/").status_code, 404)
        self.resource.linked_user = self.staff
        self.resource.save(update_fields=["linked_user"])
        self.assertEqual([row["id"] for row in self.workspace().data["results"]], [record.pk])
        self.assertEqual(self.api.get(f"/api/appointments/{other_record.pk}/").status_code, 404)
        self.assertEqual(self.api.get(f"/api/appointments/{record.pk}/").status_code, 200)
        from apps.businesses.access import can
        self.assertTrue(can(self.staff, self.business, "appointments", "update", obj=record).allowed)
        self.assertFalse(can(self.staff, self.business, "appointments", "update", obj=other_record).allowed)
        grant.branches.add(other)
        self.assertCountEqual([row["id"] for row in self.workspace().data["results"]], [record.pk, other_record.pk])
        grant.branches.clear()
        self.assertEqual(self.workspace().data["count"], 0)
        self.assertEqual(self.api.get(f"/api/appointments/{record.pk}/").status_code, 404)
        self.assertFalse(can(self.staff, self.business, "appointments", "update", obj=record).allowed)

    def test_pending_results_keep_past_records_and_exclude_future_and_terminal(self):
        from django.utils import timezone
        self.start = timezone.now() - timedelta(days=4)
        past = self.record(status="rescheduled")
        self.record(status="completed")
        self.start = timezone.now() + timedelta(days=1)
        self.record()
        response = self.workspace(attention="pending_result", client=self.client_record.pk)
        self.assertEqual(response.status_code, 200, response.data)
        self.assertEqual([row["id"] for row in response.data["results"]], [past.pk])
        self.assertEqual(response.data["summary"], {"planned": 1, "completed": 0, "cancelled": 0, "no_show": 0})
        self.assertEqual(self.workspace(client=self.client_record.pk + 9999).data["count"], 0)
        self.assertEqual(self.workspace(client="bad").status_code, 400)
        self.assertEqual(self.workspace(attention="invalid").status_code, 400)

    def test_foreign_business_and_revoked_access(self):
        from apps.businesses.models import Business
        foreign = Business.objects.create(owner=self.staff, name="Foreign", slug="workspace-foreign")
        self.assertEqual(self.workspace(business=foreign.pk).status_code, 400)
        self.api.force_authenticate(self.staff)
        self.staff.business_memberships.filter(business=self.business).update(is_active=False)
        self.assertEqual(self.workspace().status_code, 400)

    def test_legacy_resolution_uses_links_not_shared_client(self):
        unrelated = self.record()
        linked = self.record(lead=self.lead)
        response = self.api.get("/api/appointments/legacy-links/", {"business": self.business.pk, "kind": "lead", "object_id": self.lead.pk})
        self.assertEqual(response.status_code, 200, response.data)
        self.assertEqual([item["id"] for item in response.data["results"]], [linked.pk])
        self.assertNotEqual(linked.pk, unrelated.pk)
        self.assertEqual(response.data["source"]["client"], self.client_record.pk)
        linked.lead = None
        linked.save(update_fields=["lead"])
        self.assertEqual(self.api.get("/api/appointments/legacy-links/", {"business": self.business.pk, "kind": "lead", "object_id": self.lead.pk}).data["count"], 0)

    def test_legacy_resolution_denies_hidden_source_and_invalid_kind(self):
        self.api.force_authenticate(self.staff)
        response = self.api.get("/api/appointments/legacy-links/", {"business": self.business.pk, "kind": "lead", "object_id": self.lead.pk})
        self.assertEqual(response.status_code, 404, response.data)
        self.assertEqual(self.api.get("/api/appointments/legacy-links/", {"business": self.business.pk, "kind": "task", "object_id": self.lead.pk}).status_code, 400)

    def test_legacy_deal_returns_all_real_links_and_preserves_archived_source(self):
        from apps.crm.models import Deal, Pipeline, PipelineStage
        pipeline = Pipeline.objects.create(business=self.business, name="Historical", slug="historical")
        stage = PipelineStage.objects.create(business=self.business, pipeline=pipeline, name="Closed")
        deal = Deal.objects.create(business=self.business, client=self.client_record, lead=self.lead,
            pipeline=pipeline, stage=stage, title="Archived deal", is_archived=True)
        records = [self.record(lead=self.lead) for _ in range(27)]
        params = {"business": self.business.pk, "kind": "deal", "object_id": deal.pk, "page": 2}
        response = self.api.get("/api/appointments/legacy-links/", params)
        self.assertEqual(response.status_code, 200, response.data)
        self.assertEqual(response.data["count"], 27)
        self.assertEqual([item["id"] for item in response.data["results"]], [records[1].pk, records[0].pk])
        self.assertEqual(response.data["source"]["card"]["deal"]["title"], "Archived deal")
        deal.refresh_from_db()
        self.assertTrue(deal.is_archived)
        self.assertEqual(deal.lead_id, self.lead.pk)

    def test_legacy_source_read_does_not_require_or_grant_appointment_or_client_read(self):
        self.record(lead=self.lead)
        RecordCommandTests.set_staff_access(self, {"leads": {"view": "business"}})
        self.api.force_authenticate(self.staff)
        response = self.api.get("/api/appointments/legacy-links/", {"business": self.business.pk, "kind": "lead", "object_id": self.lead.pk})
        self.assertEqual(response.status_code, 200, response.data)
        self.assertEqual(response.data["count"], 0)
        self.assertIsNone(response.data["source"]["client"])
        self.assertIsNone(response.data["source"]["card"]["client"])
        self.assertEqual(response.data["source"]["card"]["appointments"], [])
        self.assertEqual(response.data["source"]["card"]["lead"]["id"], self.lead.pk)
