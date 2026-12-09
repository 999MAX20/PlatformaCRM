from uuid import uuid4

from django.test import TestCase, override_settings
from django.utils import timezone
from rest_framework.test import APIClient

from apps.accounts.google_auth_signup import create_owner_account
from apps.branches.models import Branch, BranchAccess
from apps.businesses.models import Business, BusinessCapability, BusinessMember
from apps.clients.models import Client
from apps.core.models import AuditLog
from apps.payments.cash_models import CashRegister
from apps.payments.models import FinancialEvent, Payment
from apps.payments.period_models import FinancialPeriod

from .tests_manual_finance import SelectedFinancialSourceFixtures


@override_settings(DENTAL_FINANCIAL_EVENTS_ENABLED=True)
class FinanceCapabilitiesTests(SelectedFinancialSourceFixtures, TestCase):
    url = "/api/analytics/finance-capabilities/"
    preference_url = "/api/analytics/finance-capabilities/payroll-visibility/"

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
        preference = self.api.get(self.url, self.scope).data["payroll_visibility"]
        self.assertEqual((preference["visible"], preference["can_change"], preference["can_open"]), (True, False, False))
        self.assertEqual(self.api.patch(self.preference_url,
            self.scope | {"visible": False, "revision": None}, format="json").status_code, 403)
        access.all_branches = False
        access.save(update_fields=["all_branches"])
        self.assertEqual(self.api.get(self.url, self.scope).status_code, 403)
        member.crm_access["payments"]["manage"] = "business"
        member.save(update_fields=["crm_access"])
        self.assertEqual(self.api.patch(self.preference_url,
            self.scope | {"visible": False, "revision": None}, format="json").status_code, 403)
        access.all_branches = True
        access.save(update_fields=["all_branches"])
        delegated = self.api.get(self.url, self.scope).data["payroll_visibility"]
        self.assertTrue(delegated["can_change"])
        self.assertFalse(delegated["can_open"])
        hidden = self.api.patch(self.preference_url, self.scope | {"visible": False, "revision": None}, format="json")
        self.assertEqual(hidden.status_code, 200, hidden.data)
        self.assertFalse(hidden.data["visible"])
        self.assertEqual(self.api.get(self.preference_url, self.scope).status_code, 403)

    def test_toggling_payroll_visibility_preserves_drafts_and_existing_access(self):
        member = BusinessMember.objects.create(business=self.business, user=self.other_owner,
            role=BusinessMember.Roles.SPECIALIST)
        terms_url = "/api/payroll/fixed-terms/"
        terms_scope = self.scope | {"member": member.pk}
        for revision, amount in enumerate(("200000", "225000")):
            saved = self.api.post(terms_url, terms_scope | {"expected_revision": revision,
                "fixed_amount": amount, "basis": "gross", "effective_on": "2026-12-10", "reason": "Synthetic terms"},
                format="json", HTTP_IDEMPOTENCY_KEY=uuid4().hex)
            self.assertEqual(saved.status_code, 201, saved.data)
        history = self.api.get(terms_url, terms_scope).data
        self.assertEqual(history["current_revision"], 2)
        self.assertEqual(self.api.get(self.preference_url, self.scope).data, {"visible": True, "revision": None})
        hidden = self.api.patch(self.preference_url, self.scope | {"visible": False, "revision": None}, format="json")
        self.assertEqual(hidden.status_code, 200, hidden.data)
        self.assertFalse(hidden.data["visible"])
        self.assertEqual(self.api.get(self.preference_url, self.scope).data, hidden.data)
        self.assertFalse(self.api.get(self.url, self.scope).data["payroll_visibility"]["visible"])
        preference_id = BusinessCapability.objects.get(business=self.business, module_key="finance_payroll_visibility").pk
        generic_url = f"/api/business-capabilities/{preference_id}/"
        self.assertEqual(self.api.get(generic_url, self.scope).status_code, 404)
        self.assertEqual(self.api.patch(generic_url, {"is_enabled": True}, format="json").status_code, 404)
        self.assertEqual(self.api.get(terms_url, terms_scope).data, history)
        stale = self.api.patch(self.preference_url, self.scope | {"visible": True, "revision": None}, format="json")
        self.assertEqual(stale.status_code, 409)
        visible = self.api.patch(self.preference_url,
            self.scope | {"visible": True, "revision": hidden.data["revision"]}, format="json")
        self.assertEqual(visible.status_code, 200, visible.data)
        self.assertTrue(visible.data["visible"])
        self.assertEqual(self.api.get(terms_url, terms_scope).data, history)
        self.assertEqual(AuditLog.objects.filter(business=self.business,
            metadata__kind="finance_payroll_visibility").count(), 2)
        self.assertFalse(Payment.objects.exists())
        self.assertFalse(FinancialEvent.objects.exists())
        self.business.refresh_from_db()
        self.assertEqual(self.business.financial_source_mode, "manual")
        self.assertIsNone(self.business.financial_connector_id)

        self.api.force_authenticate(self.other_owner)
        self.assertEqual(self.api.get(terms_url, terms_scope).status_code, 403)
        self.assertEqual(self.api.get(self.preference_url, self.scope).status_code, 403)
        self.assertEqual(self.api.get(self.preference_url, {"business": self.other_business.pk}).data,
                         {"visible": True, "revision": None})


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
