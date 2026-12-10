import csv
from datetime import date, datetime, UTC, timedelta
from decimal import Decimal
from hashlib import sha256
from io import BytesIO, StringIO
from unittest.mock import patch
from uuid import uuid4
from zoneinfo import ZoneInfo

from django.test import TestCase, override_settings
from django.utils import timezone
from openpyxl import load_workbook
from pypdf import PdfReader

from apps.accounts.models import User
from apps.analytics.tests_manual_finance import SelectedFinancialSourceFixtures
from apps.branches.models import Branch, BranchAccess
from apps.businesses.access import ensure_default_roles
from apps.businesses.models import BusinessMember
from apps.core.export_jobs import process_export_job
from apps.core.models import AuditLog, ExportJob
from apps.scheduling.models import Appointment, Resource, VisitPlan
from .cash_models import CashRegister, CashShiftPayment
from .cash_shifts import confirm_discrepancy, count_shift, link_payment, open_shift
from .finance_account_models import FinanceAccount
from .finance_expense_models import ExpenseCategory, FinanceExpenseDraft
from .finance_transfer_models import FinanceTransferDraft
from .financial_events import record_manual_payment_event, record_plan_allocation_event
from .models import FinancialEvent, Payment, PlanAllocation, PlanTerms


@override_settings(DENTAL_FINANCIAL_EVENTS_ENABLED=True)
class CashflowReportTests(SelectedFinancialSourceFixtures, TestCase):
    url = "/api/analytics/reports/cashflow/"

    def setUp(self):
        super().setUp()
        self.business.business_type = "dentistry"
        self.business.timezone = "Asia/Qyzylorda"
        self.business.save(update_fields=["business_type", "timezone"])
        self.first = Branch.objects.create(business=self.business, name="First")
        self.second = Branch.objects.create(business=self.business, name="Second")
        self.previous = datetime(2025, 12, 31, 18, 40, tzinfo=UTC)
        self.next_month = datetime(2025, 12, 31, 19, 10, tzinfo=UTC)

    def add_movement(self, amount, *, at, branch, kind="receipt", original=None, plan=None, method="cash",
                     doctor=None, registrar=None):
        payment = self.payment(amount, occurred_at=at, kind=kind, original=original)
        appt = Appointment.objects.create(business=self.business, client=self.person, branch=branch, resource=doctor,
            start_at=at, end_at=at + timedelta(minutes=30))
        payment.appointment = appt
        payment.method = method
        payment.plan = plan
        payment.created_by = registrar or self.owner
        payment.save(update_fields=["appointment", "method", "plan", "created_by"])
        record_manual_payment_event(payment)
        FinancialEvent.objects.filter(payment=payment).update(recorded_at=at)
        return payment

    def report(self, **params):
        return self.api.get(self.url, {"business": self.business.pk, "start": "2025-12-01",
            "end": "2026-01-31", **params})

    def add_bulk_test_receipts(self, count):
        at = self.next_month
        day = at.astimezone(ZoneInfo(self.business.timezone)).date()
        visit = Appointment.objects.create(business=self.business, client=self.person, branch=self.first,
            start_at=at, end_at=at + timedelta(minutes=30))
        payments = Payment.objects.bulk_create([
            Payment(business=self.business, client=self.person, appointment=visit, kind=Payment.Kinds.RECEIPT,
                amount=Decimal("1.25"), currency="KZT", occurred_at=at, method=Payment.Methods.CASH,
                submission_id=uuid4(), request_hash="synthetic-cashflow", created_by=self.owner)
            for _ in range(count)
        ])
        with patch("django.utils.timezone.now", return_value=at):
            FinancialEvent.objects.bulk_create([
                FinancialEvent(business=self.business, branch=self.first, payment=payment, kind=payment.kind,
                    amount=payment.amount, currency=payment.currency, occurred_at=at, effective_date=day,
                    business_timezone=self.business.timezone, correlation_id=str(payment.submission_id), actor=self.owner)
                for payment in payments
            ])

    def queue_cashflow_export(self, **filters):
        with patch("apps.core.tasks.process_export_job_task.delay") as dispatch, self.captureOnCommitCallbacks(execute=True):
            response = self.api.post(self.url, {"business": self.business.pk, "start": "2026-01-01",
                                               "end": "2026-01-01", **filters}, format="json")
        self.assertEqual(response.status_code, 202, response.data)
        job = ExportJob.objects.get(pk=response.data["id"])
        dispatch.assert_called_once_with(job.pk)
        self.assertEqual(job.status, ExportJob.Statuses.PENDING)
        self.assertFalse(job.result_file)
        return job

    def pair_preview_setup(self):
        self.previous = self.next_month
        self.next_month += timedelta(minutes=20)
        shift_id, receipt = self.close_test_shift(opening="20.00", counted="55.00")
        register = CashRegister.objects.get(branch=self.first)
        day = self.previous.astimezone(ZoneInfo(self.business.timezone)).date()
        category = ExpenseCategory.objects.create(business=self.business, name="Synthetic", name_key="synthetic")
        expense = FinanceExpenseDraft.objects.create(business=self.business, branch=self.first, category=category,
            cash_register=register, title="Cash expense", source_date=day, amount="5.00", currency="KZT",
            evidence="Synthetic document", created_by=self.owner)
        bank = FinanceAccount.objects.create(business=self.business, branch=self.first, name="Pilot bank", name_key="pilot bank",
                                              kind="bank", currency="KZT", created_by=self.owner)
        transfer = FinanceTransferDraft.objects.create(business=self.business, source_register=register,
            destination_account=bank, amount="10.00", currency="KZT", transfer_date=day, reason="Synthetic transfer",
            created_by=self.owner)
        self.pair_control = {"business": self.business.pk, "shift": shift_id, "bank": bank.pk,
                             "expense": expense.pk, "transfer": transfer.pk, "bank_opening": "100.00", "bank_control": "110.00"}
        return expense, transfer, receipt

    def pair_preview(self, **changes):
        return self.api.post("/api/finance-accounts/cashflow-preview/", self.pair_control | changes, format="json")

    def test_pair_preview_reconciles_selected_drafts_without_changing_posted_cashflow(self):
        self.pair_preview_setup()
        self.add_movement("40.00", at=self.next_month, branch=self.first, method="card")
        before = self.report(branch=self.first.pk).data
        models = (Payment, FinancialEvent, FinanceExpenseDraft, FinanceTransferDraft, CashShiftPayment, AuditLog)
        counts = [model.objects.count() for model in models]
        response = self.pair_preview()
        self.assertEqual(response.status_code, 200, response.data)
        self.assertEqual(response["Cache-Control"], "private, no-store")
        result = response.data
        self.assertEqual((result["state"], result["net"], result["internal_net"]), ("preview", "45.00", "0.00"))
        self.assertEqual(result["cash"], {"name": "Pilot drawer", "opening": "20.00", "recorded": "50.00",
            "expense": "5.00", "transfer": "-10.00", "closing": "55.00", "control": "55.00", "difference": "0.00"})
        self.assertEqual(result["bank"], {"name": "Pilot bank", "opening": "100.00", "recorded": None,
            "expense": "0.00", "transfer": "10.00", "closing": "110.00", "control": "110.00", "difference": "0.00"})
        self.assertEqual(self.pair_preview().data, result)
        self.assertEqual(self.report(branch=self.first.pk).data, before)
        self.assertEqual((before["totals"]["net"], before["totals"]["closing"]), ("90.00", None))
        self.assertEqual([model.objects.count() for model in models], counts)

    def test_pair_preview_keeps_missing_controls_unknown_and_accepts_reverse_transfer(self):
        expense, transfer, receipt = self.pair_preview_setup()
        register, bank = transfer.source_register, transfer.destination_account
        FinanceTransferDraft.objects.filter(pk=transfer.pk).update(source_account=bank, destination_register=register,
                                                                   source_register=None, destination_account=None)
        FinanceExpenseDraft.objects.filter(pk=expense.pk).update(cash_register=None, account=bank)
        unknown = self.pair_preview(bank_opening=None, bank_control="0.00").data
        self.assertEqual((unknown["cash"]["closing"], unknown["cash"]["difference"]), ("80.00", "-25.00"))
        self.assertEqual((unknown["bank"]["opening"], unknown["bank"]["closing"], unknown["bank"]["difference"],
                          unknown["bank"]["control"]), (None, None, None, "0.00"))
        result = self.pair_preview(bank_opening="0.00", bank_control="0.00").data
        self.assertEqual((result["bank"]["closing"], result["bank"]["difference"], result["internal_net"]),
                         ("-15.00", "15.00", "0.00"))
        FinancialEvent.objects.filter(payment=receipt).delete()
        self.assertEqual(self.pair_preview().data, {"state": "incomplete_shift"})

    def test_pair_preview_filters_choices_and_denies_out_of_scope_data(self):
        expense, transfer, _ = self.pair_preview_setup()
        foreign_branch_bank = FinanceAccount.objects.create(business=self.business, branch=self.second,
            name="Other branch", name_key="other", kind="bank", currency="KZT", created_by=self.owner)
        path = "/api/finance-accounts/cashflow-preview/"
        scope = {key: self.pair_control[key] for key in ("business", "shift", "bank")}
        options = self.api.get(path, scope).data
        self.assertEqual([row["id"] for row in options["expenses"]["items"]], [expense.pk])
        self.assertEqual([row["id"] for row in options["transfers"]["items"]], [transfer.pk])
        self.assertEqual(self.pair_preview(bank=foreign_branch_bank.pk).status_code, 404)
        FinanceTransferDraft.objects.filter(pk=transfer.pk).update(transfer_date=transfer.transfer_date + timedelta(days=1))
        self.assertEqual(self.pair_preview().status_code, 404)
        self.api.force_authenticate(self.other_owner)
        self.assertEqual(self.api.get(path, scope).status_code, 403)
        self.assertEqual(self.pair_preview().status_code, 403)

    def test_background_cashflow_uses_report_filters_and_controls_the_download(self):
        payment = self.add_movement("30.50", at=self.next_month, branch=self.first)
        self.add_movement("4.25", at=self.next_month, branch=self.first, kind="refund", original=payment)
        self.add_movement("800.00", at=self.previous, branch=self.first)
        self.add_movement("900.00", at=self.next_month, branch=self.second)
        self.add_movement("700.00", at=self.next_month, branch=self.first, method="card")
        job = self.queue_cashflow_export(branch=self.first.pk, method="cash")
        url = f"/api/export-jobs/{job.pk}/download/"
        params = {"business": self.business.pk}
        self.assertNotEqual(self.api.get(url, params).status_code, 200)
        result = process_export_job(job.pk)
        self.assertEqual(result.status, ExportJob.Statuses.SUCCEEDED, result.error)
        self.assertEqual(result.row_count, 2)
        self.assertEqual(process_export_job(job.pk).result_file.name, result.result_file.name)
        response = self.api.get(url, params)
        self.assertEqual(response.status_code, 200)
        self.assertEqual(response["Cache-Control"], "private, no-store")
        content = b"".join(response.streaming_content)
        rows = list(csv.DictReader(StringIO(content.decode("utf-8-sig"))))
        report = self.report(**params, start="2026-01-01", end="2026-01-01", branch=self.first.pk, method="cash").data
        self.assertEqual([row["id"] for row in rows], [str(row["id"]) for row in report["rows"]])
        self.assertEqual(result.parameters_json["cashflow_control"], report["totals"] | {
            "sha256": sha256(content).hexdigest(), "currency": "KZT",
        })
        detail = self.api.get(f"/api/export-jobs/{job.pk}/", params)
        self.assertEqual(detail.data["parameters_json"]["cashflow_control"], result.parameters_json["cashflow_control"])
        self.api.force_authenticate(self.other_owner)
        self.assertIn(self.api.get(url, params).status_code, (403, 404))

    @override_settings(EXPORT_MAX_ROWS=2)
    def test_background_cashflow_over_the_scoped_limit_publishes_no_file_or_controls(self):
        self.add_bulk_test_receipts(3)
        job = self.queue_cashflow_export(branch=self.first.pk)
        with self.assertLogs("apps.core.export_jobs", level="ERROR"):
            result = process_export_job(job.pk)
        self.assertEqual(result.status, ExportJob.Statuses.FAILED)
        self.assertFalse(result.result_file)
        self.assertNotIn("cashflow_control", result.parameters_json)
        self.assertIn("2", result.error)

    def test_background_cashflow_rechecks_staff_scope_at_generation_and_download(self):
        self.add_movement("12.00", at=self.next_month, branch=self.first)
        member = BusinessMember.objects.create(business=self.business, user=self.other_owner, role="manager",
            crm_access={resource: {"view": "business"} for resource in
                        ("analytics", "appointments", "billing", "clients", "payments")})
        grant = BranchAccess.objects.create(member=member, all_branches=True)
        grant.branches.add(self.first)
        self.api.force_authenticate(self.other_owner)
        ready = self.queue_cashflow_export(branch=self.first.pk)
        waiting = self.queue_cashflow_export(branch=self.first.pk)
        self.assertEqual(process_export_job(ready.pk).status, ExportJob.Statuses.SUCCEEDED)
        grant.all_branches = False
        grant.save(update_fields=["all_branches"])
        with self.assertLogs("apps.core.export_jobs", level="ERROR"):
            result = process_export_job(waiting.pk)
        self.assertEqual(result.status, ExportJob.Statuses.FAILED)
        self.assertFalse(result.result_file)
        response = self.api.get(f"/api/export-jobs/{ready.pk}/download/", {"business": self.business.pk})
        self.assertIn(response.status_code, (403, 404))

    def test_versioned_cashflow_export_matches_all_thousand_rows_and_rechecks_scope(self):
        self.add_bulk_test_receipts(1000)
        self.add_movement("73.00", at=self.next_month, branch=self.second)
        member = BusinessMember.objects.create(business=self.business, user=self.other_owner, role="manager",
            crm_access={resource: {"view": "business"} for resource in
                        ("analytics", "appointments", "billing", "clients", "payments")})
        grant = BranchAccess.objects.create(member=member, all_branches=True)
        grant.branches.add(self.first)
        self.api.force_authenticate(self.other_owner)
        filters = {"branch": self.first.pk}
        response = self.report(**filters)
        self.assertEqual(response.status_code, 200, response.data)
        report = response.data
        self.assertEqual(len(report["rows"]), 1000)
        self.assertEqual(report["totals"]["net"], "1250.00")
        query = filters | {"export_revision": report["revision"]}
        download = self.report(**query)
        self.assertEqual(download.status_code, 200, download.content[:500])
        rows = list(csv.DictReader(StringIO(download.content.decode("utf-8"))))
        self.assertEqual([row["id"] for row in rows], [str(row["id"]) for row in report["rows"]])
        self.assertEqual({row["branch"] for row in rows}, {str(self.first.pk)})
        self.assertEqual(sum(Decimal(row["amount"]) for row in rows), Decimal(report["totals"]["net"]))
        self.add_movement("2.00", at=self.next_month, branch=self.second)
        self.assertEqual(self.report(**query).content, download.content)
        self.add_movement("2.00", at=self.next_month, branch=self.first)
        self.assertEqual(self.report(**query).status_code, 409)
        current = self.report(**filters).data
        audit = AuditLog.objects.filter(business=self.business, actor=self.other_owner, metadata__report="cashflow")
        existing_records = list(audit.order_by("pk").values_list("pk", "created_at", "metadata"))
        self.assertEqual(len(existing_records), 2)
        self.assertEqual([(metadata["format"], metadata["count"]) for _, _, metadata in existing_records],
                         [("csv", 1000), ("csv", 1000)])
        grant.all_branches = False
        grant.save(update_fields=["all_branches"])
        self.assertEqual(self.report(**filters).status_code, 403)
        group, = current["groups"]
        for selection in ({"export_revision": current["revision"]},
                          {"export_revision": group["revision"], "export_group": group["date"]}):
            for export_format in ("csv", "xlsx", "pdf"):
                denied = self.report(**filters, **selection, export_format=export_format)
                self.assertEqual(denied.status_code, 403)
                self.assertNotIn("Content-Disposition", denied)
                self.assertNotIn("rows", denied.data)
                self.assertNotIn("totals", denied.data)
        self.assertEqual(list(audit.order_by("pk").values_list("pk", "created_at", "metadata")), existing_records)

    def test_report_sums_published_money_by_date_branch_and_method(self):
        plan = VisitPlan.objects.create(business=self.business, client=self.person,
                                        responsible_user=self.owner, created_by=self.owner)
        terms = PlanTerms.objects.create(plan=plan, revision=1, mode="per_visit", currency="KZT",
            total="60.00", lines=[], composition={}, reason="Test", consent=True, actor=self.owner)
        advance = self.add_movement("60.00", at=self.previous, branch=self.first, plan=plan)
        alloc = PlanAllocation.objects.create(receipt=advance, terms=terms, appointment=advance.appointment,
            amount=Decimal("60.00"), actor=self.owner)
        record_plan_allocation_event(alloc)
        FinancialEvent.objects.filter(allocation=alloc).update(
            recorded_at=self.next_month, effective_date=date(2026, 1, 1), occurred_at=self.next_month)
        other = self.add_movement("40.00", at=self.next_month, branch=self.second, method="card")
        self.add_movement("10.00", at=self.next_month, branch=self.second, kind="refund", original=other, method="card")
        result = self.report(group_by="month")
        self.assertEqual(result.status_code, 200, result.data)
        summary = result.data
        self.assertEqual(result["Cache-Control"], "private, no-store")
        self.assertEqual(summary["totals"], {"receipts": "100.00", "refunds": "10.00", "net": "90.00",
                                             "opening": None, "closing": None})
        self.assertEqual([(row["date"], row["net"]) for row in summary["groups"]],
                         [("2025-12-01", "60.00"), ("2026-01-01", "30.00")])
        self.assertEqual(len(summary["rows"]), 3)
        self.assertEqual(summary["rows"][0]["payment"], advance.pk)
        self.assertEqual(summary["rows"][0]["source_date"], "2025-12-31")
        self.assertEqual(self.report(branch=self.first.pk).data["totals"]["net"], "60.00")
        self.assertEqual(self.report(branch=self.second.pk, method="cash").data["rows"], [])
        self.assertEqual(self.report(method="card").data["totals"]["net"], "30.00")
        self.assertEqual(self.report(start="2026-01-01").data["totals"]["receipts"], "40.00")
        download = self.report(group_by="month", export_revision=summary["revision"])
        self.assertEqual(download.status_code, 200)
        self.assertEqual(len(download.content.splitlines()), 4)
        self.assertIn(b",receipt,60.00,", download.content)
        self.assertEqual(self.report(group_by="week", export_revision=summary["revision"]).status_code, 409)

    def test_report_enforces_business_rights_and_branch_filter(self):
        foreign = Branch.objects.create(business=self.other_business, name="Foreign")
        self.assertEqual(self.report(branch=foreign.pk).status_code, 400)
        self.api.force_authenticate(self.other_owner)
        self.assertEqual(self.report().status_code, 403)

    def shift_check(self, **params):
        return self.api.get(self.url + "cash-shift-check/", {"business": self.business.pk,
            "start": "2025-12-31", "end": "2026-01-01", **params})

    def close_test_shift(self, *, opening, counted, movements=True):
        register = CashRegister.objects.create(branch=self.first, name="Pilot drawer")
        actor_scope = {"actor": self.owner, "business": self.business}
        with patch("django.utils.timezone.now", return_value=self.previous):
            shift = open_shift(**actor_scope, register_id=register.pk, opening_amount=Decimal(opening)).resource
        shift_scope = {**actor_scope, "shift_id": shift.pk}
        revision = shift.revision
        receipt = None
        if movements:
            with patch("django.utils.timezone.now", return_value=self.previous + timedelta(minutes=10)):
                receipt = self.add_movement("60.00", at=timezone.now(), branch=self.first)
                revision = link_payment(**shift_scope, payment_id=receipt.pk, revision=revision).resource.revision
            with patch("django.utils.timezone.now", return_value=self.next_month):
                refund = self.add_movement("10.00", at=timezone.now(), branch=self.first, kind="refund", original=receipt)
                revision = link_payment(**shift_scope, payment_id=refund.pk, revision=revision).resource.revision
        with patch("django.utils.timezone.now", return_value=self.next_month + timedelta(minutes=10)):
            count = count_shift(**shift_scope, revision=revision, counted_amount=Decimal(counted),
                                reason="Physical cash count differs").resource
            if count.state == count.States.REVIEW:
                confirm_discrepancy(**shift_scope, revision=count.revision)
        return shift.pk, receipt

    def test_closed_cash_shift_checks_posted_movements_and_keeps_period_balances_unknown(self):
        shift_id, _ = self.close_test_shift(opening="20.00", counted="70.00")
        self.add_movement("80.00", at=self.next_month, branch=self.second)
        self.add_movement("500.00", at=self.next_month, branch=self.first, method="card")
        counts = (Payment.objects.count(), FinancialEvent.objects.count(), CashShiftPayment.objects.count(), AuditLog.objects.count())
        self.assertEqual([row["id"] for row in self.shift_check().data["shifts"]], [shift_id])
        response = self.shift_check(shift=shift_id, branch=self.first.pk)
        self.assertEqual(response.status_code, 200, response.data)
        self.assertEqual(response["Cache-Control"], "private, no-store")
        self.assertEqual({key: response.data[key] for key in ("state", "opening", "receipts", "refunds", "net",
                                                               "closing", "counted", "difference")}, {
            "state": "balanced", "opening": "20.00", "receipts": "60.00", "refunds": "10.00", "net": "50.00",
            "closing": "70.00", "counted": "70.00", "difference": "0.00",
        })
        totals = self.report(branch=self.first.pk, method="cash", group_by="month").data["totals"]
        self.assertEqual((totals["net"], totals["opening"], totals["closing"]), ("50.00", None, None))
        self.assertEqual(self.shift_check(start="2026-01-01").data, {"shifts": [], "more": False})
        self.assertEqual(self.shift_check(end="2025-12-31", shift=shift_id).status_code, 404)
        self.assertEqual(self.shift_check(branch=self.second.pk, shift=shift_id).status_code, 404)
        foreign = Branch.objects.create(business=self.other_business, name="Foreign")
        self.assertEqual(self.shift_check(branch=foreign.pk).status_code, 400)
        self.api.force_authenticate(self.other_owner)
        self.assertEqual(self.shift_check(shift=shift_id).status_code, 403)
        self.assertEqual((Payment.objects.count(), FinancialEvent.objects.count(), CashShiftPayment.objects.count(),
                          AuditLog.objects.count()), counts)

    def test_closed_cash_shift_detects_discrepancy_and_requires_each_posted_fact(self):
        shift_id, receipt = self.close_test_shift(opening="20.00", counted="69.50")
        verified = self.shift_check(shift=shift_id).data
        self.assertEqual((verified["state"], verified["closing"], verified["difference"]),
                         ("difference", "70.00", "-0.50"))
        fact = FinancialEvent.objects.filter(payment=receipt)
        with self.subTest("journal amount differs from the linked payment"):
            fact.update(amount=Decimal("61.00"))
            self.assert_incomplete_shift(shift_id)
        with self.subTest("journal fact was recorded after the physical count"):
            fact.update(amount=Decimal("60.00"), recorded_at=self.next_month + timedelta(minutes=11))
            self.assert_incomplete_shift(shift_id)
        with self.subTest("journal fact belongs to another branch"):
            fact.update(branch=self.second, recorded_at=receipt.occurred_at)
            self.assert_incomplete_shift(shift_id)

    def assert_incomplete_shift(self, shift_id):
        result = self.shift_check(shift=shift_id).data
        self.assertEqual((result["state"], result["opening"], result["counted"]), ("incomplete", "20.00", "69.50"))
        self.assertTrue(all(result[key] is None for key in ("net", "receipts", "refunds", "closing", "difference")))

    def test_closed_cash_shift_uses_exact_posting_time_for_same_day_adjustments(self):
        periods_url = "/api/financial-periods/"
        scope = {"business": self.business.pk}

        def period_command(path, key, status=201, **data):
            result = self.api.post(periods_url + path, scope | data, format="json", HTTP_IDEMPOTENCY_KEY=key)
            self.assertEqual(result.status_code, status, result.data)
            return result.data

        actor_scope = {"actor": self.owner, "business": self.business}
        with patch("django.utils.timezone.now", return_value=self.previous):
            original = period_command("", "original", start="2025-12-01", end="2026-01-01")
            target = period_command("", "target", start="2026-01-01", end="2026-02-01")
            shifts = []
            for branch in (self.first, self.second):
                register = CashRegister.objects.create(branch=branch, name="Overnight drawer")
                shift = open_shift(**actor_scope, register_id=register.pk, opening_amount=Decimal("20.00")).resource
                shifts.append((branch, shift))
        with patch("django.utils.timezone.now", return_value=self.next_month):
            original_path = f"{original['id']}/"
            preview = self.api.get(periods_url + original_path, scope)
            self.assertEqual(preview.status_code, 200, preview.data)
            period_command(original_path + "close/", "close", status=200,
                           revision=preview.data["report"]["revision"], acknowledged=True)
            receipts = []
            for branch, shift in shifts:
                receipt = self.add_movement("50.00", at=self.previous + timedelta(minutes=10), branch=branch)
                facts = FinancialEvent.objects.filter(payment=receipt)
                facts.update(recorded_at=timezone.now())
                linked = link_payment(**actor_scope, shift_id=shift.pk, payment_id=receipt.pk,
                                      revision=shift.revision).resource
                receipts.append((receipt.pk, facts.get().pk, linked))
        (_, before_event, before_shift), (_, after_event, after_shift) = receipts

        def post_adjustment(event_id, minutes, key):
            with patch("django.utils.timezone.now", return_value=self.next_month + timedelta(minutes=minutes)):
                period_command(original_path + "post-late/", key, target_id=target["id"], event_id=event_id,
                               posting_date="2026-01-01", reason="Post the receipt to the open period")

        post_adjustment(before_event, 5, "before-count")
        with patch("django.utils.timezone.now", return_value=self.next_month + timedelta(minutes=10)):
            for _, _, shift in receipts:
                count_shift(**actor_scope, shift_id=shift.pk, revision=shift.revision,
                            counted_amount=Decimal("70.00"), reason="")
        post_adjustment(after_event, 20, "after-count")

        report = self.report(start="2026-01-01", end="2026-01-01").data
        self.assertEqual([(row["payment"], row["source_date"], row["posting_date"]) for row in report["rows"]],
                         [(payment_id, "2025-12-31", "2026-01-01") for payment_id, _, _ in receipts])
        for shift, expected in ((before_shift, ("balanced", "70.00")), (after_shift, ("incomplete", None))):
            result = self.shift_check(shift=shift.pk).data
            self.assertEqual(result["counted"], "70.00")
            self.assertEqual((result["state"], result["closing"]), expected)

    def test_closed_cash_shift_accepts_confirmed_zero_and_rechecks_branch_grants(self):
        shift_id, _ = self.close_test_shift(opening="0.00", counted="0.00", movements=False)
        ensure_default_roles(self.business)
        actor = User.objects.create_user(username="shift-cashflow", email="shift-cashflow@example.test")
        member = BusinessMember.objects.create(business=self.business, user=actor, role=BusinessMember.Roles.ADMIN,
            business_role=self.business.roles.get(preset_key=BusinessMember.Roles.ADMIN),
            crm_access={resource: {"view": "business"} for resource in
                        ("analytics", "appointments", "billing", "clients", "payments")})
        grant = BranchAccess.objects.create(member=member, all_branches=True)
        grant.branches.add(self.first)
        self.api.force_authenticate(actor)
        result = self.shift_check(shift=shift_id).data
        self.assertEqual((result["state"], result["net"], result["closing"]), ("balanced", "0.00", "0.00"))
        grant.all_branches = False
        grant.save(update_fields=["all_branches"])
        denied = self.shift_check(shift=shift_id)
        self.assertEqual(denied.status_code, 403, denied.data)
        self.assertNotIn("counted", denied.data)

    def test_today_branch_totals_require_actual_network_finance_access(self):
        now = timezone.now()
        today = now.astimezone(ZoneInfo(self.business.timezone)).date().isoformat()
        receipt = self.add_movement("90000.00", at=now, branch=self.first)
        refund = self.add_movement("15000.00", at=now, branch=self.first, kind="refund", original=receipt)
        self.add_movement("50000.00", at=now, branch=self.second)
        self.add_movement("60000.00", at=now - timedelta(days=1), branch=self.first)
        scope = {"start": today, "end": today, "branch": self.first.pk}
        ensure_default_roles(self.business)
        for role in (BusinessMember.Roles.ADMIN, BusinessMember.Roles.OPERATOR, BusinessMember.Roles.ACCOUNTANT):
            with self.subTest(role=role):
                actor = User.objects.create_user(username=f"daily-{role}", email=f"daily-{role}@example.test")
                member = BusinessMember.objects.create(business=self.business, user=actor, role=role,
                    business_role=self.business.roles.get(preset_key=role))
                grant = BranchAccess.objects.create(member=member, all_branches=True)
                grant.branches.add(self.first)
                self.api.force_authenticate(actor)
                response = self.report(**scope)
                self.assertEqual(response.status_code, 403, response.data)
                self.assertNotIn("totals", response.data)
                if role == BusinessMember.Roles.ADMIN:
                    member.crm_access = {resource: {"view": "business"} for resource in
                                         ("analytics", "appointments", "billing", "clients", "payments")}
                    member.save(update_fields=["crm_access"])
                    granted = self.report(**scope)
                    self.assertEqual(granted.status_code, 200, granted.data)
                    self.assertEqual([row["payment"] for row in granted.data["rows"]], [receipt.pk, refund.pk])
                    totals = granted.data["totals"]
                    self.assertEqual((totals["receipts"], totals["refunds"], totals["net"]),
                                     ("90000.00", "15000.00", "75000.00"))
                    grant.all_branches = False
                    grant.save(update_fields=["all_branches"])
                    self.assertEqual(self.report(**scope).status_code, 403)

    def test_daily_payment_filters_and_csv_follow_appointment_and_registrar_permissions(self):
        doctor = Resource.objects.create(business=self.business, name="First clinician")
        other_doctor = Resource.objects.create(business=self.business, name="Second clinician")
        foreign_doctor = Resource.objects.create(business=self.other_business, name="Foreign clinician")
        member = BusinessMember.objects.create(business=self.business, user=self.other_owner, role="manager",
            crm_access={resource: {"view": "business"} for resource in
                        ("analytics", "appointments", "billing", "clients", "payments", "team")})
        BranchAccess.objects.create(member=member, all_branches=True)
        cash = self.add_movement("90", at=self.next_month, branch=self.first, doctor=doctor)
        refund = self.add_movement("15", at=self.next_month, branch=self.first, doctor=doctor,
                                   kind="refund", original=cash)
        self.add_movement("12", at=self.next_month, branch=self.first, doctor=other_doctor)
        self.add_movement("18", at=self.next_month, branch=self.first, doctor=doctor, registrar=self.other_owner)
        self.add_movement("22", at=self.next_month, branch=self.first, doctor=doctor, method="card")
        self.add_movement("39", at=self.next_month, branch=self.second, doctor=doctor)

        self.api.force_authenticate(self.other_owner)
        filters = {"start": "2026-01-01", "end": "2026-01-01", "branch": self.first.pk, "method": "cash",
                   "doctor_id": doctor.pk, "registrar_id": self.owner.pk}
        response = self.report(**filters)
        self.assertEqual(response.status_code, 200, response.data)
        report = response.data
        self.assertEqual((report["totals"]["receipts"], report["totals"]["refunds"], report["totals"]["net"]),
                         ("90.00", "15.00", "75.00"))
        self.assertEqual([item["payment"] for item in report["rows"]], [cash.pk, refund.pk])
        self.assertEqual({item["fiscal_status"] for item in report["rows"]}, {"unknown"})
        self.assertEqual({item["id"] for item in report["doctors"]}, {doctor.pk, other_doctor.pk})
        self.assertEqual({item["id"] for item in report["registrars"]}, {self.owner.pk, self.other_owner.pk})
        export = filters | {"export_revision": report["revision"]}
        download = self.report(**export)
        self.assertEqual(download.status_code, 200)
        self.assertEqual(
            [(row["payment"], row["doctor_id"], row["registrar_id"], row["fiscal_status"])
             for row in csv.DictReader(StringIO(download.content.decode("utf-8")))],
            [(str(payment.pk), str(doctor.pk), str(self.owner.pk), "unknown") for payment in (cash, refund)],
        )
        self.assertEqual(self.report(**(export | {"doctor_id": other_doctor.pk})).status_code, 409)
        self.assertEqual(self.report(**(filters | {"doctor_id": foreign_doctor.pk})).data["rows"], [])

        member.crm_access["team"] = {"view": "none"}
        member.save(update_fields=["crm_access"])
        self.assertEqual(self.report(**export).status_code, 403)
        filters.pop("registrar_id")
        visible = self.report(**filters)
        self.assertEqual(visible.status_code, 200, visible.data)
        self.assertNotIn("registrars", visible.data)
        self.assertNotIn("registrar_name", visible.data["rows"][0])
        restricted = self.report(**filters, export_revision=visible.data["revision"])
        self.assertEqual(restricted.status_code, 200)
        self.assertNotIn(b"registrar_id", restricted.content.splitlines()[0])

    def test_group_download_matches_exact_visible_movements_and_validates_version(self):
        december = self.add_movement("60.00", at=self.previous, branch=self.first)
        january = self.add_movement("40.00", at=self.next_month, branch=self.first)
        refund = self.add_movement("10.00", at=self.next_month, branch=self.first, kind="refund", original=january)
        self.add_movement("20.00", at=self.next_month, branch=self.second)
        filters = {"group_by": "month", "branch": self.first.pk, "method": "cash"}
        report = self.report(**filters).data
        january_group = report["groups"][1]
        self.assertEqual((january_group["date"], january_group["net"]), ("2026-01-01", "30.00"))
        self.assertEqual((january_group["opening"], january_group["closing"]), (None, None))
        params = filters | {"export_group": january_group["date"], "export_revision": january_group["revision"]}
        downloaded = self.report(**params)
        self.assertEqual(downloaded.status_code, 200, downloaded.content)
        rows = list(csv.DictReader(StringIO(downloaded.content.decode("utf-8"))))
        self.assertEqual([(row["payment"], row["kind"], row["amount"]) for row in rows],
                         [(str(january.pk), "receipt", "40.00"), (str(refund.pk), "refund", "10.00")])
        self.assertEqual({row["group"] for row in rows}, {"2026-01-01"})
        self.assertTrue(AuditLog.objects.filter(business=self.business, metadata__report="cashflow",
                                                metadata__group="2026-01-01", metadata__count=2).exists())
        self.assertEqual(self.report(**(params | {"export_group": "2025-12-01"})).status_code, 409)
        self.assertEqual(self.report(**(params | {"export_revision": report["revision"]})).status_code, 409)
        self.assertEqual(self.report(**(params | {"group_by": "week"})).status_code, 409)
        self.assertEqual(self.report(**filters, export_group=january_group["date"]).status_code, 400)
        week = self.report(**(filters | {"group_by": "week"})).data["groups"][0]
        self.assertEqual((week["date"], week["net"]), ("2025-12-29", "90.00"))
        FinancialEvent.objects.filter(payment=december).update(amount=Decimal("61.00"))
        self.assertEqual(self.report(**params).content, downloaded.content)
        self.assertEqual(self.report(**filters, export_revision=report["revision"]).status_code, 409)
        FinancialEvent.objects.filter(payment=refund).update(amount=Decimal("11.00"))
        self.assertEqual(self.report(**params).status_code, 409)
        self.api.force_authenticate(self.other_owner)
        self.assertEqual(self.report(**params).status_code, 403)

    def test_cashflow_formats_export_the_same_version_and_group_totals(self):
        self.owner.full_name = "=1+1"
        self.owner.save(update_fields=["full_name"])
        first = self.add_movement("60.00", at=self.previous, branch=self.first)
        second = self.add_movement("40.00", at=self.next_month, branch=self.first)
        refund = self.add_movement("10.00", at=self.next_month, branch=self.first, kind="refund", original=second)
        self.add_movement("99.00", at=self.next_month, branch=self.second)
        filters = {"branch": self.first.pk, "group_by": "month"}
        report = self.report(**filters).data
        january = report["groups"][1]
        full = {"export_revision": report["revision"]}
        section = {"export_revision": january["revision"], "export_group": january["date"]}
        for scope, payments, totals in (
            (full, (first.pk, second.pk, refund.pk), (100, 10, 90)),
            (section, (second.pk, refund.pk), (40, 10, 30)),
        ):
            with self.subTest(scope=scope):
                csv_response = self.report(**filters, **scope)
                self.assertEqual(csv_response.status_code, 200)
                lines = list(csv.DictReader(StringIO(csv_response.content.decode("utf-8"))))
                xlsx_response = self.report(**filters, **scope, export_format="xlsx")
                self.assertEqual(xlsx_response.status_code, 200)
                self.assertEqual(xlsx_response["Cache-Control"], "private, no-store")
                book = load_workbook(BytesIO(xlsx_response.content), read_only=True)
                try:
                    self.assertEqual(book.sheetnames, ["Summary", "Movements"])
                    summary = dict(book["Summary"].values)
                    self.assertEqual(tuple(summary[key] for key in ("receipts", "refunds", "net")), totals)
                    self.assertIsNone(summary["opening"])
                    self.assertIsNone(summary["closing"])
                    self.assertEqual(summary["movements"], len(payments))
                    header, *sheet_rows = book["Movements"].iter_rows()
                    fields = {cell.value: cell.column - 1 for cell in header}
                    self.assertEqual([row[fields["payment"]].value for row in sheet_rows], [str(pk) for pk in payments])
                    self.assertEqual([row[fields["id"]].value for row in sheet_rows], [line["id"] for line in lines])
                    self.assertEqual([row[fields["amount"]].value for row in sheet_rows],
                                     [float(line["amount"]) for line in lines])
                    staff = sheet_rows[0][fields["registrar_name"]]
                    self.assertEqual((staff.value, staff.data_type), ("=1+1", "s"))
                    self.assertEqual({row[fields["fiscal_status"]].value for row in sheet_rows}, {"unknown"})
                finally:
                    book.close()

                pdf = self.report(**filters, **scope, export_format="pdf", export_language="ru")
                self.assertEqual(pdf.status_code, 200)
                self.assertEqual(pdf["Content-Type"], "application/pdf")
                self.assertEqual(pdf["Cache-Control"], "private, no-store")
                text = " ".join(" ".join(page.extract_text() for page in PdfReader(BytesIO(pdf.content)).pages).split())
                self.assertIn("Поступления и возвраты", text)
                self.assertIn(f"Чистое движение {totals[2]}.00", text)
                self.assertIn(f"Операций {len(payments)}", text)
                self.assertEqual(text.count("Неизвестен"), len(payments))
                for payment in payments:
                    self.assertIn(f"#{payment} Факт", text)
                if first.pk not in payments:
                    self.assertNotIn(f"#{first.pk} Факт", text)

        self.assertEqual(self.report(**filters, export_format="xlsx").status_code, 400)
        self.assertEqual(self.report(**filters, **full, export_format="xml").status_code, 400)
        self.add_movement("1.00", at=self.next_month, branch=self.first)
        for export_format in ("csv", "xlsx", "pdf"):
            self.assertEqual(self.report(**filters, **full, export_format=export_format).status_code, 409)
        self.api.force_authenticate(self.other_owner)
        for export_format in ("csv", "xlsx", "pdf"):
            self.assertEqual(self.report(**filters, **full, export_format=export_format).status_code, 403)

    def test_empty_cashflow_exports_a_zero_movement_summary(self):
        report = self.report().data
        params = {"export_revision": report["revision"]}
        csv_response = self.report(**params)
        self.assertEqual(csv_response.status_code, 200)
        self.assertEqual(len(csv_response.content.splitlines()), 1)
        xlsx = self.report(**params, export_format="xlsx")
        self.assertEqual(xlsx.status_code, 200)
        book = load_workbook(BytesIO(xlsx.content), read_only=True)
        try:
            self.assertEqual(dict(book["Summary"].values)["movements"], 0)
            self.assertEqual(len(list(book["Movements"].values)), 1)
        finally:
            book.close()
        pdf = self.report(**params, export_format="pdf", export_language="kk")
        self.assertEqual(pdf.status_code, 200)
        self.assertIn("Операциялар 0", PdfReader(BytesIO(pdf.content)).pages[0].extract_text())

    def test_xlsx_retains_totals_beyond_excel_numeric_precision(self):
        for _ in range(11):
            self.add_movement("999999999999.99", at=self.previous, branch=self.first)
        report = self.report().data
        response = self.report(export_revision=report["revision"], export_format="xlsx")
        self.assertEqual(response.status_code, 200)
        book = load_workbook(BytesIO(response.content), read_only=True)
        try:
            summary = dict(book["Summary"].values)
            self.assertEqual(summary["receipts"], "10999999999999.89")
            self.assertEqual(summary["net"], report["totals"]["net"])
            fields, *rows = list(book["Movements"].values)
            self.assertEqual(Decimal(str(rows[0][fields.index("amount")])), Decimal("999999999999.99"))
        finally:
            book.close()
