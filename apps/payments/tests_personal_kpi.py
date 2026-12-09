import csv
from datetime import datetime, time, timedelta
from decimal import Decimal
from io import StringIO
from unittest.mock import patch
from zoneinfo import ZoneInfo

from django.test import TestCase, override_settings
from django.utils import timezone

from . import tests_kpi_attribution as attribution_fixture
from .financial_events import record_plan_allocation_event
from .kpi_attribution_models import KPIAttributionRevision
from .models import FinancialEvent, PlanAllocation


@override_settings(DENTAL_FINANCIAL_EVENTS_ENABLED=True)
class PersonalKPITests(attribution_fixture.AttributionFixture, TestCase):
    personal_url = "/api/analytics/reports/personal-kpi/"

    def setUp(self):
        super().setUp()
        self.today = timezone.localdate(timezone=ZoneInfo(self.business.timezone))
        self.filters = {"business": self.business.pk, "basis": "allocated",
                        "start": self.today.isoformat(), "end": self.today.isoformat()}

    def confirm_shares(self):
        self.other_member.branch_access.branches.add(self.branch)
        return self.command(verified=True, shares=[
            {"member": self.owner_member.pk, "percent": "75.00"}, {"member": self.other_member.pk, "percent": "25.00"},
        ])

    def test_only_own_confirmed_share_is_visible_and_export_rechecks_access(self):
        draft = self.command()
        self.assertEqual(draft.status_code, 201, draft.data)
        active = self.api.get(self.personal_url, self.filters)
        self.assertEqual(active.status_code, 200, active.data)
        self.assertEqual((active.data["basis_total"], active.data["review_count"]), (None, 1))
        self.other_member.branch_access.branches.add(self.branch)
        result = self.command(expected_revision=1, verified=True, shares=[
            {"member": self.owner_member.pk, "percent": "75.00"}, {"member": self.other_member.pk, "percent": "25.00"},
        ])
        self.assertEqual(result.status_code, 201, result.data)
        owner = self.api.get(self.personal_url, self.filters)
        self.assertEqual(owner.status_code, 200, owner.data)
        self.assertEqual(owner.data["basis_total"], "30.0000")
        self.assertEqual(owner.data["rows"][0]["share"], "75.00")
        self.api.force_authenticate(self.other_owner)
        other = self.api.get(self.personal_url, self.filters)
        self.assertEqual(other.status_code, 200, other.data)
        self.assertEqual(other.data["basis_total"], "10.0000")
        self.assertEqual(other.data["rows"][0]["share"], "25.00")
        self.assertNotIn("employee", other.data["rows"][0])
        self.assertNotIn("amount", other.data["rows"][0])
        self.assertEqual(self.api.get(self.personal_url, self.filters | {"member": self.owner_member.pk}).status_code, 400)
        self.assertEqual(self.api.get(self.personal_url, self.filters | {"basis": "rendered"}).data["rows"], [])
        download = self.filters | {"export_revision": other.data["revision"]}
        csv_response = self.api.get(self.personal_url, download)
        self.assertEqual(csv_response.status_code, 200)
        rows = list(csv.DictReader(StringIO(csv_response.content.decode("utf-8"))))
        self.assertEqual([row["basis_amount"] for row in rows], ["10.0000", "10.0000"])
        self.other_member.branch_access.branches.remove(self.branch)
        self.assertEqual(self.api.get(self.personal_url, download).status_code, 409)
        self.other_member.is_active = False
        self.other_member.save(update_fields=["is_active"])
        self.assertEqual(self.api.get(self.personal_url, self.filters).status_code, 403)

    def test_late_reversal_does_not_remove_earlier_confirmed_personal_basis(self):
        confirmed = self.confirm_shares()
        self.assertEqual(confirmed.status_code, 201, confirmed.data)
        yesterday = self.today - timedelta(days=1)
        before = datetime.combine(yesterday, time(hour=10), tzinfo=ZoneInfo(self.business.timezone))
        FinancialEvent.objects.filter(pk=self.event.pk).update(recorded_at=before, occurred_at=before, effective_date=yesterday)
        KPIAttributionRevision.objects.filter(event=self.event).update(recorded_at=before)
        historical = self.filters | {"start": yesterday.isoformat(), "end": yesterday.isoformat()}
        past = self.api.get(self.personal_url, historical)
        self.assertEqual(past.status_code, 200, past.data)
        self.assertEqual(past.data["basis_total"], "30.0000")
        reverse = PlanAllocation.objects.create(receipt=self.allocation.receipt, terms=self.allocation.terms,
            appointment=self.allocation.appointment, amount="40.00", actor=self.owner, reversal_of=self.allocation)
        record_plan_allocation_event(reverse)
        self.assertEqual(self.api.get(self.personal_url, historical).data, past.data)
        current = self.api.get(self.personal_url, historical | {"end": self.today.isoformat()})
        self.assertEqual(current.status_code, 200, current.data)
        self.assertIsNone(current.data["basis_total"])

    def test_fixed_control_example_uses_personal_access_and_stays_out_of_csv(self):
        confirmed = self.confirm_shares()
        self.assertEqual(confirmed.status_code, 201, confirmed.data)
        facts_before = FinancialEvent.objects.count()
        attribution_before = KPIAttributionRevision.objects.count()
        self.api.force_authenticate(self.other_owner)

        report = self.api.get(self.personal_url, self.filters)
        self.assertEqual(report.status_code, 200, report.data)
        self.assertEqual(report.data["basis_total"], "10.0000")
        example = report.data["control_example"]
        self.assertEqual(example["inputs"], {"target": "3000000", "actual": "2520000", "rate": "30", "bonus": "200000"})
        estimate = example["estimate"]
        self.assertEqual((estimate["state"], estimate["currency"]), ("estimate", "KZT"))
        self.assertEqual({key: Decimal(value) for key, value in estimate.items() if key not in {"state", "currency"}}, {
            "progress": Decimal(84), "remaining": Decimal(480000), "percent_reward": Decimal(756000),
            "earned_bonus": Decimal(0), "estimated_reward": Decimal(756000), "reward_at_target": Decimal(1100000),
        })
        empty = self.api.get(self.personal_url, self.filters | {"basis": "rendered"})
        self.assertEqual((empty.data["rows"], empty.data["control_example"]), ([], example))
        download = self.api.get(self.personal_url, self.filters | {"export_revision": report.data["revision"]})
        self.assertEqual(download.status_code, 200)
        csv_rows = list(csv.DictReader(StringIO(download.content.decode("utf-8"))))
        self.assertEqual([row["basis_amount"] for row in csv_rows], ["10.0000", "10.0000"])
        self.assertNotIn(b"756000", download.content)
        self.assertEqual(FinancialEvent.objects.count(), facts_before)
        self.assertEqual(KPIAttributionRevision.objects.count(), attribution_before)

        self.other_member.is_active = False
        self.other_member.save(update_fields=["is_active"])
        denied = self.api.get(self.personal_url, self.filters)
        self.assertEqual(denied.status_code, 403)
        self.assertNotIn("control_example", denied.data)

    def test_unmigrated_report_explicitly_requires_setup(self):
        with patch("apps.payments.personal_kpi_views.connection.introspection.table_names", return_value=[]):
            response = self.api.get(self.personal_url, self.filters)
            self.assertEqual(response.status_code, 200, response.data)
            self.assertEqual(response.data["state"], "setup_required")
            export = self.api.get(self.personal_url, self.filters | {"export_revision": response.data["revision"]})
            self.assertEqual(export.status_code, 409)
