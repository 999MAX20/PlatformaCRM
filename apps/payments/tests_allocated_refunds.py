from decimal import Decimal
from unittest.mock import patch
from uuid import uuid4

from django.test import TestCase, TransactionTestCase, override_settings, skipUnlessDBFeature
from rest_framework.exceptions import ValidationError
from rest_framework.test import APIClient

from apps.accounts.models import User
from apps.branches.models import BranchAccess
from apps.businesses.models import Business, BusinessCapability, BusinessMember, BusinessRole
from . import tests_plan_concurrency as concurrency_fixtures
from . import tests_plan_payments as fixtures
from .allocated_refunds import confirm_allocated_refund, preview_allocated_refund
from .models import FinancialEvent, Payment, PlanAllocation
from .plan_balances import net_allocated


def enable_dental_payments(business):
    business.business_type = Business.BusinessTypes.DENTISTRY
    business.save(update_fields=["business_type"])
    for key in ("visit_plans", "plan_payments"):
        BusinessCapability.objects.update_or_create(business=business,
            module_key=key, defaults={"is_enabled": True})


class AllocatedRefundTests(TestCase):
    client_class = APIClient
    plan = fixtures.PlanPaymentTests.plan
    command = fixtures.PlanPaymentTests.command
    terms = fixtures.PlanPaymentTests.terms
    receipt = fixtures.PlanPaymentTests.receipt
    schedule = fixtures.PlanPaymentTests.schedule
    complete = fixtures.PlanPaymentTests.complete

    @classmethod
    def setUpTestData(cls):
        fixtures.PlanPaymentTests.setUpTestData.__func__(cls)

    def setUp(self):
        self.visit_plan = self.terms(self.plan(1), amount="100.00")
        self.source = self.receipt(self.visit_plan, amount="60.00")
        self.visit = self.schedule(self.visit_plan, self.visit_plan.steps.get())
        self.complete(self.visit)
        self.visit_plan.refresh_from_db()
        enable_dental_payments(self.business)
        self.allocation = PlanAllocation.objects.get(receipt=self.source)
        self.base = f"/api/visit-plans/{self.visit_plan.pk}/"
        self.payload = {"expected_revision": self.visit_plan.revision,
                        "allocation_id": self.allocation.pk, "amount": "10.00"}
        self.client.force_authenticate(self.owner)

    def url(self, action):
        return f"{self.base}{action}/?business={self.business.pk}"

    def preview(self, **changes):
        return self.client.post(self.url("preview-allocated-refund"), self.payload | changes, format="json")

    def confirm(self, data, key=None):
        return self.client.post(self.url("commands/refund-allocation"), data, format="json",
                                HTTP_IDEMPOTENCY_KEY=key or str(uuid4()))

    def confirmed_data(self):
        preview = self.preview()
        self.assertEqual(preview.status_code, 200, preview.data)
        return self.payload | {"preview_hash": preview.data["preview_hash"], "consent": True,
                               "reason": "Refund already paid"}

    @override_settings(DENTAL_FINANCIAL_EVENTS_ENABLED=True)
    def test_partial_refund_preview_confirm_and_repeat(self):
        options = self.client.get(self.url("allocated-refund-options"))
        self.assertEqual(options.status_code, 200, options.data)
        self.assertEqual([row["id"] for row in options.data["results"]], [self.allocation.pk])
        preview = self.preview()
        self.assertEqual(preview.status_code, 200, preview.data)
        self.assertEqual(preview.data["debt_before"], "40.00")
        self.assertEqual(preview.data["debt_after"], "50.00")
        self.assertEqual(Payment.objects.count(), 1)
        data = self.confirmed_data()
        key = str(uuid4())
        first = self.confirm(data, key)
        self.assertEqual(first.status_code, 200, first.data)
        self.assertEqual(Decimal(first.data["money"]["remaining"]), Decimal("50.00"))
        self.assertEqual(Decimal(first.data["money"]["terms"]["total"]), Decimal("100.00"))
        self.assertEqual(Decimal(first.data["money"]["allocated"]), Decimal("50.00"))
        self.assertEqual(self.confirm(data, key).status_code, 200)
        self.assertEqual(self.confirm(data).status_code, 409)
        self.assertEqual(self.confirm(data | {"amount": "11.00"}, key).status_code, 409)
        refund = Payment.objects.get(original=self.source)
        self.assertEqual(refund.amount, Decimal("10.00"))
        self.assertEqual(net_allocated(self.source.allocations.all()), Decimal("50.00"))
        self.assertEqual(self.source.allocations.count(), 3)
        self.assertEqual(dict(FinancialEvent.objects.values_list("kind", "amount")), {
            FinancialEvent.Kinds.REFUND: Decimal("10.00"),
            FinancialEvent.Kinds.ALLOCATION_REVERSED: Decimal("60.00"),
            FinancialEvent.Kinds.ALLOCATION: Decimal("50.00"),
        })
        self.visit.refresh_from_db()
        self.assertEqual(self.visit.status, "completed")

    def test_full_refund_rolls_back_when_payment_fails_and_can_retry(self):
        preview = self.preview(amount="60.00")
        self.assertEqual(preview.status_code, 200, preview.data)
        data = self.payload | {"amount": "60.00", "consent": True, "reason": "Verified",
                               "preview_hash": preview.data["preview_hash"]}
        with patch("apps.payments.allocated_refunds.record_payment", side_effect=ValidationError("Unconfirmed")):
            self.assertEqual(self.confirm(data).status_code, 400)
        self.assertEqual(self.source.allocations.count(), 1)
        result = self.confirm(data)
        self.assertEqual(result.status_code, 200, result.data)
        self.assertEqual(Decimal(result.data["money"]["allocated"]), Decimal("0.00"))
        self.assertEqual(self.source.allocations.count(), 2)

    def test_limits_stale_payload_consent_and_cross_business_access(self):
        self.assertEqual(self.preview(amount="60.01").status_code, 400)
        self.assertEqual(self.preview(expected_revision=self.visit_plan.revision + 1).status_code, 409)
        self.assertEqual(self.preview(allocation_id=self.allocation.pk + 100_000).status_code, 404)
        data = self.confirmed_data()
        self.assertEqual(self.confirm(data | {"consent": False}).status_code, 400)
        self.assertEqual(self.confirm(data | {"amount": "9.99"}).status_code, 409)
        outsider = User.objects.create_user(username="refund-outsider", email="refund-outsider@example.test")
        self.client.force_authenticate(outsider)
        self.assertEqual(self.client.get(self.url("allocated-refund-options")).status_code, 403)
        self.assertEqual(self.preview().status_code, 403)
        self.assertEqual(self.confirm(data).status_code, 403)
        self.assertEqual(Payment.objects.count(), 1)
        self.assertEqual(self.source.allocations.count(), 1)

    def test_permission_revocation_after_preview_denies_commit(self):
        cashier = User.objects.create_user(username="allocation-cashier", email="allocation-cashier@example.test")
        role = BusinessRole.objects.get(business=self.business, preset_key="manager")
        crm_access = {"appointments": {"view": "business", "update": "business"},
                      "clients": {"view": "business"}, "billing": {"view": "business"},
                      "payments": {"view": "business", "manage": "business", "refund": "business"}}
        member = BusinessMember.objects.create(business=self.business, user=cashier, role="manager",
                                               business_role=role, crm_access=crm_access)
        BranchAccess.objects.update_or_create(member=member, defaults={"all_branches": True})
        self.client.force_authenticate(cashier)
        preview_allocated_refund(self.visit_plan, cashier, self.payload)
        data = self.confirmed_data()
        member.crm_access = crm_access | {"payments": crm_access["payments"] | {"refund": "none"}}
        member.save(update_fields=["crm_access"])
        self.assertEqual(self.confirm(data).status_code, 403)
        self.assertEqual(self.source.allocations.count(), 1)
        self.assertFalse(Payment.objects.filter(original=self.source).exists())


@skipUnlessDBFeature("has_select_for_update")
class AllocatedRefundConcurrencyTests(TransactionTestCase):
    plan = fixtures.PlanPaymentTests.plan
    command = fixtures.PlanPaymentTests.command
    terms = fixtures.PlanPaymentTests.terms
    receipt = fixtures.PlanPaymentTests.receipt
    schedule = fixtures.PlanPaymentTests.schedule
    complete = fixtures.PlanPaymentTests.complete
    parallel = concurrency_fixtures.PlanMoneyConcurrencyTests.parallel

    def test_two_confirmations_of_one_allocation_have_one_effect(self):
        fixtures.PlanPaymentTests.setUpTestData.__func__(type(self))
        plan = self.terms(self.plan(1), amount="100.00")
        receipt = self.receipt(plan, amount="60.00")
        self.complete(self.schedule(plan, plan.steps.get()))
        enable_dental_payments(self.business)
        plan.refresh_from_db()
        data = {"expected_revision": plan.revision, "allocation_id": receipt.allocations.get().pk,
                "amount": Decimal("40.00"), "reason": "Client refund", "consent": True}
        data["preview_hash"] = preview_allocated_refund(plan, self.owner, data)["preview_hash"]

        def confirm():
            return confirm_allocated_refund(plan, self.owner, data, str(uuid4()))

        self.assertEqual(sorted(self.parallel([confirm, confirm])), [200, 409])
        self.assertEqual(Payment.objects.get(original=receipt).amount, Decimal("40.00"))
        self.assertEqual(net_allocated(receipt.allocations.all()), Decimal("20.00"))
