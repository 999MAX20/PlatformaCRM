from datetime import datetime, timedelta
from zoneinfo import ZoneInfo

from django.test import TestCase, override_settings
from django.utils import timezone

from apps.accounts.models import User
from apps.analytics.models import ReportWidget
from apps.analytics import tests as fixtures
from apps.businesses.models import BusinessCapability, BusinessMember
from apps.crm.models import Deal
from apps.leads.models import Lead
from apps.scheduling.models import Appointment
from apps.tasks.models import Task
from apps.core.models import ExportJob
from apps.core.export_jobs import process_export_job
from apps.bots.models import Bot, BotConversation
from apps.conversations.inbox_helpers import apply_inbox_filters


class AnalyticsWorkspaceTests(TestCase):
    setUp = fixtures.OwnerDashboardAnalyticsTests.setUp

    def report(self, **params):
        return self.api.get("/api/analytics/reports/summary/", {
            "business": self.business.pk, "view": "workspace", "start": "2026-10-01", "end": "2026-10-14", **params,
        })

    def lead(self, at="2026-10-01T00:00:00+05:00", **kwargs):
        row = Lead.objects.create(business=self.business, client=self.client, **kwargs)
        Lead.objects.filter(pk=row.pk).update(created_at=datetime.fromisoformat(at))
        return row

    def deal(self, lead=None, at="2026-10-02T10:00:00+05:00", **kwargs):
        row = Deal.objects.create(business=self.business, client=self.client, pipeline=self.pipeline,
                                  stage=self.stage, lead=lead, title="Result", **kwargs)
        Deal.objects.filter(pk=row.pk).update(created_at=datetime.fromisoformat(at))
        return row

    def appointment(self, at="2026-10-01T00:00:00+05:00", **kwargs):
        start = datetime.fromisoformat(at)
        return Appointment.objects.create(business=self.business, client=self.client, service=self.service,
                                          start_at=start, end_at=start + timedelta(hours=1), **kwargs)

    def test_event_dates_and_archive_preserve_history(self):
        lead = self.lead(is_archived=True)
        self.deal(lead, at="2026-09-01T10:00:00+05:00", is_archived=True,
                  status=Deal.Statuses.WON, won_at=datetime(2026, 10, 3, tzinfo=ZoneInfo("Asia/Almaty")))
        self.deal(status=Deal.Statuses.WON, won_at=datetime(2026, 9, 3, tzinfo=ZoneInfo("Asia/Almaty")))
        appointment = self.appointment(is_archived=True, status=Appointment.Statuses.COMPLETED)
        Appointment.objects.filter(pk=appointment.pk).update(created_at=datetime(2026, 9, 1, tzinfo=ZoneInfo("Asia/Almaty")))
        self.appointment(at="2026-11-01T10:00:00+05:00")
        result = self.report()
        self.assertEqual(result.status_code, 200)
        self.assertEqual(result.data["leads"]["total"], 1)
        self.assertEqual(result.data["deals"]["won"], 1)
        self.assertEqual(result.data["appointments"]["total"], 1)
        self.assertEqual(result.data["current"]["new_leads"], 0)
        self.assertEqual(ReportWidget.objects.count(), 0, "GET workspace must not create widgets")

    def test_distinct_cohort_conversion_does_not_count_later_or_unrelated_deals(self):
        first = self.lead()
        later = self.lead()
        self.deal(first)
        self.deal(first)
        self.deal(later, at="2026-10-15T00:00:00+05:00")
        self.deal()
        result = self.report().data
        self.assertEqual(result["leads"], {"total": 2, "converted": 1, "conversion_rate": 50.0})
        self.assertEqual(result["sources"][0]["conversion_rate"], 50.0)

    @override_settings(REPORT_EXPORT_SYNC_MAX_DAYS=30)
    def test_primary_rows_and_estimate_use_the_same_period_as_the_overview(self):
        import csv
        import io

        won_at = datetime(2026, 10, 4, tzinfo=ZoneInfo("Asia/Almaty"))
        converted = self.lead()
        won = self.deal(converted, status=Deal.Statuses.WON, won_at=won_at)
        self.deal(converted)
        self.deal(self.lead(), at="2026-10-15T00:00:00+05:00")
        priced = self.appointment(status="completed", booked_duration_minutes=60, booked_price="123.45")
        unknown = self.appointment(at="2026-10-02T10:00:00+05:00", status="completed", booked_duration_minutes=60)
        self.appointment(at="2026-10-15T00:00:00+05:00", status="completed", booked_duration_minutes=60, booked_price="201.00")
        report = self.report().data
        self.assertEqual((report["leads"]["converted"], report["deals"]["won"], report["appointments"]["completed"]), (1, 1, 2))
        self.assertEqual(report["service_estimate"], {"known_amount": "123.45", "unknown_prices": 1})
        self.assertIsNone(report["financial"]["receipts"])

        base = {"business": self.business.pk, "start": "2026-10-01", "end": "2026-10-14", "page_size": 1}
        for kind, item in (("converted_leads", converted), ("won_deals", won)):
            details = self.api.get("/api/analytics/reports/crm-entities/", {**base, "kind": kind})
            self.assertEqual(details.status_code, 200, details.data)
            self.assertEqual(details.data["count"], 1)
            self.assertEqual(details.data["results"][0]["id"], item.pk)
        for page, item, price in ((1, priced, "123.45"), (2, unknown, None)):
            rows = self.api.get("/api/analytics/reports/records/", {**base, "metric": "completed",
                "service_estimate": "true", "page": page})
            self.assertEqual(rows.status_code, 200, rows.data)
            self.assertEqual(rows.data["count"], 2)
            self.assertEqual((rows.data["results"][0]["id"], rows.data["results"][0]["service_estimate"]), (item.pk, price))
        export = self.export(report="records_overview")
        self.assertEqual(export.status_code, 200, export.data if hasattr(export, "data") else export.content)
        values = {row["metric"]: row["value"] for row in csv.DictReader(io.StringIO(export.content.decode()))}
        self.assertEqual((values["converted_leads"], values["won_deals"], values["service_estimate_known_amount"],
                          values["service_estimate_unknown_prices"]), ("1", "1", "123.45", "1"))

    def test_estimate_and_crm_entities_keep_their_separate_permissions(self):
        member = self.business.members.create(user=User.objects.create_user(username="reports-operator",
            email="reports-operator@example.test"), role="operator",
            crm_access={"analytics": {"view": "own"}, "appointments": {"view": "business"}})
        self.appointment(status="completed", booked_duration_minutes=60, booked_price="123.45")
        self.api.force_authenticate(member.user)
        report = self.report().data
        self.assertEqual(report["appointments"]["completed"], 1)
        self.assertIsNone(report["service_estimate"])
        base = {"business": self.business.pk, "start": "2026-10-01", "end": "2026-10-14"}
        rows = self.api.get("/api/analytics/reports/records/", {**base, "metric": "completed", "service_estimate": "true"})
        self.assertEqual(rows.status_code, 200, rows.data)
        self.assertNotIn("service_estimate", rows.data["results"][0])
        for kind in ("converted_leads", "won_deals"):
            response = self.api.get("/api/analytics/reports/crm-entities/", {**base, "kind": kind})
            self.assertEqual(response.status_code, 403, response.data)

    def test_business_timezone_boundaries_are_inclusive_days(self):
        for at in ("2026-09-30T18:59:59+00:00", "2026-09-30T19:00:00+00:00",
                   "2026-10-14T18:59:59+00:00", "2026-10-14T19:00:00+00:00"):
            self.lead(at=at)
            self.appointment(at=at)
        result = self.report().data
        self.assertEqual(result["leads"]["total"], 2)
        self.assertEqual(result["appointments"]["total"], 2)

    def test_services_count_beyond_first_page(self):
        for _ in range(53):
            self.appointment(status=Appointment.Statuses.NO_SHOW)
        result = self.report().data
        self.assertEqual(result["services"][0]["total"], 53)
        self.assertEqual(result["appointments"]["no_show_rate"], 100.0)

    def test_repeat_clients_count_distinct_clients_with_two_completed_period_visits(self):
        completed = Appointment.Statuses.COMPLETED
        self.appointment(status=completed)
        self.appointment(at="2026-10-02T10:00:00+05:00", status=completed)
        self.appointment(at="2026-10-03T10:00:00+05:00")
        self.appointment(at="2026-11-02T10:00:00+05:00", status=completed)
        self.assertEqual(self.report().data["appointments"]["repeat_clients"], 1)
        self.assertEqual(self.report(start="2026-10-02").data["appointments"]["repeat_clients"], 0)

    def test_invalid_dates_rejected(self):
        for params in ({"start": "2026-02-30"}, {"start": "bad"}, {"start": "2026-11-01"},
                       {"start": "2000-01-01"}, {"end": "2026-13-01"}):
            with self.subTest(params=params):
                self.assertEqual(self.report(**params).status_code, 400)

    def test_extreme_dates_and_invalid_business_are_validation_errors(self):
        for value in ("abc", "1.5", "-1", "9" * 40):
            with self.subTest(business=value):
                self.assertEqual(self.report(business=value).status_code, 400)
        for day in ("9999-12-31", "0001-01-01"):
            with self.subTest(day=day):
                self.assertEqual(self.report(start=day, end=day).status_code, 400)

    def test_unanswered_drilldown_matches_current_queue(self):
        expected = []
        bot = Bot.objects.create(business=self.business, name="Analytics queue")
        for index, extra in enumerate(({"unread_count": 1}, {"handoff_required": True},
                                      {"unread_count": 2, "handoff_required": True}, {},
                                      {"unread_count": 1, "status": "closed"},
                                      {"handoff_required": True, "is_archived": True})):
            row = BotConversation.objects.create(business=self.business, bot=bot, channel="website",
                                                 external_user_id=f"analytics-{index}", **extra)
            if index < 3:
                expected.append(row.pk)
        scoped = BotConversation.objects.filter(business=self.business)
        filtered = apply_inbox_filters(scoped, {"unanswered": "true"}, self.owner)
        self.assertCountEqual(filtered.values_list("pk", flat=True), expected)
        self.assertEqual(self.report().data["current"]["unanswered"], len(expected))
        response = self.api.get("/api/inbox/conversations/", {"business": self.business.pk, "unanswered": "true"})
        self.assertEqual(response.status_code, 200)
        self.assertCountEqual([row["id"] for row in response.data["results"]], expected)

    @override_settings(REPORT_MAX_RANGE_DAYS=31)
    def test_calendar_limit_matches_server_policy(self):
        self.assertEqual(self.report().data["period"]["max_days"], 31)
        self.assertEqual(self.report(start="2026-10-01", end="2026-11-01").status_code, 400)

    def test_empty_report_has_undefined_rates_and_unavailable_finance(self):
        result = self.report().data
        self.assertEqual(result["leads"]["total"], 0)
        self.assertIsNone(result["leads"]["conversion_rate"])
        self.assertIsNone(result["appointments"]["no_show_rate"])
        self.assertEqual(result["financial"]["state"], "unavailable")
        self.assertIsNone(result["financial"]["receipts"])

    def test_current_tasks_ignore_report_period_but_respect_snooze_and_archive(self):
        for extra in ({}, {"is_archived": True}, {"snoozed_until": timezone.now() + timedelta(days=1)}):
            Task.objects.create(business=self.business, title="Due", assignee=self.owner,
                                due_at=timezone.now() - timedelta(hours=1), **extra)
        result = self.report(start="2020-01-01", end="2020-01-10").data
        self.assertEqual(result["current"]["overdue_tasks"], 1)

    def test_foreign_tenant_and_operator_denied(self):
        self.assertEqual(self.report(business=self.other_business.pk).status_code, 400)
        operator = User.objects.create_user(username="operator", email="operator@example.com", password="pass")
        BusinessMember.objects.create(business=self.business, user=operator, role=BusinessMember.Roles.OPERATOR)
        self.api.force_authenticate(operator)
        self.assertEqual(self.report().status_code, 403)

    def test_manager_cannot_see_other_owner_records_or_team_counts(self):
        manager = User.objects.create_user(username="manager", email="manager@example.com", password="pass")
        BusinessMember.objects.create(business=self.business, user=manager, role=BusinessMember.Roles.MANAGER,
            crm_access={"analytics": {"view": "own", "team_performance": "own"},
                        "leads": {"view": "own"}, "deals": {"view": "own"}})
        mine = self.lead(responsible_user=manager)
        self.lead(responsible_user=self.owner)
        self.deal(mine, owner=self.owner)
        self.api.force_authenticate(manager)
        response = self.report()
        self.assertEqual(response.status_code, 200, response.data)
        result = response.data
        self.assertEqual(result["leads"]["total"], 1)
        self.assertEqual(result["leads"]["converted"], 0)
        self.assertEqual([row["id"] for row in result["team"]["rows"]], [manager.pk])
        self.assertIsNone(result["financial"]["receipts"])

    def test_disabled_resource_is_unavailable_not_zero(self):
        self.lead()
        BusinessCapability.objects.update_or_create(business=self.business, module_key="deals", defaults={"is_enabled": False})
        result = self.report().data
        self.assertFalse(result["availability"]["deals"])
        self.assertIsNone(result["deals"]["won"])
        self.assertIsNone(result["leads"]["converted"])
        self.assertIsNone(result["sources"][0]["converted"])

    def export(self, **params):
        return self.api.get("/api/analytics/reports/export/", {
            "business": self.business.pk, "report": "workspace_sources", "start": "2026-10-01", "end": "2026-10-14", **params,
        })

    @override_settings(REPORT_EXPORT_SYNC_MAX_DAYS=30)
    def test_csv_matches_period_and_distinct_conversion(self):
        import csv, io
        lead = self.lead()
        self.deal(lead)
        self.deal(lead)
        self.lead(at="2026-09-01T00:00:00+05:00")
        response = self.export()
        self.assertEqual(response.status_code, 200)
        rows = list(csv.DictReader(io.StringIO(response.content.decode())))
        self.assertEqual(len(rows), 1)
        self.assertEqual(rows[0]["leads"], "1")
        self.assertEqual(rows[0]["converted"], "1")
        self.assertEqual(rows[0]["start"], "2026-10-01")

    @override_settings(REPORT_EXPORT_SYNC_MAX_DAYS=2)
    def test_queued_export_preserves_period_and_uses_workspace(self):
        self.lead()
        response = self.export()
        self.assertEqual(response.status_code, 202)
        job = process_export_job(response.data["id"])
        self.assertEqual(job.status, ExportJob.Statuses.SUCCEEDED)
        with job.result_file.open("rb") as result:
            content = result.read().decode()
        self.assertIn("conversion_rate", content)
        self.assertIn("2026-10-01", content)
        download = self.api.get(f"/api/export-jobs/{job.pk}/download/", {"business": self.business.pk})
        self.assertEqual(download.status_code, 200)
        self.assertIn(b"conversion_rate", b"".join(download.streaming_content))
        denied = self.api.get(f"/api/export-jobs/{job.pk}/download/", {"business": self.other_business.pk})
        self.assertEqual(denied.status_code, 404)

    def test_workspace_export_rejects_invalid_date(self):
        self.assertEqual(self.export(start="2026-02-30").status_code, 400)
