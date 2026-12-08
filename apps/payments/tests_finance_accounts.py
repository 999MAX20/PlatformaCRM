import csv
from io import StringIO
from uuid import uuid4

from django.test import TestCase, override_settings

from apps.analytics.tests_manual_finance import SelectedFinancialSourceFixtures
from apps.branches.models import Branch, BranchAccess
from apps.businesses.models import BusinessMember
from apps.core.models import AuditLog

from .cash_models import CashRegister
from .finance_account_models import FinanceAccount
from .models import FinancialEvent, Payment


class FinanceAccountTests(SelectedFinancialSourceFixtures, TestCase):
    url = "/api/finance-accounts/"
    csv_url = "/api/finance-accounts/csv/"

    def setUp(self):
        super().setUp()
        self.branch = Branch.objects.create(business=self.business, name="Test branch")
        self.scope = {"business": self.business.pk}

    def add(self, *, key=None, **fields):
        return self.api.post(self.url, self.scope | {"name": "Учебный банк", "kind": "bank", "branch": self.branch.pk} | fields,
                             format="json", HTTP_IDEMPOTENCY_KEY=key or uuid4().hex)

    def export_scope(self, **filters):
        report = self.api.get(self.url, self.scope | filters | {"include_export": "true"})
        self.assertEqual(report.status_code, 200, report.data)
        return report.data

    def download(self, report, **filters):
        return self.api.get(self.csv_url, self.scope | filters | {"revision": report["export"]["revision"]})

    def read_csv(self, response):
        self.assertEqual(response.status_code, 200)
        self.assertEqual(response["Cache-Control"], "private, no-store")
        self.assertTrue(response.content.startswith(b"\xef\xbb\xbf"))
        return csv.DictReader(StringIO(response.content.decode("utf-8-sig")))

    def test_account_csv_has_the_same_filter_scope_and_visible_fields(self):
        register = CashRegister.objects.create(branch=self.branch, name="+Учебная касса")
        bank = self.add().data
        self.assertEqual(self.add(kind="transit", name="Средства в пути", branch=None).status_code, 201)
        disabled = Branch.objects.create(business=self.business, name="Inactive")
        CashRegister.objects.create(branch=disabled, name="Off")
        disabled.is_active = False
        disabled.save(update_fields=["is_active"])
        filters = {"branch": self.branch.pk}
        report = self.export_scope(**filters)
        self.assertEqual([row["kind"] for row in report["items"]], ["cash", "bank"])
        reader = self.read_csv(self.download(report, **filters))
        self.assertEqual(reader.fieldnames, ["name", "kind", "branch_name", "currency", "balance", "balance_state"])
        self.assertEqual([(row["name"], row["kind"], row["branch_name"], row["balance"], row["balance_state"]) for row in reader],
                         [("'+Учебная касса", "cash", self.branch.name, "", "opening_unverified"),
                          (bank["name"], "bank", self.branch.name, "", "opening_unverified")])
        network = self.export_scope()
        self.assertEqual([row["kind"] for row in network["items"]], ["cash", "bank", "transit"])
        self.assertEqual(len(list(self.read_csv(self.download(network)))), 3)
        old_cash = self.export_scope(kind="cash", **filters)
        unrelated = self.export_scope(kind="bank", **filters)
        register.name = "Переименованная касса"
        register.save(update_fields=["name"])
        self.assertEqual(self.download(old_cash, kind="cash", **filters).status_code, 409)
        self.assertEqual(self.download(unrelated, kind="bank", **filters).status_code, 200)
        bank_only = self.export_scope(kind="bank", **filters)
        self.assertEqual([row["kind"] for row in self.read_csv(self.download(bank_only, kind="bank", **filters))], ["bank"])
        empty = self.export_scope(kind="transit", **filters)
        self.assertEqual(empty["items"], [])
        empty_file = self.read_csv(self.download(empty, kind="transit", **filters))
        self.assertEqual(list(empty_file), [])
        self.assertIsNotNone(empty_file.fieldnames)
        self.assertEqual(self.download(report, branch=disabled.pk).status_code, 400)
        self.assertEqual(self.download(network).status_code, 409)
        self.assertEqual(AuditLog.objects.filter(business=self.business, metadata__entity_type="finance_account_directory").count(), 5)
        self.assertFalse(Payment.objects.exists())
        self.assertFalse(FinancialEvent.objects.exists())

    def test_csv_rechecks_current_membership_and_branch_permissions(self):
        CashRegister.objects.create(branch=self.branch, name="Учебная касса")
        preview = self.export_scope()
        self.api.force_authenticate(self.other_owner)
        self.assertEqual(self.download(preview).status_code, 403)
        permissions = {resource: {"view": "business"} for resource in ("payments", "clients", "billing")}
        member = BusinessMember.objects.create(business=self.business, user=self.other_owner,
            role=BusinessMember.Roles.ACCOUNTANT, crm_access=permissions)
        access = BranchAccess.objects.create(member=member, all_branches=False)
        self.assertEqual(self.download(preview).status_code, 403)
        self.assertEqual(self.api.get(self.url, self.scope).status_code, 403)

        access.all_branches = True
        access.save(update_fields=["all_branches"])
        authorised = self.export_scope()
        self.assertFalse(authorised["can_manage"])
        self.assertEqual(len(list(self.read_csv(self.download(authorised)))), 1)
        access.all_branches = False
        access.save(update_fields=["all_branches"])
        self.assertEqual(self.download(authorised).status_code, 403)

    def test_export_spans_pages_and_uses_the_configured_sync_limit(self):
        CashRegister.objects.bulk_create([CashRegister(branch=self.branch, name=f"Cash {i}") for i in range(51)])
        self.assertEqual(self.add().status_code, 201)
        first = self.export_scope()
        second = self.export_scope(cursor_type=first["next"]["type"], after=first["next"]["after"])
        self.assertEqual(first["export"], second["export"])
        expected = [row["name"] for row in first["items"] + second["items"]]
        self.assertEqual(len(expected), 52)
        self.assertEqual([row["name"] for row in self.read_csv(self.download(second))], expected)
        with override_settings(EXPORT_SYNC_MAX_ROWS=50):
            limited = self.export_scope()
            self.assertEqual(limited["export"], {"state": "too_many", "limit": 50})
            self.assertEqual(limited["items"], first["items"])
            self.assertEqual(self.download(first).status_code, 409)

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
