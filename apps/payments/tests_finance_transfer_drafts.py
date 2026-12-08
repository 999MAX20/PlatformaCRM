from concurrent.futures import ThreadPoolExecutor
from datetime import timedelta
from decimal import Decimal
from threading import Event
from unittest.mock import patch
from uuid import uuid4
from zoneinfo import ZoneInfo

from django.db import close_old_connections, connection
from django.test import TestCase, TransactionTestCase, override_settings
from django.utils import timezone
from rest_framework.test import APIClient

from apps.analytics.tests_manual_finance import SelectedFinancialSourceFixtures
from apps.branches.models import Branch, BranchAccess
from apps.businesses.models import BusinessMember
from apps.core.audit import write_actor_audit_log
from apps.core.models import AuditLog

from .cash_models import CashRegister, CashShift, CashShiftPayment
from .finance_account_models import FinanceAccount
from .finance_transfer_models import FinanceTransferDraft
from .financial_events import record_manual_payment_event
from .models import FinancialEvent, Payment


class TransferFixtures(SelectedFinancialSourceFixtures):
    url = "/api/finance-transfer-drafts/"

    def setUp(self):
        super().setUp()
        self.business.business_type = "dentistry"
        self.business.save(update_fields=["business_type"])
        self.branch = Branch.objects.create(business=self.business, name="Учебный филиал")
        self.drawer = CashRegister.objects.create(branch=self.branch, name="Учебная касса")
        self.bank = self.configure_account(self.business, "bank", branch=self.branch)
        self.transit = self.configure_account(self.business, "transit")
        self.day = timezone.localdate(timezone=ZoneInfo(self.business.timezone))
        self.scope = {"business": self.business.pk}
        self.input = self.scope | {
            "source": {"type": "cash", "id": self.drawer.pk},
            "destination": {"type": "account", "id": self.bank.pk},
            "amount": "120.25", "transfer_date": str(self.day), "reason": "Учебный внутренний перевод",
        }

    def configure_account(self, business, kind, branch=None):
        return FinanceAccount.objects.create(business=business, kind=kind, currency="KZT", branch=branch,
            name=f"QA {kind}", name_key=f"qa {kind}", created_by=self.owner)

    def submit(self, *, key=None, client=None, **changes):
        return (client or self.api).post(self.url, self.input | changes, format="json",
                                        HTTP_IDEMPOTENCY_KEY=key or uuid4().hex)

    def audit_rows(self):
        return AuditLog.objects.filter(business=self.business, metadata__kind="finance_transfer_draft")


@override_settings(DENTAL_FINANCIAL_EVENTS_ENABLED=True)
class FinanceTransferDraftTests(TransferFixtures, TestCase):
    def test_cash_to_bank_draft_and_retry_leave_all_confirmed_reports_and_cash_unchanged(self):
        shift = CashShift.objects.create(register=self.drawer, opening_amount=Decimal("80"), opened_by=self.owner)
        payment = self.payment("75", occurred_at=timezone.now())
        CashShiftPayment.objects.create(shift=shift, payment=payment, linked_by=self.owner)
        record_manual_payment_event(payment)
        dates = self.scope | {"start": str(self.day), "end": str(self.day)}
        urls = ["cashflow", "finance-overview", "profit-loss"]

        def reports():
            result = {}
            for name in urls:
                response = self.api.get(f"/api/analytics/reports/{name}/", dates)
                self.assertEqual(response.status_code, 200, response.data)
                result[name] = response.data
            return result

        before = reports()
        self.assertEqual(before["finance-overview"]["metrics"]["receipts"]["amount"], "75.00")
        self.assertEqual(len(before["cashflow"]["rows"]), 1)
        balances = self.api.get("/api/finance-accounts/", self.scope).data
        shift_before = CashShift.objects.values().get(pk=shift.pk)
        created = self.submit(key="cash-to-bank")
        self.assertEqual(created.status_code, 201, created.data)
        self.assertEqual(self.submit(key="cash-to-bank").data, created.data)
        self.assertEqual(self.submit(key="cash-to-bank", amount="121").status_code, 409)
        draft = FinanceTransferDraft.objects.get()
        self.assertEqual((draft.source_register_id, draft.destination_account_id, draft.created_by_id),
                         (self.drawer.pk, self.bank.pk, self.owner.pk))
        self.assertEqual((draft.amount, draft.transfer_date, draft.reason),
                         (Decimal("120.25"), self.day, self.input["reason"]))
        self.assertEqual((created.data["state"], created.data["currency"]), ("draft", "KZT"))
        self.assertEqual(self.audit_rows().get().actor, self.owner)
        listing = self.api.get(self.url, self.scope)
        self.assertEqual(listing.status_code, 200, listing.data)
        self.assertEqual(listing.data["items"], [created.data])
        self.assertEqual(listing["Cache-Control"], "private, no-store")
        self.assertEqual(reports(), before)
        self.assertEqual(self.api.get("/api/finance-accounts/", self.scope).data, balances)
        self.assertTrue(all(row["balance"] is None for row in balances["items"]))
        self.assertEqual(CashShift.objects.values().get(pk=shift.pk), shift_before)
        self.assertEqual((Payment.objects.count(), FinancialEvent.objects.count(), CashShiftPayment.objects.count()), (1, 1, 1))

    def test_bank_to_network_transit_and_scope_rejection(self):
        source = self.input["destination"]
        destination = {"type": "account", "id": self.transit.pk}
        valid = self.submit(source=source, destination=destination, transfer_date=str(self.day + timedelta(days=1)))
        self.assertEqual(valid.status_code, 201, valid.data)
        self.assertEqual((valid.data["source"]["kind"], valid.data["destination"]["kind"]), ("bank", "transit"))
        foreign_branch = Branch.objects.create(business=self.other_business, name="Чужой филиал")
        foreign_drawer = CashRegister.objects.create(branch=foreign_branch, name="Чужая касса")
        foreign_bank = self.configure_account(self.other_business, "bank", branch=foreign_branch)
        for change in (
            {"source": source}, {"destination": self.input["source"]},
            {"source": {"type": "cash", "id": foreign_drawer.pk}},
            {"destination": {"type": "account", "id": foreign_bank.pk}},
            {"amount": "0"}, {"amount": "-5"}, {"amount": "1.006"}, {"amount": "1000000000000"},
            {"transfer_date": "2026-02-31"}, {"reason": "  "}, {"currency": "USD"},
            {"destination": {"type": "bank", "id": self.bank.pk}},
        ):
            with self.subTest(change=change):
                self.assertEqual(self.submit(**change).status_code, 400)
        self.assertEqual(self.api.post(self.url, self.input, format="json").status_code, 400)
        self.assertEqual(self.submit(key="   ").status_code, 400)
        self.api.force_authenticate(self.other_owner)
        self.assertEqual(self.api.get(self.url, self.scope).status_code, 403)
        self.assertEqual(self.submit().status_code, 403)
        self.assertEqual(FinanceTransferDraft.objects.count(), 1)

    def test_disabled_branch_hides_draft_and_rejects_replay(self):
        self.assertEqual(self.submit(key="disabled-branch").status_code, 201)
        self.branch.is_active = False
        self.branch.save(update_fields=["is_active"])
        self.assertEqual(self.api.get(self.url, self.scope).data["items"], [])
        self.assertEqual(self.submit().status_code, 400)
        self.assertEqual(self.submit(key="disabled-branch").status_code, 400)
        self.assertEqual(FinanceTransferDraft.objects.count(), 1)

    def test_permission_is_rechecked_before_replaying(self):
        permissions = {resource: {"view": "business"} for resource in ("payments", "clients", "billing")}
        permissions["payments"]["manage"] = "business"
        member = BusinessMember.objects.create(business=self.business, user=self.other_owner,
            role=BusinessMember.Roles.ACCOUNTANT, crm_access=permissions)
        access = BranchAccess.objects.create(member=member, all_branches=True)
        self.api.force_authenticate(self.other_owner)
        self.assertEqual(self.submit(key="revoked").status_code, 201)
        member.crm_access["payments"].pop("manage")
        member.save(update_fields=["crm_access"])
        listing = self.api.get(self.url, self.scope)
        self.assertEqual(listing.status_code, 200, listing.data)
        self.assertFalse(listing.data["can_manage"])
        self.assertEqual(len(listing.data["items"]), 1)
        self.assertEqual(self.submit(key="revoked").status_code, 403)
        self.assertEqual(self.submit().status_code, 403)
        access.all_branches = False
        access.save(update_fields=["all_branches"])
        self.assertEqual(self.api.get(self.url, self.scope).status_code, 403)
        self.assertEqual(FinanceTransferDraft.objects.count(), 1)

    def test_audit_failure_rolls_back_draft_and_preserves_retry(self):
        with patch("apps.payments.finance_transfers.write_actor_audit_log", side_effect=RuntimeError("audit")):
            self.assertEqual(self.submit(key="audit-retry").status_code, 500)
        self.assertFalse(FinanceTransferDraft.objects.exists())
        self.assertEqual(self.submit(key="audit-retry").status_code, 201)
        self.assertEqual(self.audit_rows().count(), 1)


class FinanceTransferConcurrencyTests(TransferFixtures, TransactionTestCase):
    def test_simultaneous_replay_creates_one_draft_and_audit(self):
        if connection.vendor != "postgresql":
            self.skipTest("Concurrent command serialization requires PostgreSQL")

        reached_audit = Event()
        release_audit = Event()

        def hold_first_write(**kwargs):
            reached_audit.set()
            if not release_audit.wait(timeout=10):
                raise RuntimeError("Timed out waiting for the concurrent request")
            return write_actor_audit_log(**kwargs)

        def post():
            close_old_connections()
            try:
                client = APIClient()
                client.force_authenticate(self.owner)
                response = self.submit(key="concurrent-transfer", client=client)
                return response.status_code, response.data
            finally:
                close_old_connections()

        with patch("apps.payments.finance_transfers.write_actor_audit_log", side_effect=hold_first_write):
            with ThreadPoolExecutor(max_workers=1) as pool:
                pending = pool.submit(post)
                try:
                    self.assertTrue(reached_audit.wait(timeout=10))
                    self.assertEqual(self.submit(key="concurrent-transfer").status_code, 409)
                finally:
                    release_audit.set()
                first = pending.result(timeout=10)
        self.assertEqual(first[0], 201, first[1])
        replay = self.submit(key="concurrent-transfer")
        self.assertEqual((replay.status_code, replay.data), first)
        self.assertEqual(FinanceTransferDraft.objects.count(), 1)
        self.assertEqual(self.audit_rows().count(), 1)
