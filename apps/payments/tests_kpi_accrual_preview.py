import csv
from datetime import datetime, time, timedelta
from decimal import Decimal
from io import StringIO
from zoneinfo import ZoneInfo

from django.test import TestCase, override_settings
from django.utils import timezone

from apps.branches.models import Branch

from .kpi_attribution_models import KPIAttributionRevision
from .kpi_rules import create_rule, revise_rule
from .models import FinancialEvent, Payment
from .tests_kpi_attribution import AttributionFixture


@override_settings(DENTAL_FINANCIAL_EVENTS_ENABLED=True)
class KPIAccrualPreviewTests(AttributionFixture, TestCase):
    def test_preview_keeps_exact_draft_and_historical_shares_without_creating_payables(self):
        zone = ZoneInfo(self.business.timezone)
        today = timezone.localdate(timezone=zone)
        yesterday = today - timedelta(days=1)
        prior = datetime.combine(yesterday, time(12), tzinfo=zone)
        FinancialEvent.objects.filter(pk=self.event.pk).update(occurred_at=prior, effective_date=yesterday, recorded_at=prior)
        terms = {"basis": "allocated", "rate": Decimal("7.27"), "starts_on": yesterday,
                 "ends_on": yesterday, "reason": "Synthetic preview rate"}
        created = create_rule(self.owner, self.business, name="Preview", branch=self.branch.pk, **terms)
        rule = created.data["rule"]
        url = f"/api/kpi-rule-drafts/{rule}/accrual-preview/"
        scope = {"business": self.business.pk, "version": 1, "start": yesterday, "end": yesterday}

        unassigned = self.api.get(url, scope).data
        self.assertEqual((unassigned["rows"], unassigned["preview_total"], unassigned["unattributed_count"]), ([], None, 1))
        self.assertEqual(self.command().status_code, 201)
        KPIAttributionRevision.objects.filter(event=self.event, revision=1).update(recorded_at=prior)
        self.assertEqual(self.api.get(url, scope).data["review_count"], 1)

        self.other_member.branch_access.branches.add(self.branch)
        confirmed = self.command(expected_revision=1, verified=True, shares=[
            {"member": self.owner_member.pk, "percent": "75.00"}, {"member": self.other_member.pk, "percent": "25.00"},
        ])
        self.assertEqual(confirmed.status_code, 201, confirmed.data)
        KPIAttributionRevision.objects.filter(event=self.event, revision=2).update(recorded_at=prior + timedelta(minutes=1))
        report = self.api.get(url, scope | {"branch": self.branch.pk}).data
        self.assertEqual((report["preview_total"], report["confirmed_count"]), ("2.91", 1))
        self.assertEqual({row["member"]: row["preview_amount"] for row in report["rows"]},
                         {self.owner_member.pk: "2.18", self.other_member.pk: "0.73"})
        self.assertTrue(all(row["attribution_version"] == 2 and row["fact"] == self.event.pk for row in report["rows"]))
        csv_scope = scope | {"branch": self.branch.pk, "export_revision": report["revision"]}
        exported = self.api.get(url, csv_scope)
        self.assertEqual(exported.status_code, 200)
        records = list(csv.DictReader(StringIO(exported.content.decode("utf-8-sig"))))
        self.assertEqual(records[0]["preview_amount"], "2.91")
        self.assertEqual({item["preview_amount"] for item in records[1:]}, {"2.18", "0.73"})

        other_branch = Branch.objects.create(business=self.business, name="No matching records")
        self.assertEqual(self.api.get(url, scope | {"branch": other_branch.pk}).data["rows"], [])
        external = Branch.objects.create(business=self.other_business, name="Foreign branch")
        self.assertEqual(self.api.get(url, scope | {"branch": external.pk}).status_code, 400)
        later = self.command(expected_revision=2, verified=True,
                             shares=[{"member": self.owner_member.pk, "percent": "100.00"}])
        self.assertEqual(later.status_code, 201, later.data)
        new_rule = revise_rule(self.owner, self.business, rule_id=rule, expected_version=1, branch=self.branch.pk,
                               **(terms | {"basis": "rendered", "rate": Decimal("15")}))
        self.assertEqual(new_rule.status_code, 201)
        self.assertEqual(self.api.get(url, csv_scope).content, exported.content)
        today_report = self.api.get(url, scope | {"end": today}).data
        self.assertEqual([(row["preview_amount"], row["attribution_version"]) for row in today_report["rows"]], [("2.91", 3)])
        self.assertEqual(self.api.get(url, scope | {"version": 2}).data["rows"], [])
        self.assertEqual(self.api.get(url, csv_scope | {"end": today}).status_code, 409)
        self.api.force_authenticate(self.other_owner)
        self.assertEqual(self.api.get(url, csv_scope).status_code, 403)
        self.assertEqual(FinancialEvent.objects.count(), 1)
        self.assertEqual(Payment.objects.count(), 1)
