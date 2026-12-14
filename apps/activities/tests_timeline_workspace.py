from datetime import datetime, timezone as dt_timezone

from django.test import TestCase
from rest_framework.test import APIClient

from apps.accounts.models import User
from apps.activities.models import ActivityEvent
from apps.businesses.models import Business, BusinessCapability, BusinessMember
from apps.clients.models import Client


class TimelineWorkspaceTests(TestCase):
    @classmethod
    def setUpTestData(cls):
        cls.owner = User.objects.create_user(username="timeline-owner", email="timeline-owner@example.test", full_name="Owner Timeline")
        cls.foreign = User.objects.create_user(username="timeline-foreign", email="timeline-foreign@example.test", full_name="Foreign secret name")
        cls.business = Business.objects.create(name="Timeline", slug="timeline", owner=cls.owner, timezone="Asia/Almaty")
        cls.other = Business.objects.create(name="Other", slug="timeline-other", owner=cls.foreign)
        BusinessMember.objects.create(business=cls.business, user=cls.owner, role="owner")
        BusinessMember.objects.create(business=cls.other, user=cls.foreign, role="owner")
        cls.crm_client = Client.objects.create(business=cls.business, full_name="Searchable Client", phone="+77000000001")
        cls.other_client = Client.objects.create(business=cls.other, full_name="Foreign client secret", phone="+77000000002")
        cls.event = ActivityEvent.objects.create(business=cls.business, client=cls.crm_client, actor=cls.owner, category="crm", event_type="client_created", text="Created", entity_type="Client", entity_id=str(cls.crm_client.pk))
        cls.other_event = ActivityEvent.objects.create(business=cls.other, client=cls.other_client, actor=cls.foreign, category="crm", event_type="client_created", text="Foreign")

    def setUp(self):
        self.api = APIClient()
        self.api.force_authenticate(self.owner)

    def get(self, path="", **params):
        return self.api.get(f"/api/activity-events/{path}", {"business": self.business.pk, **params})

    def test_search_client_name_and_normalized_labels(self):
        response = self.get(q="Searchable")
        self.assertEqual(response.status_code, 200)
        self.assertEqual(response.data["count"], 1)
        self.assertEqual(response.data["results"][0]["actor_name"], "Owner Timeline")
        self.assertEqual(response.data["results"][0]["client_name"], "Searchable Client")
        self.assertEqual(response.data["results"][0]["entity_name"], "Searchable Client")
        self.assertTrue(response.data["results"][0]["entity_available"])

    def test_task_without_client_has_authorized_object_name_in_list_and_detail(self):
        from apps.tasks.models import Task
        task = Task.objects.create(business=self.business, title="Call supplier")
        event = ActivityEvent.objects.create(business=self.business, event_type="task_created", entity_type="Task", entity_id=str(task.pk))
        for response in (self.get(), self.get(f"{event.pk}/")):
            self.assertEqual(response.status_code, 200)
            row = next(row for row in response.data["results"] if row["id"] == event.pk) if "results" in response.data else response.data
            self.assertEqual(row["entity_name"], "Call supplier")
            self.assertTrue(row["entity_available"])

    def test_resource_name_uses_settings_access_and_tenant_boundary(self):
        from apps.activities.timeline_projection import timeline_objects
        from apps.businesses.models import BusinessRole
        from apps.scheduling.models import Resource

        resource = Resource.objects.create(business=self.business, name="Schedule specialist")
        foreign = Resource.objects.create(business=self.other, name="Foreign specialist secret")
        event = ActivityEvent.objects.create(business=self.business, event_type="resource_created", entity_type="Resource", entity_id=str(resource.pk))
        for response in (self.get(), self.get(f"{event.pk}/")):
            self.assertEqual(response.status_code, 200)
            row = next(item for item in response.data["results"] if item["id"] == event.pk) if "results" in response.data else response.data
            self.assertEqual(row["entity_name"], resource.name)
            self.assertTrue(row["entity_available"])
        reader = User.objects.create_user(username="timeline-no-settings")
        role = BusinessRole.objects.create(business=self.business, name="No settings")
        BusinessMember.objects.create(business=self.business, user=reader, role="operator", business_role=role)
        self.assertEqual(timeline_objects([event], reader), {})
        for identifier in (str(foreign.pk), "999999"):
            hidden = ActivityEvent(business=self.business, entity_type="Resource", entity_id=identifier)
            self.assertEqual(timeline_objects([hidden], self.owner), {})

    def test_projection_does_not_trust_cross_tenant_missing_or_unknown_entities(self):
        from apps.activities.timeline_projection import timeline_objects
        for kind, identifier in (("Client", str(self.other_client.pk)), ("Client", "999999"), ("Client", "9" * 30), ("Provider", "1")):
            event = ActivityEvent(business=self.business, entity_type=kind, entity_id=identifier)
            self.assertEqual(timeline_objects([event], self.owner), {})

    def test_projection_rechecks_object_permission_and_disabled_resource(self):
        from apps.activities.timeline_projection import timeline_objects
        BusinessCapability.objects.update_or_create(business=self.business, module_key="clients", defaults={"is_enabled": False})
        self.assertEqual(timeline_objects([self.event], self.owner), {})
        self.assertEqual(timeline_objects([self.event], None), {})

    def test_object_name_respects_own_scope(self):
        from apps.activities.timeline_projection import timeline_objects
        from apps.businesses.models import BusinessRole, RolePermission
        from apps.tasks.models import Task
        reader = User.objects.create_user(username="timeline-scoped")
        role = BusinessRole.objects.create(business=self.business, name="Own tasks")
        BusinessMember.objects.create(business=self.business, user=reader, role="operator", business_role=role)
        RolePermission.objects.create(business_role=role, resource="tasks", action="view", scope="own")
        visible = Task.objects.create(business=self.business, title="Own task", assignee=reader, created_by=reader)
        hidden = Task.objects.create(business=self.business, title="Other task secret", assignee=self.owner, created_by=self.owner)
        events = [ActivityEvent(business=self.business, entity_type="Task", entity_id=str(task.pk)) for task in (visible, hidden)]
        result = timeline_objects(events, reader)
        self.assertEqual(result, {(self.business.pk, "task", str(visible.pk)): "Own task"})

    def test_appointment_name_rejects_poisoned_service_relation(self):
        from apps.scheduling.models import Appointment
        from apps.services.models import Service
        from django.utils import timezone
        from datetime import timedelta
        from apps.activities.timeline_projection import timeline_objects
        service = Service.objects.create(business=self.business, name="Consultation", duration_minutes=30)
        appointment = Appointment.objects.create(business=self.business, client=self.crm_client, service=service, start_at=timezone.now(), end_at=timezone.now()+timedelta(minutes=30))
        event = ActivityEvent(business=self.business, entity_type="Appointment", entity_id=str(appointment.pk))
        key = (self.business.pk, "appointment", str(appointment.pk))
        self.assertEqual(timeline_objects([event], self.owner)[key], "Consultation")
        foreign_service = Service.objects.create(business=self.other, name="Private service", duration_minutes=30)
        Appointment.objects.filter(pk=appointment.pk).update(service=foreign_service)
        self.assertEqual(timeline_objects([event], self.owner)[key], "")

    def test_appointment_without_service_keeps_history_row_and_neighbor_events(self):
        from datetime import timedelta

        from django.utils import timezone

        from apps.scheduling.models import Appointment

        start = timezone.now()
        appointment = Appointment.objects.create(
            business=self.business, client=self.crm_client, service=None,
            start_at=start, end_at=start + timedelta(minutes=30),
        )
        event = ActivityEvent.objects.create(
            business=self.business, client=self.crm_client, actor=self.owner,
            category=ActivityEvent.Categories.APPOINTMENT, event_type="appointment_created",
            entity_type="Appointment", entity_id=str(appointment.pk),
        )

        response = self.get()
        self.assertEqual(response.status_code, 200)
        rows = {row["id"]: row for row in response.data["results"]}
        self.assertEqual(rows.keys(), {event.pk, self.event.pk})
        self.assertEqual(rows[self.event.pk]["entity_name"], self.crm_client.full_name)
        detail = self.get(f"{event.pk}/")
        self.assertEqual(detail.status_code, 200)
        for row in (rows[event.pk], detail.data):
            self.assertEqual(row["entity_id"], str(appointment.pk))
            self.assertTrue(row["entity_available"])
            self.assertEqual(row["entity_name"], "")
            self.assertEqual(row["client_name"], self.crm_client.full_name)

    def test_assignment_names_never_resolve_foreign_users(self):
        from apps.tasks.models import Task
        task = Task.objects.create(business=self.business, title="Assignment history")
        event = ActivityEvent.objects.create(business=self.business, event_type="task_assigned", entity_type="Task", entity_id=str(task.pk), metadata={"from_assignee": self.foreign.pk, "to_assignee": self.owner.pk})
        row = self.get(f"{event.pk}/").data
        self.assertEqual(row["reference_names"], {"to_assignee": "Owner Timeline"})

    def test_stage_names_require_same_business_and_pipeline(self):
        from apps.crm.models import Deal, Pipeline, PipelineStage
        pipeline = Pipeline.objects.create(business=self.business, name="Sales", slug="sales")
        stage = PipelineStage.objects.create(business=self.business, pipeline=pipeline, name="Contacted")
        foreign_pipeline = Pipeline.objects.create(business=self.other, name="Private", slug="private")
        foreign_stage = PipelineStage.objects.create(business=self.other, pipeline=foreign_pipeline, name="Secret stage")
        deal = Deal.objects.create(business=self.business, client=self.crm_client, pipeline=pipeline, stage=stage, title="Proposal")
        event = ActivityEvent.objects.create(business=self.business, event_type="deal_stage_changed", entity_type="Deal", entity_id=str(deal.pk), metadata={"from_stage": foreign_stage.pk, "to_stage": stage.pk})
        row = self.get(f"{event.pk}/").data
        self.assertEqual(row["reference_names"], {"to_stage": "Contacted"})
        self.assertEqual(row["entity_name"], "Proposal")

    def test_object_labels_are_batched_per_resource_not_per_event(self):
        from apps.activities.timeline_projection import timeline_objects
        from django.db import connection
        from django.test.utils import CaptureQueriesContext
        events = [self.event] * 25
        timeline_objects([self.event], self.owner)  # Warm the request-local access cache equally.
        with CaptureQueriesContext(connection) as small:
            timeline_objects([self.event], self.owner)
        with CaptureQueriesContext(connection) as large:
            names = timeline_objects(events, self.owner)
        self.assertEqual(len(small), len(large))
        self.assertEqual(names[(self.business.pk, "client", str(self.crm_client.pk))], "Searchable Client")

    def test_actor_category_and_null_filters(self):
        ActivityEvent.objects.create(business=self.business, category="task", event_type="task_created")
        self.assertEqual(self.get(actor=self.owner.pk).data["count"], 1)
        self.assertEqual(self.get(actor="none", category="task").data["count"], 1)
        self.assertEqual(self.get(actor=self.foreign.pk).data["count"], 0)

    def test_calendar_dates_include_whole_business_day(self):
        # Almaty is UTC+5: 19:30Z on the previous date belongs to this day.
        ActivityEvent.objects.filter(pk=self.event.pk).update(created_at=datetime(2026, 9, 13, 19, 30, tzinfo=dt_timezone.utc))
        self.assertEqual(self.get(date_from="2026-09-14", date_to="2026-09-14").data["count"], 1)
        self.assertEqual(self.get(date_from="2026-09-13", date_to="2026-09-13").data["count"], 0)

    def test_timestamp_aliases_remain_compatible(self):
        response = self.get(client_id=self.crm_client.pk, created_after="2020-01-01T00:00:00Z", created_before="2100-01-01T00:00:00Z", entity_type="Client", entity_id=self.crm_client.pk, event_type="client_created")
        self.assertEqual(response.status_code, 200)
        self.assertEqual(response.data["count"], 1)

    def test_invalid_filters_are_validation_errors_not_server_errors(self):
        for params in ({"actor": "invalid"}, {"actor": "99999999999999999999"}, {"selected_actor": "99999999999999999999"}, {"category": "invalid"}, {"date_from": "not-a-date"}, {"date_to": "2026-02-30"}, {"business": "x"}, {"date_from": "2026-09-15", "date_to": "2026-09-14"}):
            with self.subTest(params=params):
                self.assertEqual(self.get(**params).status_code, 400)

    def test_stable_pagination_and_page_size_limit(self):
        ActivityEvent.objects.bulk_create([ActivityEvent(business=self.business, category="task", event_type="task_created") for _ in range(104)])
        ActivityEvent.objects.filter(business=self.business).update(created_at=self.event.created_at)
        first = self.get(page_size=10)
        second = self.get(page_size=10, page=2)
        self.assertEqual(first.data["count"], 105)
        self.assertEqual(len(first.data["results"]), 10)
        self.assertEqual([row["id"] for row in first.data["results"]], sorted([row["id"] for row in first.data["results"]], reverse=True))
        self.assertFalse({row["id"] for row in first.data["results"]} & {row["id"] for row in second.data["results"]})
        self.assertEqual(len(self.get(page_size=999).data["results"]), 100)

    def test_foreign_business_and_detail_are_not_accessible(self):
        self.assertEqual(self.get(business=self.other.pk).status_code, 404)
        self.assertEqual(self.get(f"{self.other_event.pk}/").status_code, 404)
        response = self.api.get("/api/activity-events/")
        self.assertNotIn("Foreign", str(response.data))

    def test_denied_role_and_unauthenticated_read(self):
        operator = User.objects.create_user(username="timeline-operator", email="timeline-operator@example.test", role="business_operator")
        BusinessMember.objects.create(business=self.business, user=operator, role="operator")
        self.api.force_authenticate(operator)
        self.assertEqual(self.get().status_code, 403)
        self.assertEqual(self.get("actors/").status_code, 403)
        self.api.force_authenticate(None)
        self.assertIn(self.get().status_code, (401, 403))

    def test_actor_options_are_scoped_searchable_paginated_and_safe(self):
        response = self.get("actors/", q="Owner", page_size=10, selected_actor=self.owner.pk)
        self.assertEqual(response.status_code, 200)
        self.assertEqual(response.data["results"], [{"id": self.owner.pk, "name": "Owner Timeline"}])
        self.assertEqual(response.data["selected_actor"]["id"], self.owner.pk)
        self.assertNotIn("email", str(response.data))
        self.assertIsNone(self.get("actors/", selected_actor=self.foreign.pk).data["selected_actor"])
        self.assertEqual(self.get("actors/", business=self.other.pk).status_code, 404)

    def test_historical_poisoned_relations_do_not_leak_labels_or_actor_options(self):
        ActivityEvent.objects.filter(pk=self.event.pk).update(actor=self.foreign, client=self.other_client)
        row = self.get().data["results"][0]
        self.assertEqual(row["actor_name"], "")
        self.assertEqual(row["client_name"], "")
        self.assertEqual(self.get("actors/").data["count"], 0)
        self.assertEqual(self.get(q="Foreign client secret").data["count"], 0)

    def test_owner_of_two_businesses_has_exact_active_business_actor_options(self):
        BusinessMember.objects.create(business=self.other, user=self.owner, role="admin")
        self.assertEqual(self.get("actors/").data["results"], [{"id": self.owner.pk, "name": "Owner Timeline"}])
        self.assertEqual(self.get(business=self.other.pk).data["count"], 1)

    def test_actor_options_can_page_beyond_first_twenty(self):
        for index in range(21):
            actor = User.objects.create_user(username=f"actor-{index}", email=f"actor-{index}@example.test", full_name=f"Actor {index:02}")
            BusinessMember.objects.create(business=self.business, user=actor, role="manager")
            ActivityEvent.objects.create(business=self.business, actor=actor, event_type="task_created", category="task")
        first = self.get("actors/", page_size=20)
        second = self.get("actors/", page_size=20, page=2)
        self.assertEqual(first.data["count"], 22)
        self.assertEqual(len(second.data["results"]), 2)
        self.assertFalse({row["id"] for row in first.data["results"]} & {row["id"] for row in second.data["results"]})

    def test_disabled_analytics_is_not_presented_as_an_empty_history(self):
        BusinessCapability.objects.update_or_create(business=self.business, module_key="analytics", defaults={"is_enabled": False})
        self.assertEqual(self.get().status_code, 403)
        self.assertEqual(self.get("actors/").status_code, 403)
