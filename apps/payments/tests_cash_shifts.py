import csv
from datetime import date, datetime, timedelta, timezone as utc_timezone
from decimal import Decimal
from io import BytesIO, StringIO
from unittest.mock import patch
from uuid import uuid4
from zoneinfo import ZoneInfo

from django.test import TestCase, override_settings
from django.utils import timezone
from rest_framework.test import APIClient

from apps.accounts.models import User
from apps.branches.models import Branch, BranchAccess
from apps.businesses.access import Actions, Resources, can
from apps.businesses.models import Business, BusinessCapability, BusinessMember
from apps.clients.models import Client
from apps.core.models import AuditLog
from apps.integrations.models import BusinessConnector
from apps.scheduling.models import Appointment

from .cash_models import CashRegister, CashShift, CashShiftPayment
from .finance_expense_models import ExpenseCategory, FinanceExpenseDraft
from .financial_events import record_cash_expense_event, record_manual_payment_event
from .models import FinancialEvent, Payment


@override_settings(DENTAL_FINANCIAL_EVENTS_ENABLED=True)
class CashShiftTests(TestCase):
    client_class = APIClient
    root = "/api/cash-shifts/"

    @classmethod
    def setUpTestData(cls):
        cls.owner = User.objects.create_user(username="cash-owner", email="cash-owner@example.test")
        cls.cashier = User.objects.create_user(username="cashier", email="cashier@example.test")
        cls.business = Business.objects.create(name="Clinic", slug="cash-clinic", owner=cls.owner, business_type="dentistry")
        cls.main = Branch.objects.create(business=cls.business, name="First")
        cls.second = Branch.objects.create(business=cls.business, name="Second")
        cls.patient = Client.objects.create(business=cls.business, full_name="Cash patient")
        now = timezone.now()
        cls.visit = Appointment.objects.create(business=cls.business, client=cls.patient, branch=cls.main,
                                               start_at=now, end_at=now + timezone.timedelta(minutes=15))
        cls.member = BusinessMember.objects.create(business=cls.business, user=cls.cashier, role="manager",
            crm_access={"payments": {"view": "business", "create": "business"},
                        "clients": {"view": "business"}, "billing": {"view": "business"}})
        BranchAccess.objects.create(member=cls.member).branches.add(cls.main)

    def setUp(self):
        self.client.force_authenticate(self.owner)
        self.scope = {"business": self.business.pk}

    def command(self, action="", *, expected=200, key=None, **data):
        result = self.client.post(self.root + action, self.scope | data, format="json",
                                  HTTP_IDEMPOTENCY_KEY=key or str(uuid4()))
        self.assertEqual(result.status_code, expected, result.data)
        return result.data

    def open(self, *, count="50.00", branch=None):
        register = self.command("register/", name="Front drawer", branch_id=(branch or self.main).pk, expected=201)
        shift = self.command(register_id=register["id"], opening_amount=count, expected=201, key="open-shift")
        self.assertEqual(self.command(register_id=register["id"], opening_amount=count, expected=201, key="open-shift"), shift)
        return shift

    def payment(self, amount, *, visit=None, original=None, method="cash"):
        return Payment.objects.create(business=self.business, client=self.patient, appointment=visit or self.visit,
            kind="refund" if original else "receipt", original=original, method=method, amount=Decimal(amount),
            currency="KZT", submission_id=uuid4(), request_hash="fixture", created_by=self.owner, occurred_at=timezone.now())

    def history_preview(self, **filters):
        response = self.client.get(self.root, self.scope | filters | {"include_export": "true"})
        self.assertEqual(response.status_code, 200, response.data)
        return response.data

    def download(self, preview, **filters):
        return self.client.get(f"{self.root}csv/", self.scope | filters | {"revision": preview["export"]["revision"]})

    def read_csv(self, response):
        self.assertEqual(response.status_code, 200)
        self.assertEqual(response["Cache-Control"], "private, no-store")
        self.assertTrue(response.content.startswith(b"\xef\xbb\xbf"))
        return csv.DictReader(StringIO(response.content.decode("utf-8-sig")))

    def change_accounting_grant(self, member, scope, *, expected=200):
        owner = APIClient()
        owner.force_authenticate(self.owner)
        member.refresh_from_db()
        result = owner.post(f"/api/team/members/{member.pk}/individual-access/", {
            "expected_updated_at": member.updated_at.isoformat(),
            "cells": [{"resource": Resources.CASH_ACCOUNTING_REPORTS, "action": Actions.VIEW, "scope": scope}],
        }, format="json")
        self.assertEqual(result.status_code, expected, result.data)

    def test_accountant_report_keeps_the_complete_selected_shift_in_every_format(self):
        from openpyxl import load_workbook
        from pypdf import PdfReader

        user = User.objects.create_user(username="cash-accountant")
        accountant = BusinessMember.objects.create(business=self.business, user=user, role="accountant")
        BranchAccess.objects.create(member=accountant).branches.add(self.main)
        self.change_accounting_grant(accountant, "business")
        first_register = CashRegister.objects.create(branch=self.main, name="Main drawer")
        second_register = CashRegister.objects.create(branch=self.second, name="Second drawer")
        past = timezone.now() - timedelta(hours=2)
        first = CashShift.objects.create(register=first_register, opened_by=self.owner, opening_amount=25,
            state=CashShift.States.CLOSED, expected_amount=100, counted_amount=100, counted_at=past,
            counted_by=self.owner, closed_at=past, closed_by=self.owner)
        first_register_next = CashShift.objects.create(register=first_register, opened_by=self.owner, opening_amount=100)
        other_branch = CashShift.objects.create(register=second_register, opened_by=self.owner, opening_amount=50)
        receipt = self.payment("130.00")
        refund = self.payment("4.00", original=receipt)
        for payment in (receipt, refund):
            CashShiftPayment.objects.create(shift=first, payment=payment, linked_by=self.owner)
        receipt_event = record_manual_payment_event(receipt)
        refund_event = record_manual_payment_event(refund)
        record_manual_payment_event(self.payment("12.00"))  # Recorded payment outside any shift.
        day = timezone.localdate(timezone=ZoneInfo(self.business.timezone))
        category = ExpenseCategory.objects.create(business=self.business, name="Supplies", name_key="supplies")

        def expense(shift):
            return FinanceExpenseDraft.objects.create(business=self.business, branch=shift.register.branch,
                cash_register=shift.register, category=category, posted_shift=shift, title="Supplies",
                source_date=day, amount=Decimal("1.00"), currency="KZT", created_by=self.owner)

        now = timezone.now()
        posted = [record_cash_expense_event(expense(first), actor=self.owner, occurred_at=now) for _ in range(51)]
        for shift in (first_register_next, other_branch):
            record_cash_expense_event(expense(shift), actor=self.owner, occurred_at=now)
        expense(first)  # No posted accounting fact.

        route = f"{self.root}accounting-report/"
        self.client.force_authenticate(user)
        clinic = self.client.get(route, self.scope)
        self.assertEqual(clinic.status_code, 200, clinic.data)
        self.assertEqual({row["id"] for row in clinic.data["branches"]}, {self.main.pk, self.second.pk})
        self.assertEqual({row["id"] for row in clinic.data["registers"]}, {first_register.pk, second_register.pk})
        self.assertEqual({row["id"] for row in clinic.data["shifts"]}, {first.pk, first_register_next.pk, other_branch.pk})
        self.assertEqual(clinic.data["count"], 55)
        for filters, ids in (({"branch_id": self.second.pk}, {other_branch.pk}),
                             ({"register_id": first_register.pk}, {first.pk, first_register_next.pk})):
            response = self.client.get(route, self.scope | filters)
            self.assertEqual({row["shift_id"] for row in response.data["rows"]}, ids)

        params = self.scope | {"shift_id": first.pk, "branch_id": self.main.pk}
        preview = self.client.get(route, params)
        self.assertEqual(preview.status_code, 200, preview.data)
        report = preview.data
        event_ids = [receipt_event.pk, refund_event.pk, *(event.pk for event in posted)]
        self.assertEqual([row["id"] for row in report["rows"]], event_ids)
        self.assertEqual({row["shift_id"] for row in report["rows"]}, {first.pk})
        self.assertEqual(report["rows"][1]["original_payment_id"], receipt.pk)
        self.assertEqual(report["totals"], {"receipts": "130.00", "refunds": "4.00", "expenses": "51.00", "net": "75.00"})
        download = params | {"revision": report["revision"]}
        csv_response = self.client.get(route, download | {"export_format": "csv"})
        csv_rows = list(self.read_csv(csv_response))
        self.assertEqual([int(row["id"]) for row in csv_rows], event_ids)
        self.assertEqual({row["revision"] for row in csv_rows}, {report["revision"]})
        self.assertEqual(self.client.get(route, download | {"export_format": "csv"}).content, csv_response.content)
        xlsx = self.client.get(route, download | {"export_format": "xlsx"})
        self.assertEqual(xlsx.status_code, 200)
        with BytesIO(xlsx.content) as stream:
            workbook = load_workbook(stream, read_only=True)
            self.assertEqual([int(row[0]) for row in list(workbook["Movements"].values)[1:]], event_ids)
            self.assertEqual(dict(workbook["Summary"].values)["expenses"], 51)
            workbook.close()
        pdf = self.client.get(route, download | {"export_format": "pdf", "export_language": "en"})
        self.assertEqual(pdf.status_code, 200)
        pages = PdfReader(BytesIO(pdf.content)).pages
        source_lines = [line.strip() for page in pages for line in page.extract_text().splitlines()]
        self.assertEqual([int(line.removeprefix("Fact #")) for line in source_lines if line.startswith("Fact #")], event_ids)
        self.assertRegex(" ".join(source_lines), r"Expense 51\.00.*Movements 53")
        self.assertTrue(AuditLog.objects.filter(business=self.business,
                        metadata__entity_type="cash_accounting_report", metadata__count=53).exists())

        before = FinancialEvent.objects.count()
        record_cash_expense_event(expense(first), actor=self.owner, occurred_at=now)
        self.assertEqual(self.client.get(route, download | {"export_format": "csv"}).status_code, 409)
        self.assertEqual(FinancialEvent.objects.count(), before + 1)

    def test_accountant_report_requires_the_explicit_current_clinic_grant(self):
        route = f"{self.root}accounting-report/"
        user = User.objects.create_user(username="read-only-accountant")
        accountant = BusinessMember.objects.create(business=self.business, user=user, role="accountant")
        foreign = Business.objects.create(owner=self.owner, name="Other clinic", slug="acct-other", business_type="dentistry")
        foreign_branch = Branch.objects.create(business=foreign, name="Other branch")
        foreign_shift = CashShift.objects.create(register=CashRegister.objects.create(branch=foreign_branch, name="Other drawer"),
                                                opened_by=self.owner, opening_amount=100)
        self.client.force_authenticate(user)
        self.assertEqual(self.client.get(route, self.scope).status_code, 403)
        self.change_accounting_grant(accountant, "business")
        allowed = self.client.get(route, self.scope)
        self.assertEqual((allowed.status_code, allowed.data["count"]), (200, 0))
        self.assertEqual(self.client.get(route, {"business": foreign.pk}).status_code, 403)
        self.assertEqual(self.client.get(route, self.scope | {"shift_id": foreign_shift.pk}).status_code, 404)
        self.assertEqual(self.client.get(route, self.scope | {"branch_id": foreign_branch.pk}).status_code, 400)
        for resource, action in ((Resources.PAYMENTS, Actions.CREATE), (Resources.TEAM, Actions.MANAGE),
                                 (Resources.CLIENTS, Actions.VIEW_NOTES)):
            self.assertFalse(can(user, self.business, resource, action).allowed)

        download = self.scope | {"revision": allowed.data["revision"], "export_format": "pdf"}
        self.assertEqual(self.client.get(route, download).status_code, 200)
        self.change_accounting_grant(accountant, "none")
        response = self.client.get(route, download)
        self.assertEqual(response.status_code, 403)
        self.assertNotIn("Content-Disposition", response)
        self.assertEqual(self.client.get(route, self.scope).status_code, 403)
        self.change_accounting_grant(accountant, "business")
        BusinessMember.objects.filter(pk=accountant.pk).update(is_active=False)
        self.assertEqual(self.client.get(route, download).status_code, 403)
        self.client.force_authenticate(self.cashier)
        self.change_accounting_grant(self.member, "business", expected=400)
        self.assertEqual(self.client.get(route, self.scope).status_code, 403)
        ordinary = self.history_preview()
        self.assertEqual(self.download(ordinary).status_code, 200)

    def test_opener_filter_uses_visible_history_and_keeps_occupied_register_unavailable(self):
        shared_name = "Cashier Test"
        User.objects.filter(pk__in=(self.owner.pk, self.cashier.pk)).update(full_name=shared_name)
        self.member.crm_access["team"] = {"view": "business"}
        self.member.save(update_fields=["crm_access"])
        open_shift = self.open()
        register = CashRegister.objects.create(branch=self.main, name="Main side register")
        other_register = CashRegister.objects.create(branch=self.second, name="Other branch register")
        other_actor = User.objects.create_user(username="cash-foreign-opener", email="cash-foreign-opener@example.test",
                                                full_name="Hidden branch cashier")
        at = timezone.now()
        closed = CashShift.objects.create(register=register, state="closed", opening_amount=10, expected_amount=10,
            counted_amount=10, counted_at=at, closed_at=at, opened_by=self.cashier, counted_by=self.cashier, closed_by=self.cashier)
        CashShift.objects.create(register=other_register, opening_amount=5, opened_by=other_actor)
        self.client.force_authenticate(self.cashier)
        report = self.history_preview()
        self.assertEqual([(row["name"], row["id"]) for row in report["history_openers"]],
                         [(shared_name, pk) for pk in sorted((self.owner.pk, self.cashier.pk))])
        day = str(timezone.localdate(at, timezone=ZoneInfo(self.business.timezone)))
        filters = {"opened_by_id": self.cashier.pk, "state": "closed", "branch_id": self.main.pk, "opened_to": day}
        selected = self.history_preview(**filters)
        self.assertEqual([row["id"] for row in selected["shifts"]], [closed.pk])
        self.assertNotIn(open_shift["register"]["id"], selected["available_register_ids"])
        self.command(register_id=open_shift["register"]["id"], opening_amount="0.00", expected=409)
        self.assertEqual(self.history_preview(**(filters | {"state": "open"}))["shifts"], [])
        self.assertEqual(self.client.get(self.root, self.scope | {"opened_by_id": other_actor.pk}).status_code, 400)
        lines = list(self.read_csv(self.download(selected, **filters)))
        self.assertEqual([(row["id"], row["opened_by_id"], row["opened_by"]) for row in lines],
                         [(str(closed.pk), str(self.cashier.pk), shared_name)])
        User.objects.filter(pk=self.cashier.pk).update(full_name="Renamed cashier")
        self.assertEqual(self.download(selected, **filters).status_code, 409)
        latest = self.history_preview(**filters)
        self.member.crm_access["team"] = {"view": "none"}
        self.member.save(update_fields=["crm_access"])
        self.assertEqual(self.download(latest, **filters).status_code, 403)
        general = self.history_preview()
        self.assertNotIn("history_openers", general)
        self.assertNotIn("opened_by", self.read_csv(self.download(general)).fieldnames)

    def test_history_dates_and_filters_do_not_make_an_occupied_register_available(self):
        self.business.timezone = "Asia/Qyzylorda"
        self.business.save(update_fields=["timezone"])
        opened = self.open()
        occupied = opened["register"]["id"]
        free = CashRegister.objects.create(branch=self.main, name="Second drawer")
        day = date(2026, 9, 10)
        midnight = datetime(2026, 9, 9, 19, tzinfo=utc_timezone.utc)
        CashShift.objects.filter(pk=opened["id"]).update(opened_at=midnight - timedelta(microseconds=1))
        counted_by = {"opened_by": self.owner, "counted_by": self.owner, "closed_by": self.owner}
        first, last, after, *newer = CashShift.objects.bulk_create([
            CashShift(register=free, state="closed", opening_amount=50, counted_amount=50, expected_amount=50,
                counted_at=midnight, closed_at=midnight, **counted_by) for _ in range(54)
        ])
        for shift, at in ((first, midnight), (last, midnight + timedelta(days=1, microseconds=-1)),
                          (after, midnight + timedelta(days=1))):
            counted = at + timedelta(minutes=5)
            CashShift.objects.filter(pk=shift.pk).update(opened_at=at, counted_at=counted, closed_at=counted)
        later = midnight + timedelta(days=2)
        CashShift.objects.filter(pk__in=[shift.pk for shift in newer]).update(
            opened_at=later, counted_at=later + timedelta(minutes=5), closed_at=later + timedelta(minutes=5))
        broad = self.client.get(self.root, self.scope)
        self.assertEqual(broad.status_code, 200)
        self.assertEqual(len(broad.data["shifts"]), 50)
        self.assertNotIn(first.pk, [row["id"] for row in broad.data["shifts"]])
        full = self.history_preview()
        whole_csv = list(self.read_csv(self.download(full)))
        self.assertEqual(len(whole_csv), 55)
        self.assertEqual([int(row["id"]) for row in whole_csv[:50]], [row["id"] for row in broad.data["shifts"]])
        filtered = self.client.get(self.root, self.scope | {"branch_id": self.main.pk, "register_id": free.pk,
            "opened_from": day.isoformat(), "opened_to": day.isoformat(), "state": "closed"})
        self.assertEqual(filtered.status_code, 200, filtered.data)
        self.assertEqual([row["id"] for row in filtered.data["shifts"]], [last.pk, first.pk])
        self.assertEqual(filtered.data["available_register_ids"], [free.pk])
        filters = {"opened_from": day.isoformat(), "opened_to": day.isoformat(), "state": "closed"}
        exported = list(self.read_csv(self.download(self.history_preview(**filters), **filters)))
        self.assertEqual([int(row["id"]) for row in exported], [last.pk, first.pk])
        self.assertTrue(all(row["timezone"] == self.business.timezone for row in exported))
        self.assertEqual([datetime.fromisoformat(row["opened_at"]).date() for row in exported], [day, day])
        with override_settings(EXPORT_SYNC_MAX_ROWS=50):
            limited = self.history_preview()
            self.assertEqual(limited["export"], {"state": "too_many", "limit": 50})
            self.assertEqual(len(limited["shifts"]), 50)
            self.assertEqual(self.download(full).status_code, 409)
        self.command(register_id=occupied, opening_amount="30", expected=409)
        hidden = self.client.get(self.root, self.scope | {"register_id": occupied, "state": "closed"})
        self.assertEqual(hidden.data["shifts"], [])
        self.assertNotIn(occupied, hidden.data["available_register_ids"])
        self.assertEqual(CashShift.objects.filter(register_id=occupied, closed_at__isnull=True).count(), 1)
        self.assertFalse(Payment.objects.exists())

    def test_csv_versions_respect_the_filter_and_distinguish_unconfirmed_from_zero(self):
        shift = self.open()
        register = CashRegister.objects.create(branch=self.second, name="Unrelated")
        CashShift.objects.create(register=register, opened_by=self.owner, opening_amount=30)
        filters = {"branch_id": self.main.pk}
        before = self.history_preview(**filters)
        row = next(self.read_csv(self.download(before, **filters)))
        self.assertEqual((row["receipts"], row["refunds"], row["counted_amount"], row["difference"]),
                         ("0.00", "0.00", "", ""))
        self.assertEqual(row["expected_amount"], "50.00")
        self.assertNotIn("cashier", row)
        self.assertNotIn("reason", row)
        register.name = "Renamed outside the filter"
        register.save(update_fields=["name"])
        self.assertEqual(self.download(before, **filters).status_code, 200)
        self.command(f'{shift["id"]}/count/', counted_amount="50.00", revision=1)
        self.assertEqual(self.download(before, **filters).status_code, 409)
        latest = self.history_preview(**filters)
        row = next(self.read_csv(self.download(latest, **filters)))
        self.assertEqual((row["state"], row["counted_amount"], row["difference"]), ("closed", "50.00", "0.00"))
        empty = filters | {"state": "open"}
        empty_file = self.read_csv(self.download(self.history_preview(**empty), **empty))
        self.assertEqual(list(empty_file), [])
        self.assertIn("expected_amount", empty_file.fieldnames)
        self.assertFalse(Payment.objects.exists())
        self.assertFalse(CashShiftPayment.objects.exists())

        self.client.force_authenticate(self.cashier)
        preview = self.history_preview(**filters)
        self.assertEqual(self.download(preview, **filters).status_code, 200)
        BranchAccess.objects.get(member=self.member).branches.set([self.second])
        self.assertEqual(self.download(preview, **filters).status_code, 400)
        self.member.is_active = False
        self.member.save(update_fields=["is_active"])
        self.assertEqual(self.download(preview, **filters).status_code, 403)
        self.assertEqual(AuditLog.objects.filter(business=self.business, metadata__entity_type="cash_shift_history").count(), 5)

    def test_shift_report_totals_and_all_formats_share_the_authorized_history_snapshot(self):
        from openpyxl import load_workbook
        from pypdf import PdfReader

        self.business.timezone = "Asia/Qyzylorda"
        self.business.save(update_fields=["timezone"])
        self.member.crm_access["team"] = {"view": "business"}
        self.member.save(update_fields=["crm_access"])
        self.cashier.full_name = "Synthetic cashier"
        self.cashier.save(update_fields=["full_name"])
        register = CashRegister.objects.create(branch=self.main, name="=Synthetic drawer")
        other_register = CashRegister.objects.create(branch=self.second, name="Restricted drawer")
        open_shift = CashShift.objects.create(register=register, opening_amount=50, opened_by=self.cashier)
        CashShift.objects.create(register=other_register, opening_amount=987654, opened_by=self.cashier)
        now = timezone.now()
        CashShift.objects.bulk_create([
            CashShift(register=register, opening_amount=10, expected_amount=10, counted_amount=10 if index else 9,
                state="closed", opened_by=self.cashier, counted_by=self.cashier, counted_at=now,
                closed_by=self.cashier, closed_at=now, discrepancy_reason="Synthetic count" if not index else "")
            for index in range(51)
        ])
        self.client.force_authenticate(self.cashier)
        day = timezone.localdate(timezone=ZoneInfo(self.business.timezone))
        filters = {"branch_id": self.main.pk, "register_id": register.pk, "opened_by_id": self.cashier.pk,
                   "opened_from": day, "opened_to": day}
        preview = self.history_preview(**filters)
        snapshot = preview["export"]
        expected = {"opening_amount": "560.00", "expenses": "0.00", "expected_amount": "560.00",
                    "counted_amount": "509.00", "difference": "-1.00"}
        self.assertEqual((len(preview["shifts"]), snapshot["count"], snapshot["uncounted"]), (50, 52, 1))
        self.assertEqual(snapshot["totals"], expected)
        csv_rows = list(self.read_csv(self.download(preview, **filters)))
        self.assertEqual(len(csv_rows), snapshot["count"])
        self.assertEqual(next(row for row in csv_rows if row["id"] == str(open_shift.pk))["counted_amount"], "")
        self.assertEqual({field: sum(Decimal(row[field]) for row in csv_rows if row[field]) for field in expected},
                         {field: Decimal(value) for field, value in expected.items()})
        self.assertEqual({row["register"] for row in csv_rows}, {"'=Synthetic drawer"})
        export = self.scope | filters | {"revision": snapshot["revision"]}
        url = f"{self.root}export/"
        exported_csv = self.client.get(url, export | {"export_format": "csv"})
        self.assertEqual(list(self.read_csv(exported_csv)), csv_rows)
        response = self.client.get(url, export | {"export_format": "xlsx"})
        self.assertEqual(response.status_code, 200)
        self.assertEqual(response["Cache-Control"], "private, no-store")
        workbook = load_workbook(BytesIO(response.content), read_only=True)
        summary = dict(workbook["Summary"].values)
        self.assertEqual((summary["count"], summary["uncounted"]), (52, 1))
        self.assertEqual({field: Decimal(summary[field]) for field in expected},
                         {field: Decimal(value) for field, value in expected.items()})
        header, *items = list(workbook["Shifts"].values)
        self.assertEqual(len(items), 52)
        self.assertEqual({row[header.index("register")] for row in items}, {"=Synthetic drawer"})
        self.assertIsNone(next(row for row in items if row[header.index("id")] == str(open_shift.pk))
                          [header.index("counted_amount")])
        workbook.close()
        pdf = self.client.get(url, export | {"export_format": "pdf", "export_language": "kk"})
        self.assertEqual(pdf.status_code, 200)
        contents = " ".join(page.extract_text() for page in PdfReader(BytesIO(pdf.content)).pages)
        self.assertIn("Касса ауысымдары", contents)
        self.assertIn("560.00", contents)
        self.assertIn("-1.00", contents)
        self.assertNotIn("Restricted drawer", contents)
        detail = self.client.get(f"{self.root}{open_shift.pk}/", self.scope)
        self.assertEqual(detail.data["id"], open_shift.pk)
        self.assertIsNone(detail.data["difference"])

        open_shift.opening_amount = Decimal("55.00")
        open_shift.save(update_fields=["opening_amount"])
        for export_format in ("csv", "xlsx", "pdf"):
            self.assertEqual(self.client.get(url, export | {"export_format": export_format}).status_code, 409)
        latest = self.history_preview(**filters)["export"]
        self.member.crm_access["team"] = {"view": "none"}
        self.member.save(update_fields=["crm_access"])
        denied = self.client.get(url, export | {"revision": latest["revision"], "export_format": "pdf"})
        self.assertEqual(denied.status_code, 403)
        self.assertNotIn("Content-Disposition", denied)
        self.assertFalse(Payment.objects.exists())
        self.assertFalse(FinancialEvent.objects.exists())

    def test_fifty_one_expenses_have_full_shift_totals_and_stable_ids_in_all_dcs_exports(self):
        from openpyxl import load_workbook
        from pypdf import PdfReader
        from .finance_expense_models import ExpenseCategory
        from .finance_expenses import post_cash_expense

        self.business.financial_source_mode = "manual"
        self.business.save(update_fields=["financial_source_mode"])
        category = ExpenseCategory.objects.create(business=self.business, name="Materials", name_key="materials")
        main = self.open(count="1000.00")
        second_register = CashRegister.objects.create(branch=self.main, name="Second drawer")
        other = self.command(register_id=second_register.pk, opening_amount="100.00", expected=201)
        by_shift = {main["id"]: set(), other["id"]: set()}
        for shift_id, count, amount in ((main["id"], 51, "2.50"), (other["id"], 1, "9.00")):
            for index in range(count):
                expense = post_cash_expense(self.owner, self.business, shift=shift_id, revision=index + 1,
                    category=category.pk, title=f"Supplies {index}", amount=Decimal(amount), evidence="Synthetic")
                by_shift[shift_id].add(expense.data["id"])
        self.command(f'{main["id"]}/count/', revision=52, counted_amount="872.50")
        self.command(f'{other["id"]}/count/', revision=2, counted_amount="91.00")

        detail_url = f'{self.root}{main["id"]}/'
        first_page = self.client.get(detail_url, self.scope).data
        self.assertEqual(first_page["expenses"], "127.50")
        self.assertEqual(len(first_page["posted_expenses"]), 50)
        cursor = {"before": first_page["expenses_before"], "revision": first_page["revision"]}
        last_page = self.client.get(detail_url + "expenses/", self.scope | cursor)
        self.assertEqual(last_page.status_code, 200)
        self.assertIsNone(last_page.data["expenses_before"])
        self.assertEqual(len(last_page.data["posted_expenses"]), 1)
        self.assertEqual({row["id"] for row in first_page["posted_expenses"] + last_page.data["posted_expenses"]},
                         by_shift[main["id"]])
        self.assertEqual(self.client.get(detail_url + "expenses/", self.scope | cursor | {"revision": 1}).status_code, 409)

        history = self.history_preview(branch_id=self.main.pk)
        self.assertEqual(history["export"]["totals"]["expenses"], "136.50")
        shift_scope = self.scope | {"branch_id": self.main.pk, "revision": history["export"]["revision"]}
        shift_csv = self.client.get(self.root + "export/", shift_scope | {"export_format": "csv"})
        self.assertEqual({row["id"]: row["expenses"] for row in self.read_csv(shift_csv)},
                         {str(main["id"]): "127.50", str(other["id"]): "9.00"})
        shift_pdf = self.client.get(self.root + "export/", shift_scope | {"export_format": "pdf"})
        self.assertIn("127.50", " ".join(page.extract_text() for page in PdfReader(BytesIO(shift_pdf.content)).pages))
        shift_xlsx = self.client.get(self.root + "export/", shift_scope | {"export_format": "xlsx"})
        with BytesIO(shift_xlsx.content) as data:
            book = load_workbook(data, read_only=True)
            self.assertEqual(dict(book["Summary"].values)["expenses"], 136.50)
            book.close()

        endpoint = "/api/analytics/reports/cashflow/"
        day = timezone.localdate(timezone=ZoneInfo(self.business.timezone))
        scope = self.scope | {"branch": self.main.pk, "start": day, "end": day}
        report = self.client.get(endpoint, scope)
        self.assertEqual(report.status_code, 200, report.data)
        self.assertEqual(report.data["totals"]["expenses"], "136.50")
        scope["export_revision"] = report.data["revision"]
        for fmt in ("csv", "xlsx", "pdf"):
            response = self.client.get(endpoint, scope | {"export_format": fmt, "export_language": "ru"})
            self.assertEqual(response.status_code, 200)
            if fmt == "pdf":
                contents = " ".join(page.extract_text() for page in PdfReader(BytesIO(response.content)).pages)
                for shift_id, expenses in by_shift.items():
                    self.assertEqual(contents.count(f"Смена #{shift_id}\n"), len(expenses))
                continue
            if fmt == "csv":
                rows = list(csv.DictReader(StringIO(response.content.decode("utf-8-sig"))))
            else:
                book = load_workbook(BytesIO(response.content), read_only=True)
                header, *items = book["Movements"].values
                rows = [dict(zip(header, row, strict=True)) for row in items]
                book.close()
            self.assertEqual(len(rows), 52)
            for shift_id, expenses in by_shift.items():
                self.assertEqual({int(row["expense"]) for row in rows if int(row["expense_shift"]) == shift_id}, expenses)

    def test_history_filters_respect_scope_and_preserve_inactive_branch_history(self):
        first = self.open()
        register = CashRegister.objects.create(branch=self.second, name="Retired drawer")
        history = CashShift.objects.create(register=register, opened_by=self.owner, opening_amount=10)
        self.second.is_active = False
        self.second.save(update_fields=["is_active"])
        visible = self.client.get(self.root, self.scope | {"branch_id": self.second.pk})
        self.assertEqual(visible.status_code, 200, visible.data)
        self.assertEqual([row["id"] for row in visible.data["shifts"]], [history.pk])
        self.assertIn(self.second.pk, [row["id"] for row in visible.data["history_branches"]])
        self.assertNotIn(self.second.pk, [row["id"] for row in visible.data["branches"]])
        self.assertNotIn(register.pk, visible.data["available_register_ids"])
        for params in (
            {"register_id": register.pk, "branch_id": self.main.pk},
            {"opened_from": "2026-09-11", "opened_to": "2026-09-10"},
            {"opened_to": "9999-12-31"}, {"state": "unknown"},
        ):
            with self.subTest(params=params):
                self.assertEqual(self.client.get(self.root, self.scope | params).status_code, 400)
        self.client.force_authenticate(self.cashier)
        self.assertEqual(self.client.get(self.root, self.scope | {"branch_id": self.second.pk}).status_code, 400)
        self.assertEqual(self.client.get(self.root, self.scope | {"register_id": register.pk}).status_code, 400)
        owned = self.client.get(self.root, self.scope)
        self.assertEqual([row["id"] for row in owned.data["shifts"]], [first["id"]])

    def test_branch_scope_protects_the_cash_shift_detail_export_and_commit_after_preview(self):
        first_register = CashRegister.objects.create(branch=self.main, name="Scoped drawer")
        second_register = CashRegister.objects.create(branch=self.second, name="Restricted drawer")
        first = CashShift.objects.create(register=first_register, opening_amount=Decimal("101.00"), opened_by=self.owner)
        second = CashShift.objects.create(register=second_register, opening_amount=Decimal("987654.32"), opened_by=self.owner)
        second_scope = {"branch_id": self.second.pk}
        first_scope = {"branch_id": self.main.pk}
        detail = f"{self.root}{second.pk}/"
        owner_preview = self.history_preview(**second_scope)
        self.assertEqual(list(self.read_csv(self.download(owner_preview, **second_scope)))[0]["opening_amount"], "987654.32")

        self.client.force_authenticate(self.cashier)
        own = self.history_preview()
        self.assertEqual([row["id"] for row in own["shifts"]], [first.pk])
        local = self.client.get(f"{self.root}{first.pk}/", self.scope)
        self.assertEqual(Decimal(local.data["expected_amount"]), Decimal("101.00"))
        self.assertEqual([row["register"] for row in self.read_csv(self.download(own))], ["Scoped drawer"])
        for response in (
            self.client.get(detail, self.scope),
            self.client.get(self.root, self.scope | second_scope),
            self.download(owner_preview, **second_scope),
        ):
            self.assertIn(response.status_code, (400, 403, 404))
            self.assertNotIn(b"987654.32", response.content)
            self.assertNotIn("attachment", response.get("Content-Disposition", ""))

        allowed = self.member.branch_access
        allowed.branches.add(self.second)
        count = self.client.get(detail, self.scope)
        self.assertEqual(count.status_code, 200, count.data)
        pending_export = self.history_preview(**second_scope)
        snapshot = (Payment.objects.count(), FinancialEvent.objects.count(), CashShiftPayment.objects.count(),
                    AuditLog.objects.filter(business=self.business, metadata__kind="cash_shift_counted").count())
        allowed.branches.remove(self.second)

        self.command(f"{second.pk}/count/", counted_amount=count.data["expected_amount"],
                     revision=count.data["revision"], key="branch-revoked-after-preview", expected=404)
        denied = self.download(pending_export, **second_scope)
        self.assertEqual(denied.status_code, 400)
        self.assertNotIn(b"987654.32", denied.content)
        self.assertNotIn("attachment", denied.get("Content-Disposition", ""))
        second.refresh_from_db()
        self.assertEqual((second.state, second.revision, second.counted_amount), (CashShift.States.OPEN, 1, None))
        self.assertEqual((Payment.objects.count(), FinancialEvent.objects.count(), CashShiftPayment.objects.count(),
                          AuditLog.objects.filter(business=self.business, metadata__kind="cash_shift_counted").count()), snapshot)
        self.assertEqual([row["id"] for row in self.history_preview(**first_scope)["shifts"]], [first.pk])

    def test_single_shift_confirmation_and_no_second_cash_post(self):
        shift = self.open(count="20000.00")
        shift_url = f"{shift['id']}/"
        self.command(register_id=shift["register"]["id"], opening_amount="20000.00", expected=409)
        receipt = self.payment("40000.00")
        opening = CashShift.objects.get(pk=shift["id"]).opened_at
        Payment.objects.filter(pk=receipt.pk).update(occurred_at=opening.replace(second=0, microsecond=0))
        refund = self.payment("5000.00", original=receipt)
        self.payment("105", method="card")
        self.command(shift_url + "count/", counted_amount="55000.00", revision=1, expected=409)
        self.client.force_authenticate(self.cashier)
        link = self.command(shift_url + "link/", payment_id=receipt.pk, revision=1, key="receipt-once")
        self.assertEqual(self.command(shift_url + "link/", payment_id=receipt.pk, revision=1, key="receipt-once"), link)
        self.command(shift_url + "link/", payment_id=receipt.pk, revision=2, expected=400)
        link = self.command(shift_url + "link/", payment_id=refund.pk, revision=2)
        self.assertEqual(Decimal(link["expected_amount"]), Decimal("55000.00"))
        self.command(shift_url + "count/", counted_amount="54000.00", revision=3, expected=400)
        counted = self.command(shift_url + "count/", counted_amount="54000.00", reason="Confirmed cash difference", revision=3)
        self.assertEqual(counted["state"], "review")
        self.assertEqual(counted["difference"], "-1000.00")
        self.command(shift_url + "confirm/", revision=4, expected=403)
        self.client.force_authenticate(self.owner)
        closed = self.command(shift_url + "confirm/", revision=4, key="confirm-once")
        self.assertEqual(closed["state"], "closed")
        self.assertEqual(self.command(shift_url + "confirm/", revision=4, key="confirm-once"), closed)
        self.assertEqual(Payment.objects.count(), 3)
        self.assertEqual(CashShiftPayment.objects.count(), 2)
        summary = self.client.get(self.root, self.scope)
        self.assertEqual(summary.status_code, 200, summary.data)
        self.assertEqual(Decimal(summary.data["shifts"][0]["expected_amount"]), Decimal("55000.00"))
        self.assertTrue(AuditLog.objects.filter(business=self.business, metadata__kind="cash_shift_discrepancy_confirmed").exists())
        self.command(register_id=shift["register"]["id"], opening_amount="54000.00", expected=201)

    @override_settings(AI_ENABLED=False)
    def test_manual_payment_and_cash_shift_are_independent_of_disabled_integration_sources(self):
        BusinessCapability.objects.update_or_create(business=self.business, module_key="ai",
            defaults={"is_enabled": False})
        market = BusinessConnector.objects.create(business=self.business, name="Synthetic Market",
            provider=BusinessConnector.Providers.YANDEX_MARKET, capability=BusinessConnector.Capabilities.SALES,
            status=BusinessConnector.Statuses.DISABLED)
        erp = BusinessConnector.objects.create(business=self.business, name="Synthetic ERP",
            provider=BusinessConnector.Providers.ONE_C, capability=BusinessConnector.Capabilities.FINANCE,
            status=BusinessConnector.Statuses.DISABLED)
        self.business.financial_source_mode = "external"
        self.business.financial_connector = erp
        self.business.save(update_fields=["financial_source_mode", "financial_connector"])
        shift = self.open(count="20000.00")
        payload = self.scope | {"client": self.patient.pk, "appointment": self.visit.pk, "method": "cash",
            "currency": "KZT", "amount": "40000.00", "occurred_at": timezone.now().isoformat(),
            "submission_id": str(uuid4())}
        received = self.client.post("/api/client-payments/", payload, format="json")
        self.assertEqual(received.status_code, 201, received.data)
        route = f"{shift['id']}/"
        linked = self.command(route + "link/", payment_id=received.data["id"], revision=1)
        self.assertEqual(Decimal(linked["expected_amount"]), Decimal("60000.00"))
        closed = self.command(route + "count/", counted_amount="60000.00", revision=2)
        self.assertEqual(closed["state"], "closed")
        self.assertEqual(Payment.objects.get().pk, received.data["id"])
        self.assertEqual(FinancialEvent.objects.get().payment_id, received.data["id"])
        self.assertEqual(CashShiftPayment.objects.get().payment_id, received.data["id"])

        day = str(timezone.localdate(timezone=ZoneInfo(self.business.timezone)))
        params = self.scope | {"start": day, "end": day}
        dashboard_url = "/api/analytics/owner-dashboard/"
        disconnected = self.client.get(dashboard_url, params)
        self.assertEqual(disconnected.status_code, 200, disconnected.data)
        external = disconnected.data["financial"]
        self.assertEqual((external["state"], external["reason"], external["net_receipts"]),
                         ("unavailable", "unsupported_source", None))
        self.assertEqual(set(BusinessConnector.objects.filter(pk__in=(erp.pk, market.pk)).values_list("status", flat=True)),
                         {BusinessConnector.Statuses.DISABLED})

        self.business.financial_source_mode = "manual"
        self.business.financial_connector = None
        self.business.save(update_fields=["financial_source_mode", "financial_connector"])
        manual = self.client.get(dashboard_url, params)
        self.assertEqual(manual.status_code, 200, manual.data)
        self.assertEqual(manual.data["financial"]["state"], "available")
        self.assertEqual(Decimal(manual.data["financial"]["net_receipts"]), Decimal("40000.00"))

    def test_replay_requires_current_branch_access_and_inaccessible_payments_are_rejected(self):
        shift = self.open()
        foreign = User.objects.create_user(username="cash-foreign", email="cash-foreign@example.test")
        self.client.force_authenticate(foreign)
        self.assertEqual(self.client.get(self.root, self.scope).status_code, 403)
        self.client.force_authenticate(self.cashier)
        receipt = self.payment("13")
        other_visit = Appointment.objects.create(business=self.business, branch=self.second, client=self.patient,
            start_at=self.visit.start_at, end_at=self.visit.end_at)
        other_payment = self.payment("77", visit=other_visit)
        self.command(f"{shift['id']}/link/", payment_id=other_payment.pk, revision=1, expected=400)
        self.command(f"{shift['id']}/link/", payment_id=receipt.pk, revision=1, key="scoped-link")
        BranchAccess.objects.get(member=self.member).branches.set([self.second])
        self.command(f"{shift['id']}/link/", payment_id=receipt.pk, revision=1, key="scoped-link", expected=404)
        self.assertEqual(self.client.get(f"{self.root}{shift['id']}/", self.scope).status_code, 404)

    def test_equal_count_closes_immediately_and_audit_failure_rolls_back(self):
        shift = self.open()
        with patch("apps.payments.cash_shifts.write_actor_audit_log", side_effect=RuntimeError("Audit unavailable")):
            self.command(f"{shift['id']}/count/", counted_amount="50", revision=1, expected=500)
        self.assertEqual(CashShift.objects.get(pk=shift["id"]).state, CashShift.States.OPEN)
        closed = self.command(f"{shift['id']}/count/", counted_amount="50", revision=1)
        self.assertEqual(closed["state"], "closed")
        self.assertEqual(Decimal(closed["difference"]), 0)
