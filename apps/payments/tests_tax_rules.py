from concurrent.futures import ThreadPoolExecutor
from threading import Barrier
from unittest import skipUnless
from unittest.mock import patch

from django.db import close_old_connections, connection, connections
from django.test import TestCase, TransactionTestCase, override_settings
from rest_framework.test import APIClient

from apps.analytics.tests_manual_finance import SelectedFinancialSourceFixtures
from apps.branches.models import Branch, BranchAccess
from apps.businesses.models import BusinessMember
from apps.core.models import AuditLog

from .models import FinancialEvent, Payment
from .tax_rule_models import TaxRule, TaxRuleDraft


class TaxRuleFixtures(SelectedFinancialSourceFixtures):
    url = "/api/tax-rule-drafts/"

    def setUp(self):
        super().setUp()
        self.business.business_type = "dentistry"
        self.business.legal_name = "Synthetic tax organization"
        self.business.save(update_fields=["business_type", "legal_name"])
        Branch.objects.create(business=self.business, name="Synthetic tax branch")
        self.scope = {"business": self.business.pk}
        self.terms = {"basis": "Synthetic VAT base", "starts_on": "2027-01-01", "evidence": "Control document",
                      "applicability": "taxable", "rate": "10.2500", "vat_price": "included"}

    def create_rule(self, *, key="new-tax-rule", **terms):
        return self.api.post(self.url, self.scope | {"name": "VAT proposal", "tax_kind": "vat", "terms": self.terms | terms},
                             format="json", HTTP_IDEMPOTENCY_KEY=key)

    def revise(self, rule, *, key, api=None, revision=1, **terms):
        return (api or self.api).post(f"{self.url}{rule}/revisions/",
            self.scope | {"expected_revision": revision, "terms": self.terms | terms},
            format="json", HTTP_IDEMPOTENCY_KEY=key)

    def vat_example(self, rule, revision, **values):
        return self.api.post(f"{self.url}{rule}/vat-example/",
            self.scope | {"revision": revision, "price": "110250.00"} | values, format="json")


@override_settings(DENTAL_FINANCIAL_EVENTS_ENABLED=True)
class TaxRuleDraftTests(TaxRuleFixtures, TestCase):
    def test_zero_rate_and_exemption_preserve_history_and_do_not_post(self):
        response = self.create_rule()
        self.assertEqual(response.status_code, 201, response.data)
        rule = response.data["rule"]
        self.assertEqual(self.create_rule().data, response.data)
        self.assertEqual(self.create_rule(rate="12").status_code, 409)
        zero = self.revise(rule, key="zero-rate", applicability="zero_rate", rate=None)
        self.assertEqual(zero.status_code, 201, zero.data)
        self.assertEqual((zero.data["revision"], zero.data["applicability"], zero.data["rate"]), (2, "zero_rate", None))
        self.assertEqual(self.revise(rule, key="stale").status_code, 409)
        exempt = self.revise(rule, key="exemption", revision=2, applicability="exempt", rate=None, vat_price="")
        self.assertEqual(exempt.status_code, 201, exempt.data)
        self.assertEqual(self.api.get(f"{self.url}{rule}/", self.scope).data["items"], [exempt.data, zero.data, response.data])
        self.assertEqual(self.api.get(f"{self.url}{rule}/", self.scope | {"before": 3}).data["items"], [zero.data, response.data])
        listed = self.api.get(self.url, self.scope | {"tax_kind": "vat"})
        self.assertEqual((listed.data["organization"], listed["Cache-Control"]), (self.business.legal_name, "private, no-store"))
        self.assertEqual(listed.data["items"], [exempt.data])
        self.assertEqual(self.api.get(self.url, self.scope | {"tax_kind": "income"}).data["items"], [])
        self.assertEqual(AuditLog.objects.filter(business=self.business, metadata__kind="tax_rule_draft").count(), 3)
        self.assertFalse(FinancialEvent.objects.exists())
        self.assertFalse(Payment.objects.exists())

    def test_invalid_claims_and_missing_setup_are_explicit(self):
        invalid = ({"rate": "0"}, {"rate": "101"}, {"rate": None}, {"fixed_amount": "10"},
                   {"applicability": "exempt", "rate": None}, {"ends_on": "2026-12-31"})
        for fields in invalid:
            with self.subTest(fields=fields):
                self.assertEqual(self.create_rule(**fields).status_code, 400)
        self.assertFalse(TaxRule.objects.exists())
        with patch("apps.payments.tax_rules.tax_rules_available", return_value=False):
            self.assertEqual(self.api.get(self.url, self.scope).data["state"], "setup_required")
            response = self.create_rule()
            self.assertEqual((response.status_code, response.data["code"]), (503, "tax_rules_setup_required"))

    def test_accountant_and_owner_only_with_current_network_rights(self):
        owner_rule = self.create_rule().data["rule"]
        self.api.force_authenticate(self.other_owner)
        self.assertEqual(self.api.get(f"{self.url}{owner_rule}/", self.scope).status_code, 403)
        permissions = {resource: {"view": "business"} for resource in ("payments", "clients", "analytics", "appointments", "billing")}
        member = BusinessMember.objects.create(business=self.business, user=self.other_owner,
            role=BusinessMember.Roles.ACCOUNTANT, crm_access=permissions)
        branches = BranchAccess.objects.create(member=member, all_branches=True)
        result = self.create_rule(key="accountant", rate=None, fixed_amount="500.50")
        self.assertEqual(result.status_code, 201, result.data)
        self.assertEqual(result.data["fixed_amount"], "500.50")
        self.assertEqual(self.vat_example(owner_rule, 1).status_code, 200)
        branches.all_branches = False
        branches.save(update_fields=["all_branches"])
        self.assertEqual(self.create_rule(key="accountant", rate=None, fixed_amount="500.50").status_code, 403)
        self.assertEqual(self.vat_example(owner_rule, 1).status_code, 403)
        branches.all_branches = True
        branches.save(update_fields=["all_branches"])
        member.role = BusinessMember.Roles.ADMIN
        member.save(update_fields=["role"])
        self.assertEqual(self.api.get(self.url, self.scope).status_code, 403)
        self.assertEqual(self.revise(owner_rule, key="admin-denied").status_code, 403)

    def test_current_employee_position_supersedes_old_accountant_label_and_reporting_is_read_only(self):
        owner_rule = self.create_rule().data["rule"]
        permissions = {resource: {"view": "business"}
                       for resource in ("payments", "clients", "analytics", "appointments", "billing")}
        member = BusinessMember.objects.create(business=self.business, user=self.other_owner,
            role=BusinessMember.Roles.ACCOUNTANT, crm_access=permissions)
        BranchAccess.objects.create(member=member, all_branches=True)
        self.api.force_authenticate(self.other_owner)
        self.assertEqual(self.api.get(self.url, self.scope).status_code, 200)
        director = APIClient()
        director.force_authenticate(self.owner)
        url = f"/api/team/members/{member.pk}/individual-access/"
        for position, cells in [
            ("doctor", []),
            ("accountant", [{"resource": "cash_accounting_reports", "action": "view", "scope": "business"}]),
        ]:
            result = director.post(url, {"expected_updated_at": member.updated_at.isoformat(),
                "staff_position": position, "cells": cells}, format="json")
            self.assertEqual(result.status_code, 200, result.data)
            member.refresh_from_db()
            self.assertEqual(member.staff_position, position)
            self.assertEqual(self.api.get(self.url, self.scope).status_code, 403)
            self.assertEqual(self.revise(owner_rule, key="position-" + position).status_code, 403)

    def test_vat_example_reads_exact_draft_without_posting_or_assuming_terms(self):
        rule = self.create_rule().data["rule"]
        new = self.revise(rule, key="excluded", rate="12", vat_price="excluded")
        self.assertEqual(new.status_code, 201, new.data)
        keys = ("state", "revenue_without_vat", "output_vat", "price_with_vat")
        cases = (
            (1, ("example", "100000.00", "10250.00", "110250.00")),
            (2, ("example", "110250.00", "13230.00", "123480.00")),
        )
        self.assertEqual(self.vat_example(rule, 1, rate="99").status_code, 400)
        for revision, expected in cases:
            response = self.vat_example(rule, revision)
            self.assertEqual(response.status_code, 200, response.data)
            self.assertEqual(response["Cache-Control"], "private, no-store")
            self.assertEqual(response.data["draft"]["revision"], revision)
            self.assertEqual(tuple(response.data[key] for key in keys), expected)
        for revision, applicability in ((3, "zero_rate"), (4, "exempt"), (5, "unknown")):
            saved = self.revise(rule, key=applicability, revision=revision - 1,
                applicability=applicability, rate=None, vat_price="")
            self.assertEqual(saved.status_code, 201, saved.data)
            body = self.vat_example(rule, revision).data
            self.assertEqual(body["draft"]["applicability"], applicability)
            expected = ("insufficient_rule", None, None, None) if applicability == "unknown" else (
                "example", "110250.00", "0.00", "110250.00")
            self.assertEqual(tuple(body[key] for key in keys), expected)
        incomplete = self.revise(rule, key="no-mode", revision=5, vat_price="")
        self.assertEqual(incomplete.status_code, 201, incomplete.data)
        self.assertEqual(self.vat_example(rule, 6).data["state"], "insufficient_rule")
        foreign = TaxRule.objects.create(business=self.other_business, kind="vat", name="Foreign VAT")
        other_tax = TaxRule.objects.create(business=self.business, kind="income", name="Other synthetic tax")
        for candidate in (foreign, other_tax):
            TaxRuleDraft.objects.create(rule=candidate, revision=1, **self.terms | {"vat_price": ""})
            self.assertEqual(self.vat_example(candidate.pk, 1).status_code, 404)
        self.assertEqual(self.vat_example(rule, 99).status_code, 404)
        self.assertEqual(self.vat_example(rule, 1, price="-1").status_code, 400)
        self.assertEqual(AuditLog.objects.filter(business=self.business, metadata__kind="tax_rule_draft").count(), 6)
        self.assertFalse(FinancialEvent.objects.exists())
        self.assertFalse(Payment.objects.exists())

    def test_audit_failure_leaves_no_draft_and_retries(self):
        with patch("apps.payments.tax_rules.write_actor_audit_log", side_effect=RuntimeError("Synthetic audit failure")):
            self.assertEqual(self.create_rule().status_code, 500)
        self.assertFalse(TaxRule.objects.exists())
        self.assertFalse(TaxRuleDraft.objects.exists())
        self.assertEqual(self.create_rule().status_code, 201)


@override_settings(DENTAL_FINANCIAL_EVENTS_ENABLED=True)
@skipUnless(connection.vendor == "postgresql", "Requires PostgreSQL row locking")
class ConcurrentTaxRuleTests(TaxRuleFixtures, TransactionTestCase):
    def test_one_of_two_proposals_can_append_to_the_same_version(self):
        rule = self.create_rule().data["rule"]
        barrier = Barrier(2)

        def save(number):
            close_old_connections()
            try:
                api = APIClient()
                api.force_authenticate(self.owner)
                barrier.wait(timeout=10)
                return self.revise(rule, key=f"revision-{number}", api=api, rate=str(number)).status_code
            finally:
                connections.close_all()

        with ThreadPoolExecutor(max_workers=2) as pool:
            self.assertEqual(sorted(pool.map(save, (11, 12))), [201, 409])
        self.assertEqual(list(TaxRuleDraft.objects.filter(rule_id=rule).values_list("revision", flat=True)), [2, 1])
