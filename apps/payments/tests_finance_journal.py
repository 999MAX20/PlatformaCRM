import csv
from datetime import UTC, date, datetime, timedelta
from io import StringIO

from django.contrib.auth import get_user_model
from django.test import TestCase, override_settings

from apps.analytics.tests_manual_finance import SelectedFinancialSourceFixtures
from apps.branches.models import Branch, BranchAccess
from apps.businesses.models import BusinessMember
from apps.scheduling.models import Appointment, VisitPlan
from .financial_events import record_manual_payment_event, record_plan_allocation_event
from .models import FinancialEvent, PlanAllocation, PlanTerms
from .period_models import FinancialPeriod, LateFinancialPosting


@override_settings(DENTAL_FINANCIAL_EVENTS_ENABLED=True)
class FinanceJournalTests(SelectedFinancialSourceFixtures, TestCase):
    url = "/api/analytics/reports/finance-journal/"

    def setUp(self):
        super().setUp()
        self.business.business_type = "dentistry"
        self.business.timezone = "UTC"
        self.business.save(update_fields=["business_type", "timezone"])
        self.first = Branch.objects.create(business=self.business, name="First")
        self.second = Branch.objects.create(business=self.business, name="Second")
        self.before = datetime(2025, 12, 31, 12, tzinfo=UTC)
        self.after = self.before + timedelta(days=1)
        self.scope = {"business": self.business.pk, "start": "2025-12-01", "end": "2026-01-31"}

    def payment_for(self, amount, *, when, branch, plan=None, **fields):
        payment = self.payment(amount, occurred_at=when, **fields)
        visit = Appointment.objects.create(business=self.business, client=self.person, branch=branch,
                                           start_at=when, end_at=when + timedelta(minutes=30))
        payment.appointment, payment.plan = visit, plan
        payment.save(update_fields=["appointment", "plan"])
        record_manual_payment_event(payment)
        fact = FinancialEvent.objects.get(payment=payment)
        FinancialEvent.objects.filter(pk=fact.pk).update(recorded_at=when)
        return payment, fact

    def test_journal_keeps_allocation_separate_from_cash_and_exports_current_filter(self):
        plan = VisitPlan.objects.create(business=self.business, client=self.person,
                                        responsible_user=self.owner, created_by=self.owner)
        terms = PlanTerms.objects.create(plan=plan, revision=1, mode="per_visit", currency="KZT",
            total="60.00", lines=[], composition={}, reason="Synthetic terms", consent=True, actor=self.owner)
        advance, receipt_fact = self.payment_for("60.00", when=self.before, branch=self.first, plan=plan)
        self.payment_for("20.00", when=self.after, branch=self.second)
        alloc = PlanAllocation.objects.create(receipt=advance, terms=terms, appointment=advance.appointment,
            amount="35.00", actor=self.owner)
        record_plan_allocation_event(alloc)
        FinancialEvent.objects.filter(allocation=alloc).update(recorded_at=self.after,
            effective_date=self.after.date(), occurred_at=self.after)

        report = self.api.get(self.url, self.scope)
        self.assertEqual(report.status_code, 200, report.data)
        self.assertEqual([(row["kind"], row["amount"]) for row in report.data["rows"]],
                         [("allocation", "35.00"), ("receipt", "20.00"), ("receipt", "60.00")])
        applied = report.data["rows"][0]
        self.assertEqual((applied["source"], applied["source_id"], applied["visit"]),
                         ("allocation", alloc.pk, advance.appointment_id))
        selected = self.scope | {"kind": "receipt", "branch": self.first.pk, "fact": receipt_fact.pk}
        filtered = self.api.get(self.url, selected)
        self.assertEqual(len(filtered.data["rows"]), 1)
        self.assertEqual(filtered.data["rows"][0]["client"], self.person.pk)
        download = selected | {"export_revision": filtered.data["revision"]}
        csv_response = self.api.get(self.url, download)
        self.assertEqual(csv_response.status_code, 200)
        rows = list(csv.DictReader(StringIO(csv_response.content.decode("utf-8"))))
        self.assertEqual([(row["kind"], row["amount"]) for row in rows], [("receipt", "60.00")])
        self.assertEqual(self.api.get(self.url, download | {"kind": "allocation"}).status_code, 409)
        self.api.force_authenticate(self.other_owner)
        self.assertEqual(self.api.get(self.url, download).status_code, 403)

    def test_journal_filters_exact_author_and_requires_team_scope_for_author_export(self):
        self.owner.full_name = "=Same author"
        self.owner.save(update_fields=["full_name"])
        other = get_user_model().objects.create_user(username="journal-author", email="journal-author@example.test",
            full_name=self.owner.full_name)
        BusinessMember.objects.create(business=self.business, user=other, role=BusinessMember.Roles.ACCOUNTANT)
        _, first = self.payment_for("31.00", when=self.before, branch=self.first)
        _, second = self.payment_for("41.00", when=self.before, branch=self.first)
        _, unknown = self.payment_for("51.00", when=self.after, branch=self.second)
        FinancialEvent.objects.filter(pk=second.pk).update(actor=other)
        FinancialEvent.objects.filter(pk=unknown.pk).update(actor=None)

        full = self.api.get(self.url, self.scope)
        self.assertEqual(full.status_code, 200, full.data)
        self.assertEqual(full.data["authors"], [{"id": actor.pk, "name": "=Same author"}
            for actor in sorted((self.owner, other), key=lambda user: user.pk)])
        self.assertIsNone(next(row for row in full.data["rows"] if row["id"] == unknown.pk)["author_id"])
        filters = self.scope | {"kind": "receipt", "branch": self.first.pk, "author_id": other.pk}
        chosen = self.api.get(self.url, filters).data
        self.assertEqual([(row["id"], row["author_id"], row["amount"]) for row in chosen["rows"]],
                         [(second.pk, other.pk, "41.00")])
        self.assertEqual([row["id"] for row in self.api.get(self.url, filters | {"author_id": self.owner.pk}).data["rows"]],
                         [first.pk])
        self.assertFalse(self.api.get(self.url, filters | {"branch": self.second.pk}).data["rows"])
        file_params = filters | {"export_revision": chosen["revision"]}
        exported = self.api.get(self.url, file_params)
        self.assertEqual(exported.status_code, 200)
        rows = list(csv.DictReader(StringIO(exported.content.decode("utf-8"))))
        self.assertEqual([(row["id"], row["author_id"], row["author_name"]) for row in rows],
                         [(str(second.pk), str(other.pk), "'=Same author")])
        self.assertEqual(self.api.get(self.url, file_params | {"author_id": self.owner.pk}).status_code, 409)

        permissions = {key: {"view": "business"} for key in ("payments", "clients", "billing", "analytics", "appointments")}
        member = BusinessMember.objects.create(business=self.business, user=self.other_owner,
            role=BusinessMember.Roles.ACCOUNTANT, crm_access=permissions | {"team": {"view": "business"}})
        BranchAccess.objects.create(member=member, all_branches=True)
        self.api.force_authenticate(self.other_owner)
        self.assertEqual(self.api.get(self.url, file_params).status_code, 200)
        member.crm_access = permissions | {"team": {"view": "none"}}
        member.save(update_fields=["crm_access"])
        self.assertEqual(self.api.get(self.url, file_params).status_code, 403)
        plain = self.api.get(self.url, self.scope)
        self.assertEqual(plain.status_code, 200, plain.data)
        self.assertNotIn("authors", plain.data)
        self.assertNotIn("author_id", plain.data["rows"][0])

    def test_late_operation_only_appears_in_the_selected_posting_period(self):
        payment, fact = self.payment_for("15.00", when=self.before, branch=self.first)
        posted_date = date(2026, 1, 3)
        old = FinancialPeriod.objects.create(business=self.business, start=date(2025, 12, 1), end=self.after.date(),
            business_timezone="UTC", created_by=self.owner, closed_by=self.owner, closed_at=self.after, closed_report={})
        new = FinancialPeriod.objects.create(business=self.business, start=self.after.date(), end=date(2026, 2, 1),
            business_timezone="UTC", created_by=self.owner)
        record = LateFinancialPosting.objects.create(event=fact, original_period=old, target_period=new,
            actor=self.owner, posting_date=posted_date, reason="Synthetic late operation")
        LateFinancialPosting.objects.filter(pk=record.pk).update(created_at=self.after + timedelta(days=1))
        self.assertEqual(self.api.get(self.url, self.scope | {"end": "2026-01-02"}).data["rows"], [])
        posted = self.api.get(self.url, self.scope | {"start": str(posted_date)})
        self.assertEqual(posted.status_code, 200, posted.data)
        row = posted.data["rows"][0]
        self.assertEqual((row["source_id"], row["source_date"], row["posting_date"]),
                         (payment.pk, "2025-12-31", str(posted_date)))
