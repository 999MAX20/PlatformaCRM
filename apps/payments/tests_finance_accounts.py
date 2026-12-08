from uuid import uuid4

from django.test import TestCase

from apps.analytics.tests_manual_finance import SelectedFinancialSourceFixtures
from apps.branches.models import Branch, BranchAccess
from apps.businesses.models import BusinessMember

from .cash_models import CashRegister
from .finance_account_models import FinanceAccount
from .models import FinancialEvent, Payment


class FinanceAccountTests(SelectedFinancialSourceFixtures, TestCase):
    url = "/api/finance-accounts/"

    def setUp(self):
        super().setUp()
        self.branch = Branch.objects.create(business=self.business, name="Test branch")
        self.scope = {"business": self.business.pk}

    def add(self, *, key=None, **fields):
        return self.api.post(self.url, self.scope | {"name": "Учебный банк", "kind": "bank", "branch": self.branch.pk} | fields,
                             format="json", HTTP_IDEMPOTENCY_KEY=key or uuid4().hex)

    def test_directory_keeps_cash_bank_and_transit_separate_without_money(self):
        register = CashRegister.objects.create(branch=self.branch, name="Synthetic cash drawer")
        token = uuid4().hex
        bank = self.add(key=token)
        self.assertEqual(bank.status_code, 201, bank.data)
        self.assertEqual(bank.data["id"], self.add(key=token).data["id"])
        self.assertEqual(self.add(name="учебный банк").status_code, 400)
        self.assertEqual(self.add(kind="cash").status_code, 400)
        transit = self.add(kind="transit", name="Synthetic funds in transit", branch=None)
        self.assertEqual(transit.status_code, 201, transit.data)
        report = self.api.get(self.url, self.scope)
        self.assertEqual(report.status_code, 200, report.data)
        self.assertEqual([(row["id"], row["kind"], row["balance"]) for row in report.data["items"]],
            [(register.pk, "cash", None), (bank.data["id"], "bank", None), (transit.data["id"], "transit", None)])
        self.assertEqual([row["kind"] for row in self.api.get(self.url, self.scope | {"branch": self.branch.pk}).data["items"]],
                         ["cash", "bank"])
        self.assertEqual(FinanceAccount.objects.count(), 2)
        self.assertFalse(Payment.objects.exists())
        self.assertFalse(FinancialEvent.objects.exists())

    def test_foreign_branch_and_view_only_actor_cannot_configure_accounts(self):
        other_branch = Branch.objects.create(business=self.other_business, name="Foreign branch")
        self.assertEqual(self.add(branch=other_branch.pk).status_code, 400)
        self.assertEqual(self.api.get(self.url, self.scope | {"branch": other_branch.pk}).status_code, 400)
        self.api.force_authenticate(self.other_owner)
        self.assertEqual(self.api.get(self.url, self.scope).status_code, 403)
        permissions = {resource: {"view": "business"} for resource in ("payments", "clients", "billing")}
        member = BusinessMember.objects.create(business=self.business, user=self.other_owner, role=BusinessMember.Roles.ACCOUNTANT,
                                                 crm_access=permissions)
        access = BranchAccess.objects.create(member=member, all_branches=True)
        read_only = self.api.get(self.url, self.scope)
        self.assertEqual(read_only.status_code, 200, read_only.data)
        self.assertFalse(read_only.data["can_manage"])
        self.assertEqual(self.add().status_code, 403)
        access.all_branches = False
        access.save(update_fields=["all_branches"])
        self.assertEqual(self.api.get(self.url, self.scope).status_code, 403)

    def test_cursor_crosses_from_cash_registers_to_account_ids(self):
        CashRegister.objects.bulk_create([CashRegister(branch=self.branch, name=f"Synthetic register {number}") for number in range(50)])
        bank = self.add()
        page = self.api.get(self.url, self.scope)
        self.assertEqual(len(page.data["items"]), 50)
        cursor = page.data["next"]
        self.assertEqual(cursor["type"], "cash")
        next_page = self.api.get(self.url, self.scope | {"cursor_type": cursor["type"], "after": cursor["after"]})
        self.assertEqual([(row["kind"], row["id"]) for row in next_page.data["items"]], [("bank", bank.data["id"])])
        self.assertIsNone(next_page.data["next"])
