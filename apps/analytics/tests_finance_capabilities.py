from django.test import TestCase, override_settings

from apps.branches.models import Branch, BranchAccess
from apps.businesses.models import BusinessMember
from apps.payments.cash_models import CashRegister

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
