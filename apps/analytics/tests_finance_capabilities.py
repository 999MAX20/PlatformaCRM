from uuid import uuid4

from django.test import TestCase, override_settings
from django.utils import timezone
from rest_framework.test import APIClient

from apps.accounts.google_auth_signup import create_owner_account
from apps.branches.models import Branch, BranchAccess
from apps.businesses.models import Business, BusinessMember
from apps.clients.models import Client
from apps.payments.cash_models import CashRegister
from apps.payments.models import FinancialEvent, Payment
from apps.payments.period_models import FinancialPeriod

from .tests_manual_finance import SelectedFinancialSourceFixtures


@override_settings(DENTAL_FINANCIAL_EVENTS_ENABLED=True)
class FinanceCapabilitiesTests(SelectedFinancialSourceFixtures, TestCase):
    url = "/api/analytics/finance-capabilities/"

    def setUp(self):
        super().setUp()
        self.business.business_type = "dentistry"
        self.business.save(update_fields=["business_type"])
        self.branch = Branch.objects.create(business=self.business, name="Cash branch")
        self.scope = {"business": self.business.pk}

    def capabilities(self):
        response = self.api.get(self.url, self.scope)
        self.assertEqual(response.status_code, 200, response.data)
        self.assertEqual(response.headers["Cache-Control"], "private, no-store")
        return {row["key"]: (row["state"], row["can_open"]) for row in response.data["capabilities"]}

    def test_setup_status_is_grounded_in_current_business(self):
        empty = self.capabilities()
        self.assertEqual(empty["cash_shifts"], ("setup_required", True))
        self.assertEqual(empty["sources"], ("available", True))
        self.assertEqual(empty["periods"], ("setup_required", True))
        self.assertEqual(empty["tax_rules"], ("needs_review", True))
        CashRegister.objects.create(branch=self.branch, name="Configured register")
        self.assertEqual(self.capabilities()["cash_shifts"], ("available", True))
        self.business.financial_source_mode = "external"
        self.business.save(update_fields=["financial_source_mode"])
        incomplete = self.capabilities()
        self.assertEqual(incomplete["sources"], ("setup_required", True))
        self.assertEqual(incomplete["periods"], ("unavailable", False))

    def test_accountant_read_does_not_widen_branch_or_management_access(self):
        self.api.force_authenticate(self.other_owner)
        self.assertEqual(self.api.get(self.url, self.scope).status_code, 403)
        permissions = {resource: {"view": "business"} for resource in ("payments", "clients", "analytics", "appointments", "billing")}
        member = BusinessMember.objects.create(business=self.business, user=self.other_owner,
            role=BusinessMember.Roles.ACCOUNTANT, crm_access=permissions)
        access = BranchAccess.objects.create(member=member, all_branches=True)
        allowed = self.capabilities()
        self.assertEqual(allowed["payments"], ("available", True))
        self.assertEqual(allowed["profile"], ("available", False))
        self.assertEqual(allowed["kpi"], ("unavailable", False))
        self.assertEqual(allowed["tax_rules"], ("needs_review", True))
        self.assertEqual(self.api.patch(self.url, self.scope).status_code, 405)
        access.all_branches = False
        access.save(update_fields=["all_branches"])
        self.assertEqual(self.api.get(self.url, self.scope).status_code, 403)


@override_settings(DENTAL_MEDICAL_RELEASE_ENABLED=True, DENTAL_FINANCIAL_EVENTS_ENABLED=True)
class FirstDentalPaymentTests(TestCase):
    def test_first_payment_works_without_optional_finance_setup(self):
        owner, business = create_owner_account({
            "email": "first-payment@example.test", "business_name": "New dental clinic",
            "business_type": Business.BusinessTypes.DENTISTRY,
        })
        patient = Client.objects.create(business=business, full_name="Synthetic patient")
        api = APIClient()
        api.force_authenticate(owner)
        scope = {"business": business.pk}
        capabilities_url = "/api/analytics/finance-capabilities/"
        journal_url = "/api/client-payments/"

        setup = api.get(capabilities_url, scope)
        self.assertEqual(setup.status_code, 200, setup.data)
        capabilities = {row["key"]: row["state"] for row in setup.data["capabilities"]}
        self.assertEqual(capabilities["payments"], "available")
        self.assertEqual(capabilities["sources"], "setup_required")
        self.assertEqual(capabilities["cash_shifts"], "setup_required")
        self.assertEqual(api.get(journal_url, scope).data["count"], 0)

        payload = {**scope, "client": patient.pk, "amount": "7500.00", "currency": "KZT",
                   "method": "cash", "occurred_at": timezone.now().isoformat(), "submission_id": str(uuid4())}
        created = api.post(journal_url, payload, format="json")
        self.assertEqual(created.status_code, 201, created.data)
        replay = api.post(journal_url, payload, format="json")
        self.assertEqual(replay.status_code, 200, replay.data)
        self.assertEqual(replay.data["id"], created.data["id"])
        self.assertEqual(api.get(journal_url, scope).data["count"], 1)
        fact = FinancialEvent.objects.get(business=business)
        self.assertEqual((fact.kind, fact.payment_id), (Payment.Kinds.RECEIPT, created.data["id"]))
        self.assertEqual(str(fact.amount), "7500.00")

        period = {**scope, "start": fact.effective_date.isoformat(), "end": fact.effective_date.isoformat()}
        summary = api.get("/api/analytics/reports/summary/", {**period, "view": "workspace"})
        self.assertEqual(summary.status_code, 200, summary.data)
        finance = summary.data["financial"]
        self.assertEqual((finance["state"], finance["reason"]), ("unavailable", "no_source"))
        for field in ("receipts", "refunds", "net_receipts"):
            self.assertIsNone(finance[field])
        self.assertEqual(api.get("/api/analytics/reports/profit-loss/", period).status_code, 403)
        self.assertEqual(api.get(capabilities_url, scope).data, setup.data)
        business.refresh_from_db()
        self.assertEqual(business.financial_source_mode, "external")
        self.assertIsNone(business.financial_connector_id)
        self.assertFalse(CashRegister.objects.filter(branch__business=business).exists())
        self.assertFalse(FinancialPeriod.objects.filter(business=business).exists())
