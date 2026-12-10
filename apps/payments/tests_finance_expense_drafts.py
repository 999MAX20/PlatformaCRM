from datetime import timedelta
from decimal import Decimal
from uuid import uuid4
from zoneinfo import ZoneInfo

from django.test import TestCase, override_settings
from django.utils import timezone

from apps.analytics.tests_manual_finance import SelectedFinancialSourceFixtures
from apps.branches.models import Branch, BranchAccess
from apps.businesses.models import BusinessMember
from apps.core.models import AuditLog

from .cash_models import CashRegister, CashShift
from .finance_account_models import FinanceAccount
from .finance_expense_models import ExpenseCategory, FinanceExpenseDraft
from .models import FinancialEvent, Payment


class FinanceExpenseDraftTests(SelectedFinancialSourceFixtures, TestCase):
    url = "/api/finance-expense-drafts/"

    def setUp(self):
        super().setUp()
        self.scope = {"business": self.business.pk}
        self.branch = Branch.objects.create(business=self.business, name="Expense pilot")
        self.second_branch = Branch.objects.create(business=self.business, name="Other branch")
        self.cash = CashRegister.objects.create(branch=self.branch, name="Synthetic cash")
        self.bank = self.account("bank", "Branch bank", self.second_branch)
        self.transit = self.account("transit", "Shared transit")
        self.today = timezone.localdate(timezone=ZoneInfo(self.business.timezone))
        category = self.category("Расходники")
        self.assertEqual(category.status_code, 201, category.data)
        self.request = self.scope | {
            "branch": self.branch.pk, "cash": self.cash.pk, "category": category.data["id"],
            "title": "Покупка материалов", "source_date": self.today.isoformat(),
            "amount": "1500.25", "evidence": "Учебный документ №2",
        }

    def account(self, kind, name, branch=None):
        return FinanceAccount.objects.create(kind=kind, name=name, name_key=name.casefold(), branch=branch,
                                             business=self.business, currency="KZT", created_by=self.owner)

    def category(self, name, key=None):
        return self.api.post(self.url + "categories/", self.scope | {"name": name},
                             format="json", HTTP_IDEMPOTENCY_KEY=key or uuid4().hex)

    def create(self, key=None, **fields):
        return self.api.post(self.url, self.request | fields, format="json", HTTP_IDEMPOTENCY_KEY=key or uuid4().hex)

    def test_uses_branch_cash_or_shared_account_and_never_posts_money(self):
        key = uuid4().hex
        draft = self.create(key=key)
        self.assertEqual(draft.status_code, 201, draft.data)
        self.assertEqual(self.create(key=key).data, draft.data)
        self.assertEqual(self.create(key=key, amount="1.00").status_code, 409)
        self.assertEqual((draft.data["state"], draft.data["account_kind"], draft.data["amount"]), ("draft", "cash", "1500.25"))
        via_transit = self.create(cash=None, account=self.transit.pk)
        self.assertEqual(via_transit.status_code, 201, via_transit.data)
        self.assertEqual(via_transit.data["account_kind"], "transit")
        report = self.api.get(self.url, self.scope | {"branch": self.branch.pk})
        self.assertEqual(report.status_code, 200, report.data)
        self.assertEqual(report.headers["Cache-Control"], "private, no-store")
        self.assertEqual([row["id"] for row in report.data["items"]], [via_transit.data["id"], draft.data["id"]])
        self.assertEqual(self.api.get(self.url, self.scope | {"branch": self.second_branch.pk}).data["items"], [])
        self.assertEqual(FinanceExpenseDraft.objects.count(), 2)
        self.assertEqual(AuditLog.objects.filter(business=self.business, metadata__kind="manual_expense_draft").count(), 2)
        self.assertFalse(Payment.objects.exists())
        self.assertFalse(FinancialEvent.objects.exists())

    @override_settings(DENTAL_FINANCIAL_EVENTS_ENABLED=True)
    def test_records_already_paid_cash_expense_without_an_approval_threshold(self):
        self.business.business_type = "dentistry"
        self.business.save(update_fields=["business_type"])
        shift = CashShift.objects.create(register=self.cash, opened_by=self.owner, opening_amount=Decimal("1000.00"))
        body = self.scope | {"shift": shift.pk, "revision": 1, "title": "Оборудование", "category": self.request["category"],
                             "amount": "5000000.00", "evidence": "Учебная квитанция"}
        response = self.api.post(self.url + "cash/", body, format="json", HTTP_IDEMPOTENCY_KEY=uuid4().hex)
        self.assertEqual(response.status_code, 201, response.data)
        self.assertEqual(response.data["state"], "posted")
        self.assertEqual(FinancialEvent.objects.get().amount, Decimal("5000000.00"))
        detail = self.api.get(f"/api/cash-shifts/{shift.pk}/", self.scope).data
        self.assertEqual(Decimal(detail["expected_amount"]), Decimal("-4999000.00"))

    def test_invalid_accounts_foreign_categories_and_dates_are_rejected(self):
        foreign_category = ExpenseCategory.objects.create(business=self.other_business, name="Foreign", name_key="foreign")
        foreign_branch = Branch.objects.create(business=self.other_business, name="Foreign branch")
        invalid = [
            {"category": foreign_category.pk}, {"branch": foreign_branch.pk}, {"branch": self.second_branch.pk},
            {"cash": None, "account": self.bank.pk}, {"account": self.transit.pk}, {"cash": None},
            {"amount": "0"}, {"source_date": (self.today + timedelta(days=1)).isoformat()}, {"evidence": " "},
        ]
        for fields in invalid:
            with self.subTest(fields=fields):
                self.assertEqual(self.create(**fields).status_code, 400)
        result = self.api.get(self.url + "options/", self.scope | {"branch": self.branch.pk})
        self.assertEqual(result.status_code, 200, result.data)
        self.assertEqual([row["id"] for row in result.data["cash"]], [self.cash.pk])
        self.assertEqual([row["id"] for row in result.data["accounts"]], [self.transit.pk])
        self.assertNotIn(foreign_category.pk, {row["id"] for row in result.data["categories"]})
        self.assertFalse(FinanceExpenseDraft.objects.exists())

    def test_read_only_actor_sees_drafts_and_cannot_modify_even_with_a_previous_key(self):
        key = uuid4().hex
        self.assertEqual(self.create(key=key).status_code, 201)
        self.api.force_authenticate(self.other_owner)
        self.assertEqual(self.api.get(self.url, self.scope).status_code, 403)
        member = BusinessMember.objects.create(business=self.business, user=self.other_owner,
            role=BusinessMember.Roles.ACCOUNTANT,
            crm_access={resource: {"view": "business"} for resource in ("payments", "clients", "billing")})
        grant = BranchAccess.objects.create(member=member, all_branches=True)
        result = self.api.get(self.url, self.scope)
        self.assertEqual(result.status_code, 200, result.data)
        self.assertFalse(result.data["can_manage"])
        self.assertEqual(len(result.data["items"]), 1)
        self.assertEqual(self.create(key=key).status_code, 403)
        self.assertEqual(self.category("Foreign write").status_code, 403)
        grant.all_branches = False
        grant.save(update_fields=["all_branches"])
        self.assertEqual(self.api.get(self.url + "options/", self.scope | {"branch": self.branch.pk}).status_code, 403)

    def test_category_command_is_audited_idempotent_and_unique_case_insensitively(self):
        key = uuid4().hex
        created = self.category("Доставка", key)
        self.assertEqual(created.status_code, 201, created.data)
        self.assertEqual(self.category("Доставка", key).data, created.data)
        self.assertEqual(self.category("доставка").status_code, 400)
        self.assertEqual(ExpenseCategory.objects.filter(business=self.business, name_key="доставка").count(), 1)
        self.assertEqual(AuditLog.objects.filter(business=self.business, metadata__kind="expense_category").count(), 2)

    @override_settings(DENTAL_FINANCIAL_EVENTS_ENABLED=True)
    def test_posts_cash_expense_once_and_reconciles_the_shift(self):
        self.business.business_type = "dentistry"
        self.business.save(update_fields=["business_type"])
        shift = CashShift.objects.create(register=self.cash, opened_by=self.owner, opening_amount=Decimal("2000.00"))
        member = BusinessMember.objects.create(business=self.business, user=self.other_owner, role="admin", crm_access={
            **{resource: {"view": "business"} for resource in ("payments", "clients", "billing")},
        })
        grant = BranchAccess.objects.create(member=member)
        grant.branches.add(self.branch)
        draft = self.create()
        self.assertEqual(draft.status_code, 201, draft.data)
        request = self.scope | {"shift": shift.pk, "revision": 1, "draft": draft.data["id"]}
        key = uuid4().hex
        url = self.url + "cash/"
        self.api.force_authenticate(self.other_owner)
        self.assertEqual(self.api.post(url, request, format="json", HTTP_IDEMPOTENCY_KEY=key).status_code, 403)
        member.crm_access["payments"]["post_expense"] = "business"
        member.save(update_fields=["crm_access"])
        posted = self.api.post(url, request, format="json", HTTP_IDEMPOTENCY_KEY=key)
        self.assertEqual(posted.status_code, 201, posted.data)
        self.assertEqual(posted.data["state"], "posted")
        grant.branches.set([self.second_branch])
        self.assertEqual(self.api.post(url, request, format="json", HTTP_IDEMPOTENCY_KEY=key).status_code, 404)
        grant.branches.set([self.branch])
        self.assertEqual(self.api.post(url, request, format="json", HTTP_IDEMPOTENCY_KEY=key).data, posted.data)
        self.api.force_authenticate(self.owner)
        self.assertEqual(self.api.post(url, request | {"revision": 2}, format="json", HTTP_IDEMPOTENCY_KEY=uuid4().hex).status_code, 409)
        detail = self.api.get(f"/api/cash-shifts/{shift.pk}/", self.scope).data
        self.assertEqual((detail["expenses"], detail["expected_amount"], detail["revision"]), ("1500.25", "499.75", 2))
        self.assertEqual(detail["posted_expenses"][0]["id"], draft.data["id"])
        close = self.api.post(f"/api/cash-shifts/{shift.pk}/count/", self.scope | {"revision": 2, "counted_amount": "499.75"},
                              format="json", HTTP_IDEMPOTENCY_KEY=uuid4().hex)
        self.assertEqual(close.status_code, 200, close.data)
        scope = self.scope | {"start": self.today, "end": self.today, "branch": self.branch.pk}
        report_url = "/api/analytics/reports/cashflow/"
        report = self.api.get(report_url, scope).data
        self.assertEqual((report["totals"]["expenses"], report["totals"]["net"]), ("1500.25", "-1500.25"))
        self.assertEqual(report["rows"][0]["id"], posted.data["fact"])
        check = self.api.get(report_url + "cash-shift-check/", scope | {"shift": shift.pk})
        self.assertEqual((check.data["state"], check.data["closing"]), ("balanced", "499.75"))
        journal = self.api.get("/api/analytics/reports/finance-journal/", scope | {"kind": "expense"}).data
        self.assertEqual(journal["rows"][0]["source_id"], draft.data["id"])
        self.assertEqual(FinancialEvent.objects.get().actor, self.other_owner)
        self.assertEqual(FinancialEvent.objects.count(), 1)
        self.assertFalse(Payment.objects.exists())
